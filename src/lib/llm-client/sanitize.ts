import type {SafeProviderLogFields} from './types';

// THE ONLY route from a provider error to the logger (ai spec §4.5 — non-negotiable).
//
// Why this file exists: an OpenAI SDK `APIError` embeds the serialized REQUEST BODY in its
// `message`. For this module that body contains the patient's complaint. Therefore nothing in
// lib/llm-client may log `err.message`, `err.stack`, `String(err)`, `util.inspect(err)` or
// `JSON.stringify(err)` for a provider error — only the fixed scalar allow-list below.
//
// Everything returned here is a scalar read from a named, allow-listed property. There is no
// pass-through path and no "…and anything else useful" branch: adding one would reintroduce the
// exact leak this closes.
export function toSafeLogFields(err: unknown): SafeProviderLogFields {
  const fields: SafeProviderLogFields = {
    provider: 'openai',
    // The CLASS name (e.g. 'APIConnectionTimeoutError'), never the message.
    errName: errName(err),
  };
  if (!isRecord(err)) return fields;

  const status = err.status;
  if (typeof status === 'number') fields.providerStatus = status;

  // The SDK exposes the request id as `requestID`; the wire field is `request_id`. Read both so
  // the allow-list is populated whichever shape arrives.
  const requestId = firstString(err.requestID, err.request_id);
  if (requestId !== undefined) fields.requestId = requestId;

  // `code`/`type` appear both at the top level and inside the parsed error body.
  const nested = isRecord(err.error) ? err.error : undefined;
  const code = firstString(err.code, nested?.code);
  if (code !== undefined) fields.providerCode = code;
  const type = firstString(err.type, nested?.type);
  if (type !== undefined) fields.providerType = type;

  const retryAfterMs = retryAfterMsOf(err.headers);
  if (retryAfterMs !== undefined) fields.retryAfterMs = retryAfterMs;

  return fields;
}

// `retry-after-ms` / `retry-after` from the response headers, as a number. Header VALUES are not
// logged — only the parsed numeric milliseconds, which cannot carry request content.
export function retryAfterMsOf(headers: unknown): number | undefined {
  const get = readHeader(headers);
  if (!get) return undefined;

  const ms = Number(get('retry-after-ms'));
  if (Number.isFinite(ms) && ms >= 0) return ms;

  // `retry-after` is whole seconds (an HTTP-date form is deliberately not honored — a date would
  // let a provider park a request arbitrarily far in the future).
  const seconds = Number(get('retry-after'));
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);

  return undefined;
}

// Duck-typed header reader: a `Headers` instance, or a plain object of string values.
function readHeader(headers: unknown): ((name: string) => string | undefined) | null {
  if (headers && typeof (headers as Headers).get === 'function') {
    return (name) => (headers as Headers).get(name) ?? undefined;
  }
  if (isRecord(headers)) {
    return (name) => {
      const value = headers[name] ?? headers[name.toUpperCase()];
      return typeof value === 'string' ? value : undefined;
    };
  }
  return null;
}

function errName(err: unknown): string {
  if (err instanceof Error) return err.constructor?.name || err.name || 'Error';
  return typeof err;
}

function firstString(...candidates: unknown[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate;
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
