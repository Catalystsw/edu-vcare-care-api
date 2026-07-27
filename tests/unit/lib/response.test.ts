import type {Response} from 'express';
import {sendPaginated, sendSuccess} from '../../../src/lib/http/response';
import type {PaginationMeta} from '../../../src/lib/types/types';

// Minimal Response test double capturing status + json.
function mockRes() {
  const captured: {status?: number; body?: unknown} = {};
  const res = {
    status(code: number) {
      captured.status = code;
      return this;
    },
    json(body: unknown) {
      captured.body = body;
      return this;
    },
  } as unknown as Response;
  return {res, captured};
}

describe('lib/http/response', () => {
  describe('sendSuccess', () => {
    it('wraps data in the success envelope with default 200', () => {
      const {res, captured} = mockRes();
      sendSuccess(res, {id: 1});
      expect(captured.status).toBe(200);
      expect(captured.body).toEqual({success: true, data: {id: 1}});
    });

    it('honors a custom status code', () => {
      const {res, captured} = mockRes();
      sendSuccess(res, {id: 1}, 201);
      expect(captured.status).toBe(201);
    });

    it('includes meta only when provided', () => {
      const {res, captured} = mockRes();
      sendSuccess(res, {id: 1}, 200, {trace: 'abc'});
      expect(captured.body).toEqual({success: true, data: {id: 1}, meta: {trace: 'abc'}});
    });

    it('omits meta when undefined', () => {
      const {res, captured} = mockRes();
      sendSuccess(res, [1, 2, 3]);
      expect(captured.body).not.toHaveProperty('meta');
    });
  });

  describe('sendPaginated', () => {
    it('emits the paginated success envelope with meta', () => {
      const {res, captured} = mockRes();
      const meta: PaginationMeta = {nextCursor: 'c1', hasMore: true, count: 2};
      sendPaginated(res, [{id: 1}, {id: 2}], meta);
      expect(captured.status).toBe(200);
      expect(captured.body).toEqual({success: true, data: [{id: 1}, {id: 2}], meta});
    });
  });
});
