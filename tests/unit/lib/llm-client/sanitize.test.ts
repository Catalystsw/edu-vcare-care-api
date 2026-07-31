import {toSafeLogFields, retryAfterMsOf} from '../../../../src/lib/llm-client/sanitize';
import {apiError} from './support';

// Unit: `toSafeLogFields` is THE ONLY route from a provider error to the logger (ai spec §4.5,
// non-negotiable). An OpenAI SDK APIError embeds the serialized REQUEST BODY in its `message`, and
// for this module that body is the patient's complaint plus the API key header context. So this
// function must be an allow-list with no pass-through branch — that is what is asserted here.
const COMPLAINT = 'chest tightness and zzsecretmarkerzz for two days';
const API_KEY = 'sk-live-do-not-log-me';

const leakyError = () =>
  apiError({
    status: 400,
    name: 'BadRequestError',
    message: `400 Bad Request: {"model":"gpt-5.4-mini","input":"${COMPLAINT}","authorization":"Bearer ${API_KEY}"}`,
    code: 'invalid_schema',
    type: 'invalid_request_error',
    requestID: 'req_abc123',
    headers: {'retry-after': '2'},
  });

describe('toSafeLogFields — the provider-error sanitizer (case 25)', () => {
  it('should return ONLY the allow-listed scalar fields', () => {
    const fields = toSafeLogFields(leakyError());
    expect(Object.keys(fields).sort()).toEqual(
      ['errName', 'provider', 'providerCode', 'providerStatus', 'providerType', 'requestId', 'retryAfterMs'].sort(),
    );
    expect(fields).toMatchObject({
      provider: 'openai',
      errName: 'BadRequestError',
      providerStatus: 400,
      providerCode: 'invalid_schema',
      providerType: 'invalid_request_error',
      requestId: 'req_abc123',
      retryAfterMs: 2000,
    });
  });

  it('should NOT carry the complaint, the API key, the message or the stack (ADR 0011)', () => {
    const serialized = JSON.stringify(toSafeLogFields(leakyError()));
    expect(serialized).not.toContain('zzsecretmarkerzz');
    expect(serialized).not.toContain(COMPLAINT);
    expect(serialized).not.toContain(API_KEY);
    expect(serialized).not.toContain('Bearer');
    expect(serialized).not.toContain('400 Bad Request');
    expect(serialized).not.toContain('message');
    expect(serialized).not.toContain('stack');
  });

  it('should read the CLASS name, not the message, as errName', () => {
    expect(toSafeLogFields(apiError({name: 'APIConnectionTimeoutError'})).errName).toBe(
      'APIConnectionTimeoutError',
    );
  });

  it('should read code/type from the nested error body when they are not top-level', () => {
    const err = Object.assign(new Error('x'), {
      status: 429,
      error: {code: 'rate_limit_exceeded', type: 'requests'},
      request_id: 'req_snake',
    });
    expect(toSafeLogFields(err)).toMatchObject({
      providerStatus: 429,
      providerCode: 'rate_limit_exceeded',
      providerType: 'requests',
      requestId: 'req_snake',
    });
  });

  it('should degrade gracefully for a non-object throw without inventing fields', () => {
    expect(toSafeLogFields('a string threw')).toEqual({provider: 'openai', errName: 'string'});
    expect(toSafeLogFields(undefined)).toEqual({provider: 'openai', errName: 'undefined'});
  });

  it('should omit fields that are absent rather than emitting nulls', () => {
    const fields = toSafeLogFields(apiError({name: 'APIConnectionError'}));
    expect(fields).toEqual({provider: 'openai', errName: 'APIConnectionError'});
  });
});

describe('retryAfterMsOf — the only header value that may become a log field', () => {
  it('should prefer retry-after-ms over retry-after', () => {
    expect(retryAfterMsOf({'retry-after-ms': '250', 'retry-after': '5'})).toBe(250);
  });

  it('should convert whole-second retry-after to milliseconds', () => {
    expect(retryAfterMsOf({'retry-after': '3'})).toBe(3000);
  });

  it('should read from a Headers-like object too', () => {
    const headers = new Map([['retry-after', '1']]);
    expect(retryAfterMsOf({get: (name: string) => headers.get(name)})).toBe(1000);
  });

  it('should ignore an HTTP-date retry-after (a date could park a request arbitrarily far out)', () => {
    expect(retryAfterMsOf({'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT'})).toBeUndefined();
  });

  it('should return undefined when no usable header is present', () => {
    expect(retryAfterMsOf(undefined)).toBeUndefined();
    expect(retryAfterMsOf({})).toBeUndefined();
    expect(retryAfterMsOf({'retry-after': '-5'})).toBeUndefined();
  });
});
