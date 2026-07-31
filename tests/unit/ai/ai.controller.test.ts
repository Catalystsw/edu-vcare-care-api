import type {NextFunction, Request, Response} from 'express';
import {AiController} from '../../../src/app/ai/controller/ai.controller';
import {AiInference} from '../../../src/app/ai/entity/ai-inference.entity';
import {AiInferenceKind, AiInferenceStatus, AiUrgency} from '../../../src/app/ai/enums';
import {
  AiDailyTokenBudgetExceededError,
  AiUnavailableError,
  InvalidCursorError,
} from '../../../src/app/ai/errors';
import {ADVISORY_SOON} from '../../../src/app/ai/advisory';
import {Specialty} from '../../../src/app/specialties/entity/specialty.entity';
import type {AiService} from '../../../src/app/ai/service/ai.service';

// Unit: isolate AiController; the service is mocked (CLAUDE.md §12). The controller's own
// responsibilities are exactly three: derive the caller from the VERIFIED token (never the body, a
// query param or a header), map entities to DTOs, and attach the daily-quota `Retry-After` on the way
// out — because the guard that raises it lives in the service, not in middleware.
const CREATED_AT = new Date('2026-07-30T10:00:00.000Z');

const specialty = new Specialty({
  id: 5,
  publicId: 'cccc1111-6c1e-4a4b-8e0e-9d2c0a11b2c3',
  name: 'Cardiology',
  slug: 'cardiology',
  description: null,
  createdAt: CREATED_AT,
  updatedAt: CREATED_AT,
});

function inference(overrides: Partial<AiInference> = {}): AiInference {
  return new AiInference({
    id: 11,
    publicId: 'aaaa1111-6c1e-4a4b-8e0e-9d2c0a11b2c3',
    kind: AiInferenceKind.ComplaintParse,
    requestedByUserId: 42,
    inputSha256: 'a'.repeat(64),
    inputChars: 28,
    status: AiInferenceStatus.Succeeded,
    output: {
      symptoms: ['chest tightness'],
      durationDays: 2,
      suggestedSpecialtySlug: 'cardiology',
      urgency: AiUrgency.Soon,
      redFlag: false,
      slugRejected: false,
      backstopMatched: false,
      cached: false,
    },
    errorCode: null,
    redFlag: false,
    model: 'gpt-5.4-mini-2026-03-17',
    promptVersion: 'cp-1',
    inputTokens: 300,
    outputTokens: 40,
    latencyMs: 811,
    createdAt: CREATED_AT,
    ...overrides,
  });
}

function makeRes() {
  const json = jest.fn();
  const setHeader = jest.fn();
  const status = jest.fn().mockReturnValue({json});
  const res = {status, json, setHeader, headersSent: false} as unknown as Response;
  return {res, json, status, setHeader};
}

function makeReq(overrides: Partial<Request> = {}): Request {
  return {
    body: {},
    query: {},
    headers: {},
    user: {userId: 42, role: 'patient', status: 'active'},
    correlationId: 'cid-1',
    ...overrides,
  } as unknown as Request;
}

function build() {
  const parseComplaint = jest.fn();
  const listOwn = jest.fn();
  const service = {parseComplaint, listOwn} as unknown as AiService;
  return {controller: new AiController(service), parseComplaint, listOwn};
}

describe('AiController.parseComplaint', () => {
  it('should validate the body, call the service with the token’s caller and send the DTO envelope', async () => {
    const {controller, parseComplaint} = build();
    parseComplaint.mockResolvedValue({inference: inference(), specialty});
    const {res, json, status} = makeRes();
    const next = jest.fn() as unknown as NextFunction;

    await controller.parseComplaint(
      makeReq({body: {text: '  chest  tightness for two days '}}),
      res,
      next,
    );

    expect(parseComplaint).toHaveBeenCalledWith(
      {userId: 42, correlationId: 'cid-1'},
      expect.objectContaining({text: 'chest tightness for two days'}),
    );
    expect(status).toHaveBeenCalledWith(200);
    const [body] = json.mock.calls[0] as [{success: boolean; data: Record<string, unknown>}];
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({
      id: 'aaaa1111-6c1e-4a4b-8e0e-9d2c0a11b2c3',
      urgency: AiUrgency.Soon,
      advisory: ADVISORY_SOON,
      suggestedSpecialty: {slug: 'cardiology'},
    });
    expect(next).not.toHaveBeenCalled();
  });

  it('should take the acting user from the VERIFIED token, ignoring the body and X-User-Id', async () => {
    const {controller, parseComplaint} = build();
    parseComplaint.mockResolvedValue({inference: inference(), specialty: null});
    const {res} = makeRes();

    await controller.parseComplaint(
      makeReq({
        body: {text: 'chest tightness for two days', userId: 999, requestedByUserId: 999},
        headers: {'x-user-id': '999'},
      }),
      res,
      jest.fn() as unknown as NextFunction,
    );

    const [caller, dto] = parseComplaint.mock.calls[0] as [
      {userId: number},
      Record<string, unknown>,
    ];
    expect(caller.userId).toBe(42);
    expect(Object.keys(dto)).toEqual(['text']);
  });

  it('should reject an invalid body with 400 ValidationError before the service is called', async () => {
    const {controller, parseComplaint} = build();
    const {res} = makeRes();
    const next = jest.fn();

    await controller.parseComplaint(
      makeReq({body: {text: 'too short'}}),
      res,
      next as unknown as NextFunction,
    );

    expect(parseComplaint).not.toHaveBeenCalled();
    expect(next.mock.calls[0][0]).toMatchObject({code: 'ValidationError', statusCode: 400});
  });

  it('should attach Retry-After (seconds to UTC midnight) on a daily-quota rejection', async () => {
    const {controller, parseComplaint} = build();
    parseComplaint.mockRejectedValue(AiDailyTokenBudgetExceededError);
    const {res, setHeader} = makeRes();
    const next = jest.fn();

    await controller.parseComplaint(
      makeReq({body: {text: 'chest tightness for two days'}}),
      res,
      next as unknown as NextFunction,
    );

    expect(setHeader).toHaveBeenCalledWith('Retry-After', expect.stringMatching(/^\d+$/));
    const seconds = Number((setHeader.mock.calls[0] as [string, string])[1]);
    expect(seconds).toBeGreaterThan(0);
    expect(seconds).toBeLessThanOrEqual(86_400);
    expect(next).toHaveBeenCalledWith(AiDailyTokenBudgetExceededError);
  });

  it('should NOT attach Retry-After to other failures (a 503 is not a quota)', async () => {
    const {controller, parseComplaint} = build();
    parseComplaint.mockRejectedValue(AiUnavailableError);
    const {res, setHeader} = makeRes();
    const next = jest.fn();

    await controller.parseComplaint(
      makeReq({body: {text: 'chest tightness for two days'}}),
      res,
      next as unknown as NextFunction,
    );

    expect(setHeader).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(AiUnavailableError);
  });
});

describe('AiController.listInferences', () => {
  it('should validate the query, scope the read to the caller and send a paginated envelope', async () => {
    const {controller, listOwn} = build();
    listOwn.mockResolvedValue({
      data: [inference()],
      meta: {nextCursor: 'cursor-2', hasMore: true, count: 1},
    });
    const {res, json} = makeRes();

    await controller.listInferences(
      makeReq({query: {limit: '5', cursor: 'cursor-1'}}),
      res,
      jest.fn() as unknown as NextFunction,
    );

    expect(listOwn).toHaveBeenCalledWith(
      {userId: 42, correlationId: 'cid-1'},
      expect.objectContaining({limit: 5, cursor: 'cursor-1'}),
    );
    const [body] = json.mock.calls[0] as [
      {success: boolean; data: Array<Record<string, unknown>>; meta: Record<string, unknown>},
    ];
    expect(body.success).toBe(true);
    expect(body.meta).toEqual({nextCursor: 'cursor-2', hasMore: true, count: 1});
    expect(body.data[0]).toMatchObject({id: 'aaaa1111-6c1e-4a4b-8e0e-9d2c0a11b2c3', status: 'succeeded'});
    // The internal fingerprint is never projected.
    expect(body.data[0]).not.toHaveProperty('inputSha256');
  });

  it('should reject a bad limit with 400 before the service is called', async () => {
    const {controller, listOwn} = build();
    const {res} = makeRes();
    const next = jest.fn();

    await controller.listInferences(
      makeReq({query: {limit: '500'}}),
      res,
      next as unknown as NextFunction,
    );

    expect(listOwn).not.toHaveBeenCalled();
    expect(next.mock.calls[0][0]).toMatchObject({code: 'ValidationError', statusCode: 400});
  });

  it('should pass a repository InvalidCursor failure to next (400)', async () => {
    const {controller, listOwn} = build();
    listOwn.mockRejectedValue(InvalidCursorError);
    const {res} = makeRes();
    const next = jest.fn();

    await controller.listInferences(
      makeReq({query: {cursor: 'garbage'}}),
      res,
      next as unknown as NextFunction,
    );

    expect(next).toHaveBeenCalledWith(InvalidCursorError);
    expect(InvalidCursorError.statusCode).toBe(400);
  });
});
