// The env module MUST be imported before any `src` module (lib/config/env parses process.env once at
// import, and src/app/ai/routes.ts captures the RPM ceilings at import time).
import {AI_STUB_PORT} from './ai-env';

import {createHash} from 'node:crypto';
import request from 'supertest';
import {createApp} from '../../src/app';
import {env} from '../../src/lib/config/env';
import {db} from '../../src/lib/knex/knex';
import {connectRedis, redis} from '../../src/lib/redis/redis';
import {ADVISORY_EMERGENCY, ADVISORY_SOON} from '../../src/app/ai/advisory';
import {
  countAiInferencesOlderThan,
  deleteAiInferencesOlderThan,
} from '../../src/app/ai/repository/ai-inference.repository';
import {COMPLAINT_PARSE_PROMPT_VERSION} from '../../src/app/ai/prompt/complaint-parse.prompt';
import {normalizeComplaintText} from '../../src/pkg/utils/string';
import {utcDateKey} from '../../src/pkg/utils/time';
import {signTestToken, testAuthCookie} from '../helpers/auth-token';
import {truncateAll} from '../helpers/db';
import {
  DEFAULT_USAGE,
  incompletePayload,
  okPayload,
  rawTextPayload,
  refusalPayload,
  serverErrorPayload,
  StubProvider,
} from './ai-stub-provider';

// Real HTTP via supertest against the REAL wiring — real AiService, real spend guard, real
// repository, real Postgres, real Redis (CLAUDE.md §12). The ONLY mock is OpenAI's HTTP API, which is
// genuinely external to the system: a loopback `http.createServer` stub (./ai-stub-provider.ts).
//
// Requires Postgres + Redis up (docker-compose.yml); globalSetup migrates the test DB, which is where
// the new `ai_inferences` migration is applied.
jest.setTimeout(30_000);

const app = createApp();
const stub = new StubProvider();

const PATIENT_ID = 4_242;
const OTHER_PATIENT_ID = 4_343;
const patientCookie = (userId = PATIENT_ID) =>
  testAuthCookie(signTestToken({userId, role: 'patient', status: 'active'}));
const doctorCookie = () => testAuthCookie(signTestToken({userId: 5_001, role: 'doctor', status: 'active'}));
const adminCookie = () => testAuthCookie(signTestToken({userId: 1, role: 'admin', status: 'active'}));

// A distinctive marker inside the complaint. Nothing the stub returns echoes it, so its appearance in
// any DB column or any log line is a REAL leak of patient text (ADR 0011, rule 2).
const MARKER = 'zzsecretmarkerzz';
const COMPLAINT = `chest tightness and ${MARKER} for two days`;
const NORMALIZED = normalizeComplaintText(COMPLAINT);
const SHA = createHash('sha256').update(NORMALIZED, 'utf8').digest('hex');

const MODEL_OUTPUT = {
  symptoms: ['chest tightness', 'shortness of breath'],
  durationDays: 2,
  urgency: 'soon',
  suggestedSpecialtySlug: null as string | null,
  redFlag: false,
};

interface AiInferenceRow {
  id: string;
  public_id: string;
  kind: string;
  requested_by_user_id: string;
  input_sha256: string;
  input_chars: number;
  status: string;
  output: Record<string, unknown> | null;
  error_code: string | null;
  red_flag: boolean;
  model: string;
  prompt_version: string;
  input_tokens: number;
  output_tokens: number;
  latency_ms: number;
  created_at: Date;
}

async function rows(): Promise<AiInferenceRow[]> {
  return db('ai_inferences').select('*').orderBy('id', 'asc') as unknown as Promise<AiInferenceRow[]>;
}

async function auditRows(): Promise<Array<Record<string, unknown>>> {
  return db('audit_logs').select('*').orderBy('id', 'asc') as unknown as Promise<
    Array<Record<string, unknown>>
  >;
}

// Clear every Redis key the module owns, plus the idempotency namespace, so tests do not inherit each
// other's counters/cache. Real Redis calls — nothing is mocked.
async function clearAiRedis(): Promise<void> {
  for (const pattern of ['ai:*', 'idempotency:*']) {
    const keys = await redis.keys(pattern);
    if (keys.length > 0) await redis.del(...keys);
  }
}

// Capture the real Logger's sink (stdout) for the "never logged" assertions.
function captureLogs(): {stop: () => string} {
  const chunks: string[] = [];
  const spy = jest.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    chunks.push(args.map((a) => String(a)).join(' '));
  });
  return {
    stop: () => {
      spy.mockRestore();
      return chunks.join('\n');
    },
  };
}

const parse = (body: unknown, cookie = patientCookie(), headers: Record<string, string> = {}) => {
  const req = request(app).post('/api/ai/complaint-parses').set('Cookie', cookie);
  for (const [name, value] of Object.entries(headers)) req.set(name, value);
  return req.send(body as object);
};

beforeAll(async () => {
  // TOKEN-SPEND GUARD (ai spec §16.2, mandatory): this suite cannot reach the real provider.
  expect(env.ai.enabled).toBe(true);
  expect(env.openai.baseUrl).toBe(`http://127.0.0.1:${AI_STUB_PORT}/v1`);
  expect(env.openai.baseUrl).toMatch(/^http:\/\/(127\.0\.0\.1|localhost):/);
  expect(env.openai.key).toBe('sk-test-not-a-real-key');
  expect(env.openai.baseUrl).not.toContain('api.openai.com');

  await connectRedis();
  await stub.start(AI_STUB_PORT);
});

afterAll(async () => {
  await stub.stop();
  await clearAiRedis();
  await truncateAll();
});

beforeEach(async () => {
  await truncateAll();
  await clearAiRedis();
  stub.reset();
  stub.always(okPayload(MODEL_OUTPUT));
});

describe('POST /api/ai/complaint-parses — auth & role (rule 19)', () => {
  it('should reject an anonymous request with 401 NotAuthenticated', async () => {
    const res = await request(app).post('/api/ai/complaint-parses').send({text: COMPLAINT});
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('NotAuthenticated');
    expect(stub.requests).toHaveLength(0);
  });

  it.each([
    ['doctor', doctorCookie],
    ['admin', adminCookie],
  ])('should reject an authenticated %s with 403 Forbidden', async (_role, cookie) => {
    const res = await parse({text: COMPLAINT}, cookie());
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('Forbidden');
    expect(stub.requests).toHaveLength(0);
    expect(await rows()).toHaveLength(0);
  });

  it('should reject a doctor and an admin on GET /api/ai/inferences too', async () => {
    for (const cookie of [doctorCookie(), adminCookie()]) {
      const res = await request(app).get('/api/ai/inferences').set('Cookie', cookie);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('Forbidden');
    }
    const anon = await request(app).get('/api/ai/inferences');
    expect(anon.status).toBe(401);
  });
});

describe('POST /api/ai/complaint-parses — happy path', () => {
  it('should return 200 with the exact contract shape and a server-authored advisory', async () => {
    const res = await parse({text: COMPLAINT});

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Object.keys(res.body.data).sort()).toEqual(
      [
        'advisory',
        'createdAt',
        'durationDays',
        'id',
        'model',
        'promptVersion',
        'redFlag',
        'suggestedSpecialty',
        'symptoms',
        'urgency',
      ].sort(),
    );
    expect(res.body.data).toMatchObject({
      symptoms: ['chest tightness', 'shortness of breath'],
      durationDays: 2,
      urgency: 'soon',
      suggestedSpecialty: null,
      redFlag: false,
      advisory: ADVISORY_SOON,
      model: 'gpt-stub-2026-01-01', // what the provider actually served
      promptVersion: COMPLAINT_PARSE_PROMPT_VERSION,
    });
    expect(res.body.data.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('should send the provider a request that matches the contract (store:false, strict schema, hashed user)', async () => {
    await parse({text: COMPLAINT});

    expect(stub.requests).toHaveLength(1);
    const [captured] = stub.requests;
    expect(captured.url).toBe('/v1/responses');
    // The fake key, never the operator's real one.
    expect(captured.authorization).toBe('Bearer sk-test-not-a-real-key');
    expect(captured.body).toMatchObject({
      model: 'gpt-stub-2026-01-01',
      store: false,
      max_output_tokens: env.openai.maxOutputTokens,
      user: createHash('sha256').update(String(PATIENT_ID), 'utf8').digest('hex'),
    });
    expect(captured.body).not.toHaveProperty('previous_response_id');
    expect(captured.body).not.toHaveProperty('tools');
    expect(captured.body).not.toHaveProperty('stream');
    const text = captured.body.text as {format: Record<string, unknown>};
    expect(text.format.strict).toBe(true);
    // The complaint travels in `input` only — never in the trusted instruction channel.
    expect(String(captured.body.input)).toContain(NORMALIZED);
    expect(String(captured.body.instructions)).not.toContain(MARKER);
  });

  it('should persist exactly ONE row with the provider’s real token counts', async () => {
    await parse({text: COMPLAINT});

    const persisted = await rows();
    expect(persisted).toHaveLength(1);
    const [row] = persisted;
    expect(row).toMatchObject({
      kind: 'complaint_parse',
      requested_by_user_id: String(PATIENT_ID),
      input_sha256: SHA,
      input_chars: [...NORMALIZED].length,
      status: 'succeeded',
      error_code: null,
      red_flag: false,
      model: 'gpt-stub-2026-01-01',
      prompt_version: COMPLAINT_PARSE_PROMPT_VERSION,
      input_tokens: DEFAULT_USAGE.input_tokens,
      output_tokens: DEFAULT_USAGE.output_tokens,
    });
    expect(row.output).toMatchObject({
      symptoms: ['chest tightness', 'shortness of breath'],
      durationDays: 2,
      urgency: 'soon',
      suggestedSpecialtySlug: null,
      redFlag: false,
      slugRejected: false,
      backstopMatched: false,
      cached: false,
    });
    expect(row.latency_ms).toBeGreaterThanOrEqual(0);
  });

  it('should write ONE audit entry with scalar-only metadata and no symptom strings', async () => {
    await parse({text: COMPLAINT});

    const entries = await auditRows();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actor_user_id: String(PATIENT_ID),
      action: 'ai.complaint_parse',
      entity_type: 'ai_inference',
    });
    const metadata = entries[0].metadata as Record<string, unknown>;
    expect(metadata).toMatchObject({
      status: 'succeeded',
      redFlag: false,
      urgency: 'soon',
      inputSha256: SHA,
      symptomCount: 2,
      cached: false,
    });
    for (const value of Object.values(metadata)) {
      expect(['string', 'number', 'boolean']).toContain(typeof value);
    }
    expect(JSON.stringify(metadata)).not.toContain('chest tightness');
  });
});

describe('the raw complaint is NEVER at rest and NEVER in a log line (ADR 0011, rule 2)', () => {
  const paths: Array<[string, () => void, number]> = [
    ['a success', () => stub.always(okPayload(MODEL_OUTPUT)), 200],
    ['a refusal', () => stub.always(refusalPayload()), 422],
    ['a truncated response', () => stub.always(incompletePayload()), 502],
    ['unusable output', () => stub.always(rawTextPayload('not json at all')), 502],
    ['a provider 500', () => stub.always(serverErrorPayload()), 503],
  ];

  it.each(paths)('should keep the complaint out of every column and every log on %s', async (
    _label,
    arrange,
    expectedStatus,
  ) => {
    arrange();
    const logs = captureLogs();

    const res = await parse({text: COMPLAINT});
    const captured = logs.stop();

    expect(res.status).toBe(expectedStatus);

    // (a) the DB: every column of every row, serialized.
    const serializedRows = JSON.stringify(await rows());
    expect(serializedRows).not.toContain(MARKER);
    expect(serializedRows).not.toContain(NORMALIZED);
    expect(serializedRows).not.toContain('chest tightness and');

    // (b) the audit trail.
    const serializedAudit = JSON.stringify(await auditRows());
    expect(serializedAudit).not.toContain(MARKER);
    expect(serializedAudit).not.toContain(NORMALIZED);

    // (c) the log stream (the real Logger writes JSON lines to stdout). The positive assertion comes
    // FIRST: without it, an empty capture would make every `not.toContain` below pass vacuously —
    // and this is the suite's single most important assertion.
    expect(captured).toMatch(/"level":"(info|warn|error)"/);
    expect(captured).toContain('"correlationId"');
    expect(captured).not.toContain(MARKER);
    expect(captured).not.toContain(NORMALIZED);
    expect(captured).not.toContain('PATIENT_COMPLAINT');

    // (d) the client response.
    expect(JSON.stringify(res.body)).not.toContain(MARKER);
  });

  it('should keep the provider’s refusal text out of the response, the row and the logs', async () => {
    stub.always(refusalPayload());
    const logs = captureLogs();

    const res = await parse({text: COMPLAINT});
    const captured = logs.stop();

    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).not.toContain('I cannot help with that');
    expect(JSON.stringify(await rows())).not.toContain('I cannot help with that');
    // The refusal WAS logged (as a fixed reason enum), so the negative assertion is not vacuous.
    expect(captured).toContain('"refusalReason":"model_refusal"');
    expect(captured).not.toContain('I cannot help with that');
  });

  it('should keep the complaint out of the logs when the SDK error embeds the request body', async () => {
    // A provider 400 whose body echoes the request — the realistic leak the sanitizer closes.
    stub.always({
      status: 400,
      body: {
        error: {
          message: `invalid_schema for request {"input":"${COMPLAINT}","authorization":"Bearer sk-test-not-a-real-key"}`,
          type: 'invalid_request_error',
          code: 'invalid_schema',
        },
      },
    });
    const logs = captureLogs();

    const res = await parse({text: COMPLAINT});
    const captured = logs.stop();

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AiUnavailable');
    expect(captured).not.toContain(MARKER);
    expect(captured).not.toContain(NORMALIZED);
    // The message itself must never be printed, even though ops needs to know a config error happened.
    expect(captured).not.toContain('invalid_schema for request');
    expect(captured).toContain('"providerCode":"invalid_schema"');
  });
});

describe('POST /api/ai/complaint-parses — request validation (400)', () => {
  it.each([
    ['a 9-character complaint', {text: 'chest pai'}],
    ['a 2001-character complaint', {text: 'a'.repeat(2001)}],
    ['a missing text field', {}],
    ['a null text', {text: null}],
    ['a whitespace-only text', {text: '      '}],
  ])('should reject %s with 400 ValidationError and no provider call', async (_label, body) => {
    const res = await parse(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('ValidationError');
    expect(stub.requests).toHaveLength(0);
    expect(await rows()).toHaveLength(0);
  });

  it('should STRIP an unknown extra key rather than rejecting it (whitelist, §3.2)', async () => {
    // NOTE: spec §16.2's case list says an unknown extra key is a 400; §3.2 says `whitelist` STRIPS
    // unknown keys, which is what `validateBody` does. As-built behaviour is asserted, and the
    // divergence is reported rather than papered over.
    const res = await parse({text: COMPLAINT, model: 'gpt-4o', userId: 999});
    expect(res.status).toBe(200);
    // The override was ignored: the configured model was used and the row belongs to the token subject.
    expect(stub.requests[0].body.model).toBe('gpt-stub-2026-01-01');
    expect((await rows())[0].requested_by_user_id).toBe(String(PATIENT_ID));
  });

  it('should accept 2400 characters of zero-width padding that normalizes into bounds', async () => {
    const res = await parse({text: '\u200B'.repeat(2400) + 'chest pain 2d'});
    expect(res.status).toBe(200);
    expect((await rows())[0].input_chars).toBe(13);
  });
});

describe('POST /api/ai/complaint-parses — provider outcomes (rules 10, 11, 12, 16)', () => {
  it('should map a refusal to 422 AiRefused with a `refused` row', async () => {
    stub.always(refusalPayload());

    const res = await parse({text: COMPLAINT});

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('AiRefused');
    const [row] = await rows();
    expect(row).toMatchObject({status: 'refused', error_code: 'AiRefused', red_flag: false});
    expect(row.output).toBeNull();
    expect(row.input_tokens).toBe(120);
  });

  it('should map `incomplete` to 502 AiResponseIncomplete with output IS NULL', async () => {
    stub.always(incompletePayload());

    const res = await parse({text: COMPLAINT});

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('AiResponseIncomplete');
    const [row] = await rows();
    expect(row.status).toBe('failed');
    expect(row.output).toBeNull();
    expect(row.error_code).toBe('AiResponseIncomplete');
  });

  it('should map unusable model output to 502 AiOutputInvalid with a failed row', async () => {
    stub.always(rawTextPayload('{"symptoms": ["cough",'));

    const res = await parse({text: COMPLAINT});

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('AiOutputInvalid');
    expect((await rows())[0]).toMatchObject({status: 'failed', error_code: 'AiOutputInvalid'});
  });

  it('should reject prototype-pollution keys and unknown model keys with 502', async () => {
    stub.enqueue(
      rawTextPayload('{"__proto__":{"polluted":1},"symptoms":[],"durationDays":null,"urgency":"soon","suggestedSpecialtySlug":null,"redFlag":false}'),
      okPayload({...MODEL_OUTPUT, advisory: 'call 1-900-SCAM'} as Record<string, unknown>),
    );

    const polluted = await parse({text: COMPLAINT});
    expect(polluted.status).toBe(502);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    const smuggled = await parse({text: `${COMPLAINT} again`});
    expect(smuggled.status).toBe(502);
    expect(JSON.stringify(smuggled.body)).not.toContain('1-900');
  });

  it('should map a provider 500 to 503 AiUnavailable, with a failed row after the single retry', async () => {
    stub.always(serverErrorPayload());

    const res = await parse({text: COMPLAINT});

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AiUnavailable');
    // One bounded retry: exactly two attempts reached the stub.
    expect(stub.requests).toHaveLength(2);
    expect((await rows())[0]).toMatchObject({status: 'failed', error_code: 'AiUnavailable'});
  });

  it('should keep Care CORE paths working while the provider is failing (§13.3)', async () => {
    stub.always(serverErrorPayload());

    const ai = await parse({text: COMPLAINT});
    expect(ai.status).toBe(503);

    // Public discovery, the specialty catalog and readiness are untouched by an AI outage.
    const doctors = await request(app).get('/api/doctors');
    expect(doctors.status).toBe(200);
    const specialties = await request(app).get('/api/specialties');
    expect(specialties.status).toBe(200);
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(JSON.stringify(health.body)).not.toMatch(/openai|llm/i);

    // The BOOKING path too (spec §16.2 names it). A full booking needs a verified doctor, a
    // consultation type and working hours — US4 fixtures this suite deliberately does not own — so
    // what is asserted is the load-bearing half: with the provider returning 500, `POST
    // /consultations` still reaches Care's OWN domain logic and answers with a domain 4xx. If any
    // booking code path ever gained a dependency on the AI provider or its breaker, this would
    // become a 502/503.
    const booking = await request(app)
      .post('/api/consultations')
      .set('Cookie', patientCookie())
      .set('Idempotency-Key', `book-${Date.now()}`)
      .send({
        doctorId: '11111111-1111-4111-8111-111111111111',
        typeId: '22222222-2222-4222-8222-222222222222',
        startsAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
      });
    expect(booking.status).toBeGreaterThanOrEqual(400);
    expect(booking.status).toBeLessThan(500);
    expect(booking.body.error?.code).not.toMatch(/^Ai/);

    // And the caller's own consultation list is a clean 200 off the real DB.
    const myConsultations = await request(app)
      .get('/api/consultations')
      .set('Cookie', patientCookie());
    expect(myConsultations.status).toBe(200);
  });
});

describe('POST /api/ai/complaint-parses — the specialty allow-list (rule 13)', () => {
  beforeEach(async () => {
    await db('specialties').insert({name: 'Cardiology', slug: 'cardiology', description: null});
  });

  it('should return the CATALOG object when the model proposes a real slug', async () => {
    stub.always(okPayload({...MODEL_OUTPUT, suggestedSpecialtySlug: 'cardiology'}));

    const res = await parse({text: COMPLAINT});

    expect(res.status).toBe(200);
    expect(res.body.data.suggestedSpecialty).toMatchObject({name: 'Cardiology', slug: 'cardiology'});
    expect(res.body.data.suggestedSpecialty.id).toMatch(/^[0-9a-f-]{36}$/);
    expect((await rows())[0].output).toMatchObject({
      suggestedSpecialtySlug: 'cardiology',
      slugRejected: false,
    });
  });

  it('should drop an OFF-CATALOG slug to null with slugRejected recorded, never inventing a match', async () => {
    stub.always(okPayload({...MODEL_OUTPUT, suggestedSpecialtySlug: 'cardiologyy'}));

    const res = await parse({text: COMPLAINT});

    expect(res.status).toBe(200);
    expect(res.body.data.suggestedSpecialty).toBeNull();
    expect((await rows())[0].output).toMatchObject({
      suggestedSpecialtySlug: null,
      slugRejected: true,
    });
    // No fuzzy repair: the near-miss slug is nowhere in the stored output or the response.
    expect(JSON.stringify(res.body)).not.toContain('cardiologyy');
  });

  it('should inject the real catalog into the prompt through the specialties service', async () => {
    await parse({text: COMPLAINT});
    expect(String(stub.requests[0].body.instructions)).toContain('cardiology — Cardiology');
  });
});

describe('POST /api/ai/complaint-parses — red flags end to end (rules 14, 15)', () => {
  it('should ESCALATE over a routine model verdict and write a second audit entry', async () => {
    stub.always(okPayload({...MODEL_OUTPUT, urgency: 'routine', redFlag: false}));

    const res = await parse({text: 'my chest pain and left arm numbness started an hour ago'});

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      urgency: 'emergency',
      redFlag: true,
      advisory: ADVISORY_EMERGENCY,
    });
    const [row] = await rows();
    expect(row.red_flag).toBe(true);
    expect(row.output).toMatchObject({backstopMatched: true, urgency: 'emergency', redFlag: true});

    const actions = (await auditRows()).map((entry) => entry.action);
    expect(actions).toEqual(['ai.complaint_parse', 'ai.red_flag_escalated']);
  });

  it('should force redFlag true when the model says emergency without the flag (coherence)', async () => {
    stub.always(okPayload({...MODEL_OUTPUT, urgency: 'emergency', redFlag: false}));

    const res = await parse({text: COMPLAINT});

    expect(res.body.data).toMatchObject({urgency: 'emergency', redFlag: true});
    expect((await auditRows()).map((e) => e.action)).toEqual([
      'ai.complaint_parse',
      'ai.red_flag_escalated',
    ]);
  });

  it('should NOT escalate an invalid output — a 502 never becomes a manufactured emergency', async () => {
    stub.always(rawTextPayload('{"symptoms": ["chest pain",'));

    const res = await parse({text: 'my chest pain and left arm numbness started an hour ago'});

    expect(res.status).toBe(502);
    const [row] = await rows();
    expect(row.red_flag).toBe(false);
    expect((await auditRows()).map((e) => e.action)).toEqual(['ai.complaint_parse']);
  });
});

describe('spend guard end to end (ADR 0012, rules 6, 7, 8, 9)', () => {
  const userKey = () => `ai:tok:user:${PATIENT_ID}:${utcDateKey()}`;
  const globalKey = () => `ai:tok:global:${utcDateKey()}`;

  it('should reserve the worst case and reconcile down to the provider’s total_tokens', async () => {
    await parse({text: COMPLAINT});

    // After reserve→reconcile the counters hold EXACTLY what the provider says it charged.
    expect(Number(await redis.get(userKey()))).toBe(DEFAULT_USAGE.total_tokens);
    expect(Number(await redis.get(globalKey()))).toBe(DEFAULT_USAGE.total_tokens);
    // The day key carries a 48h TTL, armed once.
    const ttl = await redis.ttl(userKey());
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(172_800);
  });

  it('should refund everything except reported usage when the provider fails', async () => {
    stub.always(serverErrorPayload());

    const res = await parse({text: COMPLAINT});

    expect(res.status).toBe(503);
    // The stub's 500 body carries no usage, so the whole reservation is refunded.
    expect(Number(await redis.get(userKey()) ?? 0)).toBe(0);
  });

  it('should reject the request at RESERVE when the daily quota is already spent, with no provider call', async () => {
    await redis.set(userKey(), String(env.ai.userDailyTokenBudget));

    const res = await parse({text: COMPLAINT});

    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('AiDailyTokenBudgetExceeded');
    expect(res.headers['retry-after']).toMatch(/^\d+$/);
    // THE POINT: no provider call, and no residue from the rejected reservation.
    expect(stub.requests).toHaveLength(0);
    expect(await rows()).toHaveLength(0);
    expect(Number(await redis.get(userKey()))).toBe(env.ai.userDailyTokenBudget);
  });

  it('should reject with 503 when the GLOBAL cap is already spent', async () => {
    await redis.set(globalKey(), String(env.ai.globalDailyTokenBudget));

    const res = await parse({text: COMPLAINT});

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AiGlobalTokenBudgetExceeded');
    expect(stub.requests).toHaveLength(0);
  });

  it('should serve an identical complaint from the content cache: zero spend, own row, own audit entry', async () => {
    const first = await parse({text: COMPLAINT});
    expect(first.status).toBe(200);
    const spendAfterFirst = Number(await redis.get(globalKey()));

    // A DIFFERENT patient sends the same complaint — the cache is global and keyed by content hash.
    const second = await parse({text: COMPLAINT}, patientCookie(OTHER_PATIENT_ID));

    expect(second.status).toBe(200);
    // No second provider call, and not a token more spent.
    expect(stub.requests).toHaveLength(1);
    expect(Number(await redis.get(globalKey()))).toBe(spendAfterFirst);

    const persisted = await rows();
    expect(persisted).toHaveLength(2);
    const cachedRow = persisted[1];
    expect(cachedRow.requested_by_user_id).toBe(String(OTHER_PATIENT_ID));
    expect(cachedRow.input_tokens).toBe(0);
    expect(cachedRow.output_tokens).toBe(0);
    expect(cachedRow.output).toMatchObject({cached: true});
    // The caller gets their OWN public id, and their own audit entry exists.
    expect(second.body.data.id).toBe(cachedRow.public_id);
    expect(second.body.data.id).not.toBe(first.body.data.id);
    const entries = await auditRows();
    expect(entries).toHaveLength(2);
    expect((entries[1].metadata as Record<string, unknown>).cached).toBe(true);
  });

  it('should NOT cache a refusal — a transient failure is never sticky', async () => {
    stub.always(refusalPayload());
    await parse({text: COMPLAINT});
    stub.always(okPayload(MODEL_OUTPUT));

    const second = await parse({text: COMPLAINT});

    expect(second.status).toBe(200);
    expect(stub.requests).toHaveLength(2);
  });

  // The allow-list is authoritative for the PERSISTED ROW too, not only for the POST response
  // (rule 13). Within the 24h cache TTL a specialty can be deleted or renamed, so a hit must
  // re-resolve and store what it actually got — otherwise POST and GET disagree for the same id and
  // the history hands back a slug that is no longer in the catalog.
  it('should persist the RE-RESOLVED slug on a cache hit after the specialty is deleted', async () => {
    await db('specialties').insert({name: 'Cardiology', slug: 'cardiology', description: null});
    stub.always(okPayload({...MODEL_OUTPUT, suggestedSpecialtySlug: 'cardiology'}));

    const first = await parse({text: COMPLAINT});
    expect(first.status).toBe(200);
    expect(first.body.data.suggestedSpecialty).toMatchObject({slug: 'cardiology'});

    // The catalog changes underneath the cached entry.
    await db('specialties').where({slug: 'cardiology'}).del();

    const second = await parse({text: COMPLAINT}, patientCookie(OTHER_PATIENT_ID));

    expect(second.status).toBe(200);
    expect(stub.requests).toHaveLength(1); // still a cache hit — nothing was spent
    expect(second.body.data.suggestedSpecialty).toBeNull();

    // …and the ROW agrees with the response, so GET /ai/inferences cannot resurrect the slug.
    const cachedRow = (await rows())[1];
    expect(cachedRow.output).toMatchObject({
      suggestedSpecialtySlug: null,
      slugRejected: true,
      cached: true,
    });

    const history = await request(app)
      .get('/api/ai/inferences')
      .set('Cookie', patientCookie(OTHER_PATIENT_ID));
    expect(history.status).toBe(200);
    expect(JSON.stringify(history.body)).not.toContain('cardiology');
  });
});

describe('admission control (rateLimitStrict, fail-closed) and trust proxy', () => {
  it('should reject the (AI_USER_RPM+1)th request in the window with 429 + Retry-After', async () => {
    const attempts = env.ai.userRpm + 1;
    const statuses: number[] = [];
    let retryAfter: string | undefined;
    for (let i = 0; i < attempts; i += 1) {
      const res = await parse({text: `${COMPLAINT} number ${i}`});
      statuses.push(res.status);
      if (res.status === 429) retryAfter = res.headers['retry-after'];
    }

    expect(statuses.slice(0, env.ai.userRpm).every((s) => s === 200)).toBe(true);
    expect(statuses[attempts - 1]).toBe(429);
    expect(retryAfter).toMatch(/^\d+$/);
    expect(Number(retryAfter)).toBeGreaterThan(0);
    // The rejected request never reached the provider and left no row.
    expect(stub.requests).toHaveLength(env.ai.userRpm);
    expect(await rows()).toHaveLength(env.ai.userRpm);
  });

  // Against REAL Redis: the window TTL is armed in the same atomic MULTI as the INCR, with NX. The
  // old `if (count === 1) pexpire(...)` could leave a key with NO TTL (INCR ok, PEXPIRE fails) —
  // and a counter that never expires 429s that caller forever.
  it('should always leave the counter key with a TTL, on the first hit and on later ones', async () => {
    await parse({text: COMPLAINT});
    const key = `ai:rpm:user:${PATIENT_ID}`;
    const firstTtl = await redis.pttl(key);
    expect(Number(await redis.get(key))).toBe(1);
    expect(firstTtl).toBeGreaterThan(0);

    await parse({text: `${COMPLAINT} again`});

    expect(Number(await redis.get(key))).toBe(2);
    // Fixed, not sliding: NX means the second hit never re-arms (and so never extends) the window.
    expect(await redis.pttl(key)).toBeLessThanOrEqual(firstTtl);
    expect(await redis.pttl(key)).toBeGreaterThan(0);
  });

  it('should re-arm a counter key that somehow lost its TTL, instead of 429-ing that caller forever', async () => {
    const key = `ai:rpm:user:${PATIENT_ID}`;
    // The exact residue the old non-atomic path could leave behind: a persistent, un-expiring key.
    await redis.set(key, '1');
    expect(await redis.pttl(key)).toBe(-1); // no TTL

    await parse({text: COMPLAINT});

    expect(await redis.pttl(key)).toBeGreaterThan(0);
  });

  it('should bucket two different X-Forwarded-For clients separately (trust proxy = 1, §7.1.1)', async () => {
    await parse({text: COMPLAINT}, patientCookie(), {'X-Forwarded-For': '198.51.100.10'});
    await parse({text: COMPLAINT}, patientCookie(OTHER_PATIENT_ID), {
      'X-Forwarded-For': '198.51.100.11',
    });

    const ipKeys = (await redis.keys('ai:rpm:ip:*')).sort();
    expect(ipKeys).toContain('ai:rpm:ip:198.51.100.10');
    expect(ipKeys).toContain('ai:rpm:ip:198.51.100.11');
    expect(Number(await redis.get('ai:rpm:ip:198.51.100.10'))).toBe(1);
  });
});

describe('idempotency (non-strict, 24h replay)', () => {
  it('should replay the cached 2xx for a repeated Idempotency-Key, with no second row or provider call', async () => {
    const key = `idem-${Date.now()}`;

    const first = await parse({text: COMPLAINT}, patientCookie(), {'Idempotency-Key': key});
    const second = await parse({text: COMPLAINT}, patientCookie(), {'Idempotency-Key': key});

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(stub.requests).toHaveLength(1);
    expect(await rows()).toHaveLength(1);
    expect(await auditRows()).toHaveLength(1);
  });

  it('should not require an Idempotency-Key (parsing is advisory, not a booking)', async () => {
    const res = await parse({text: COMPLAINT});
    expect(res.status).toBe(200);
  });
});

describe('the kill switch (rule 4)', () => {
  it('should return 503 AiDisabled with no provider call, no row and no audit entry', async () => {
    // A config toggle on the REAL wiring — the same state a redeploy with AI_ENABLED=false produces.
    (env.ai as {enabled: boolean}).enabled = false;
    try {
      const res = await parse({text: COMPLAINT});

      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('AiDisabled');
      expect(stub.requests).toHaveLength(0);
      expect(await rows()).toHaveLength(0);
      expect(await auditRows()).toHaveLength(0);
      expect(await redis.keys(`ai:tok:*`)).toHaveLength(0);
    } finally {
      (env.ai as {enabled: boolean}).enabled = true;
    }
  });

  it('should still serve the caller’s own history while the feature is off', async () => {
    await parse({text: COMPLAINT});
    (env.ai as {enabled: boolean}).enabled = false;
    try {
      const res = await request(app).get('/api/ai/inferences').set('Cookie', patientCookie());
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
    } finally {
      (env.ai as {enabled: boolean}).enabled = true;
    }
  });
});

describe('GET /api/ai/inferences — own data only, fixed keyset (rules 18, 21)', () => {
  // Seeded directly through the real DB so pagination can be tested without spending 3 stub calls.
  async function seedRows(userId: number, count: number, minutesApart = 1): Promise<void> {
    const base = Date.now() - count * minutesApart * 60_000;
    for (let i = 0; i < count; i += 1) {
      await db('ai_inferences').insert({
        kind: 'complaint_parse',
        requested_by_user_id: userId,
        input_sha256: createHash('sha256').update(`seed-${userId}-${i}`).digest('hex'),
        input_chars: 20 + i,
        status: 'succeeded',
        output: JSON.stringify({
          symptoms: [`symptom-${i}`],
          durationDays: i,
          suggestedSpecialtySlug: null,
          urgency: 'routine',
          redFlag: false,
          slugRejected: false,
          backstopMatched: false,
          cached: false,
        }),
        error_code: null,
        red_flag: false,
        model: 'gpt-stub-2026-01-01',
        prompt_version: COMPLAINT_PARSE_PROMPT_VERSION,
        input_tokens: 100 + i,
        output_tokens: 10,
        latency_ms: 5,
        created_at: new Date(base + i * minutesApart * 60_000),
      });
    }
  }

  // Same seed, but with MICROSECOND-precision timestamps written as raw SQL literals — what
  // `created_at TIMESTAMPTZ DEFAULT NOW()` actually produces in Postgres. `new Date()` can only
  // express milliseconds, so the helper above can never reproduce this.
  async function seedRowsAtExactTimestamps(userId: number, stamps: string[]): Promise<void> {
    for (const [i, stamp] of stamps.entries()) {
      await db.raw(
        `INSERT INTO ai_inferences
           (kind, requested_by_user_id, input_sha256, input_chars, status, output, error_code,
            red_flag, model, prompt_version, input_tokens, output_tokens, latency_ms, created_at)
         VALUES ('complaint_parse', ?, ?, 20, 'succeeded', ?::jsonb, NULL, false, 'gpt-stub-2026-01-01',
                 ?, 100, 10, 5, ?::timestamptz)`,
        [
          userId,
          createHash('sha256').update(`micro-${userId}-${i}-${stamp}`).digest('hex'),
          JSON.stringify({
            symptoms: [`symptom-${i}`],
            durationDays: i,
            suggestedSpecialtySlug: null,
            urgency: 'routine',
            redFlag: false,
            slugRejected: false,
            backstopMatched: false,
            cached: false,
          }),
          COMPLAINT_PARSE_PROMPT_VERSION,
          stamp,
        ],
      );
    }
  }

  // Walk every page from the start and return the ids in order.
  async function pageThrough(limit: number, userId = PATIENT_ID): Promise<string[]> {
    const ids: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 20; guard += 1) {
      const url = cursor
        ? `/api/ai/inferences?limit=${limit}&cursor=${encodeURIComponent(cursor)}`
        : `/api/ai/inferences?limit=${limit}`;
      const res = await request(app).get(url).set('Cookie', patientCookie(userId));
      expect(res.status).toBe(200);
      ids.push(...res.body.data.map((item: {id: string}) => item.id));
      if (!res.body.meta.hasMore) return ids;
      cursor = res.body.meta.nextCursor as string;
    }
    throw new Error('pagination did not terminate');
  }

  it('should return the caller’s own row with the contract shape and no fingerprint', async () => {
    await parse({text: COMPLAINT});

    const res = await request(app).get('/api/ai/inferences').set('Cookie', patientCookie());

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({
      kind: 'complaint_parse',
      status: 'succeeded',
      urgency: 'soon',
      symptoms: ['chest tightness', 'shortness of breath'],
      durationDays: 2,
      suggestedSpecialtySlug: null,
      redFlag: false,
      cached: false,
      inputChars: [...NORMALIZED].length,
      inputTokens: DEFAULT_USAGE.input_tokens,
      outputTokens: DEFAULT_USAGE.output_tokens,
      errorCode: null,
    });
    expect(res.body.data[0]).not.toHaveProperty('inputSha256');
    expect(JSON.stringify(res.body)).not.toContain(SHA);
    expect(res.body.meta).toMatchObject({hasMore: false, count: 1});
  });

  it('should return an EMPTY page for a different patient (a scoped query, never a filter)', async () => {
    await parse({text: COMPLAINT});

    const res = await request(app)
      .get('/api/ai/inferences')
      .set('Cookie', patientCookie(OTHER_PATIENT_ID));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
    expect(res.body.meta).toMatchObject({hasMore: false, count: 0, nextCursor: null});
  });

  it('should reach page 2 on the DEFAULT sort, with no overlap and nothing skipped', async () => {
    await seedRows(PATIENT_ID, 5);

    const page1 = await request(app)
      .get('/api/ai/inferences?limit=2')
      .set('Cookie', patientCookie());

    expect(page1.status).toBe(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.meta.hasMore).toBe(true);
    expect(typeof page1.body.meta.nextCursor).toBe('string');

    const page2 = await request(app)
      .get(`/api/ai/inferences?limit=2&cursor=${encodeURIComponent(page1.body.meta.nextCursor)}`)
      .set('Cookie', patientCookie());

    expect(page2.status).toBe(200);
    expect(page2.body.data).toHaveLength(2);
    expect(page2.body.meta.hasMore).toBe(true);

    const page3 = await request(app)
      .get(`/api/ai/inferences?limit=2&cursor=${encodeURIComponent(page2.body.meta.nextCursor)}`)
      .set('Cookie', patientCookie());

    expect(page3.body.data).toHaveLength(1);
    expect(page3.body.meta).toMatchObject({hasMore: false, nextCursor: null});

    const ids = [...page1.body.data, ...page2.body.data, ...page3.body.data].map(
      (item: {id: string}) => item.id,
    );
    expect(new Set(ids).size).toBe(5); // no overlap, nothing skipped
    // Newest first: the fixed (created_at DESC, id DESC) ordering.
    const timestamps = [...page1.body.data, ...page2.body.data, ...page3.body.data].map(
      (item: {createdAt: string}) => new Date(item.createdAt).getTime(),
    );
    expect([...timestamps].sort((a, b) => b - a)).toEqual(timestamps);
  });

  // ── KNOWN PRODUCT DEFECT (reported, deliberately NOT patched from the test side) ──────────────
  // `listAiInferencesByUser` builds its cursor as `last.createdAt.toISOString()` — MILLISECOND
  // precision — while `created_at TIMESTAMPTZ DEFAULT NOW()` stores MICROSECONDS. Page 2 then runs
  //     WHERE (created_at, id) < ('…T09:00:00.456Z', 7)
  // and every row whose true timestamp is '…09:00:00.456789' compares GREATER than the truncated
  // cursor value, so the (created_at, id) tie-break never gets a chance and those rows are dropped
  // from the caller's own history. Verified in SQL:
  //     '…456789+00'::timestamptz > '…456Z'::timestamptz  -> true
  //     ('…456789+00', 5) < ('…456Z', 7)                  -> false
  // The two tests below are expected to FAIL until the cursor carries full timestamp precision
  // (or keys on `id` alone, which is monotonic for this append-only table).
  it('should skip NOTHING when rows share one millisecond but differ in MICROSECONDS', async () => {
    // The realistic shape of the data: `created_at TIMESTAMPTZ DEFAULT NOW()` stores MICROSECONDS,
    // while a cursor built from `Date#toISOString()` can only carry MILLISECONDS. Two parses landing
    // in the same millisecond therefore straddle a truncated cursor value.
    await seedRowsAtExactTimestamps(PATIENT_ID, [
      '2026-07-20 10:00:00.123100+00',
      '2026-07-20 10:00:00.123300+00',
      '2026-07-20 10:00:00.123500+00',
      '2026-07-20 10:00:00.123700+00',
    ]);

    const ids = await pageThrough(2);

    expect(new Set(ids).size).toBe(4); // no duplicate…
    expect(ids).toHaveLength(4); // …and nothing silently dropped between the pages
  });

  it('should page correctly when several rows share the EXACT same created_at (id tie-break)', async () => {
    // Rows written inside one transaction all carry NOW() = the transaction timestamp, to the
    // microsecond. The (created_at, id) keyset is supposed to break the tie by id.
    const shared = '2026-07-20 09:00:00.456789+00';
    await seedRowsAtExactTimestamps(PATIENT_ID, [shared, shared, shared, shared]);

    const ids = await pageThrough(2);

    expect(new Set(ids).size).toBe(4);
    expect(ids).toHaveLength(4);
  });

  it('should yield an EMPTY page for a cursor pointing at another user’s row', async () => {
    await seedRows(OTHER_PATIENT_ID, 3);
    const theirs = await request(app)
      .get('/api/ai/inferences?limit=1')
      .set('Cookie', patientCookie(OTHER_PATIENT_ID));
    expect(theirs.body.meta.hasMore).toBe(true);

    const mine = await request(app)
      .get(`/api/ai/inferences?limit=10&cursor=${encodeURIComponent(theirs.body.meta.nextCursor)}`)
      .set('Cookie', patientCookie());

    expect(mine.status).toBe(200);
    expect(mine.body.data).toEqual([]);
  });

  it('should reject a malformed cursor with 400 InvalidCursor', async () => {
    const res = await request(app)
      .get('/api/ai/inferences?cursor=not-a-cursor')
      .set('Cookie', patientCookie());

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('InvalidCursor');
  });

  it('should reject a cursor that decodes to the wrong shape with 400 InvalidCursor', async () => {
    const cursor = Buffer.from(JSON.stringify({foo: 'bar'}), 'utf8').toString('base64url');
    const res = await request(app)
      .get(`/api/ai/inferences?cursor=${cursor}`)
      .set('Cookie', patientCookie());

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('InvalidCursor');
  });

  it('should reject an out-of-range limit with 400 ValidationError', async () => {
    const res = await request(app)
      .get('/api/ai/inferences?limit=500')
      .set('Cookie', patientCookie());
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('ValidationError');
  });

  it('should surface a failed attempt in the caller’s own history (every attempt leaves a row)', async () => {
    stub.always(incompletePayload());
    await parse({text: COMPLAINT});

    const res = await request(app).get('/api/ai/inferences').set('Cookie', patientCookie());

    expect(res.body.data[0]).toMatchObject({
      status: 'failed',
      errorCode: 'AiResponseIncomplete',
      urgency: null,
      symptoms: [],
    });
  });
});

describe('route registration (plain literal paths)', () => {
  it('should resolve POST /api/ai/complaint-parses to the controller', async () => {
    const res = await parse({text: COMPLAINT});
    expect(res.status).toBe(200);
  });

  it('should 404 the wrong method on each path', async () => {
    const wrongGet = await request(app)
      .get('/api/ai/complaint-parses')
      .set('Cookie', patientCookie());
    expect([404, 405]).toContain(wrongGet.status);

    const wrongPost = await request(app).post('/api/ai/inferences').set('Cookie', patientCookie());
    expect([404, 405]).toContain(wrongPost.status);
  });

  it('should not match a colon-style path (no route parameter is involved)', async () => {
    const res = await request(app).post('/api/ai/complaintsXparse').set('Cookie', patientCookie());
    expect(res.status).toBe(404);
  });
});

describe('retention — npm run purge:ai against real Postgres (rule 22, §15)', () => {
  async function seedAged(userId: number, count: number, ageDays: number): Promise<void> {
    for (let i = 0; i < count; i += 1) {
      await db('ai_inferences').insert({
        kind: 'complaint_parse',
        requested_by_user_id: userId,
        input_sha256: createHash('sha256').update(`aged-${ageDays}-${i}`).digest('hex'),
        input_chars: 25,
        status: 'succeeded',
        output: JSON.stringify({
          symptoms: ['cough'],
          durationDays: 1,
          suggestedSpecialtySlug: null,
          urgency: 'routine',
          redFlag: false,
          slugRejected: false,
          backstopMatched: false,
          cached: false,
        }),
        error_code: null,
        red_flag: false,
        model: 'gpt-stub-2026-01-01',
        prompt_version: COMPLAINT_PARSE_PROMPT_VERSION,
        input_tokens: 100,
        output_tokens: 20,
        latency_ms: 5,
        created_at: new Date(Date.now() - ageDays * 24 * 60 * 60 * 1000),
      });
    }
  }

  it('should HARD-delete rows past the window, in batches, reporting the purged token totals', async () => {
    await seedAged(PATIENT_ID, 5, 40); // older than 30 days
    await seedAged(PATIENT_ID, 2, 5); // inside the window

    expect(await countAiInferencesOlderThan(30)).toBe(5);

    const first = await deleteAiInferencesOlderThan(30, 2);
    expect(first.deleted).toBe(2);
    expect(first.inputTokens).toBe(200);
    expect(first.outputTokens).toBe(40);

    let deleted = first.deleted;
    for (;;) {
      const batch = await deleteAiInferencesOlderThan(30, 2);
      if (batch.deleted === 0) break;
      deleted += batch.deleted;
    }

    expect(deleted).toBe(5);
    // The rows inside the window are untouched — and the delete is REAL (no deleted_at column).
    const remaining = await rows();
    expect(remaining).toHaveLength(2);
  });

  it('should be safe to re-run: a second pass deletes 0 rows', async () => {
    await seedAged(PATIENT_ID, 3, 40);
    await deleteAiInferencesOlderThan(30, 1000);

    const again = await deleteAiInferencesOlderThan(30, 1000);

    expect(again).toEqual({deleted: 0, inputTokens: 0, outputTokens: 0});
    expect(await countAiInferencesOlderThan(30)).toBe(0);
  });

  it('should respect the requested window boundary', async () => {
    await seedAged(PATIENT_ID, 1, 10);
    expect(await countAiInferencesOlderThan(30)).toBe(0);
    expect(await countAiInferencesOlderThan(7)).toBe(1);
  });
});
