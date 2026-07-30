import {plainToInstance} from 'class-transformer';
import {validate} from 'class-validator';
import {ComplaintParseOutputDto} from '../dto/complaint-parse-output.dto';
import {AiOutputInvalidError} from '../errors';

// The output validation chain (ai spec §6.2). MODEL OUTPUT IS UNTRUSTED INPUT — this file treats a
// provider response with exactly the suspicion it would apply to a request body from the internet.
//
// Every failure below is `AiOutputInvalid` (502), never a partially-trusted result and never a 400:
// a model failure is not the client's fault.

// The size cap. Applied here AND at extraction inside lib/llm-client — both boundaries, deliberately,
// so neither layer depends on the other having done it.
export const MAX_OUTPUT_CHARS = 8192;

// Keys that must never appear in model-authored JSON. Rejected OUTRIGHT rather than sanitized:
// stripping them silently invites a variant that survives the strip, while a rejection is a signal.
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export async function parseComplaintOutput(text: string): Promise<ComplaintParseOutputDto> {
  // 1. SIZE CAP BEFORE PARSE. `JSON.parse` is never called on an unbounded body — a 50MB response
  //    should cost us a length check, not a heap.
  if (text.length > MAX_OUTPUT_CHARS) {
    throw AiOutputInvalidError;
  }

  // 2. HARDENED PARSE. The reviver throws on any prototype-pollution key, at any depth.
  let parsed: unknown;
  try {
    parsed = JSON.parse(text, (key, value) => {
      if (FORBIDDEN_KEYS.has(key)) {
        throw AiOutputInvalidError;
      }
      return value as unknown;
    }) as unknown;
  } catch {
    // Malformed JSON and a forbidden key collapse to the same client-visible outcome. The specific
    // reason is deliberately not surfaced: it would echo model output back to the caller.
    throw AiOutputInvalidError;
  }

  // 3. SHAPE GATE. Must be a PLAIN object — arrays, null and primitives are rejected. `class-validator`
  //    would otherwise happily validate an array-shaped instance into something surprising.
  if (!isPlainObject(parsed)) {
    throw AiOutputInvalidError;
  }

  // 4. DTO VALIDATION — stricter than lib/validation `validateBody`, which whitelists silently:
  //    `forbidNonWhitelisted` makes an unknown key from the model a REJECTION, so no smuggled field
  //    can survive to the persisted `output`.
  const instance = plainToInstance(ComplaintParseOutputDto, parsed);
  const errors = await validate(instance, {
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
  });
  if (errors.length > 0) {
    throw AiOutputInvalidError;
  }

  return instance;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === '[object Object]';
}
