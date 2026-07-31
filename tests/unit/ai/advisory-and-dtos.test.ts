import {
  ADVISORY_EMERGENCY,
  ADVISORY_ROUTINE,
  ADVISORY_SOON,
  ADVISORY_URGENT,
  advisoryFor,
} from '../../../src/app/ai/advisory';
import {estimateCostUsd} from '../../../src/app/ai/cost';
import {AiInferenceDto} from '../../../src/app/ai/dto/ai-inference-response.dto';
import {ComplaintParseDto} from '../../../src/app/ai/dto/complaint-parse-response.dto';
import {AiInference} from '../../../src/app/ai/entity/ai-inference.entity';
import {AiInferenceKind, AiInferenceStatus, AiUrgency} from '../../../src/app/ai/enums';
import {Specialty} from '../../../src/app/specialties/entity/specialty.entity';
import type {ComplaintParseOutput} from '../../../src/app/ai/types';

// Unit: the SERVER-AUTHORED advisory (rule 14, ai spec §12.2) and the two response DTOs (§3.3).
// Pure — no collaborators to mock. The point of these assertions: the model has no channel in which
// to address the patient, and neither DTO may leak the spend/forensics fingerprint.
const CREATED_AT = new Date('2026-07-30T10:00:00.000Z');

function output(overrides: Partial<ComplaintParseOutput> = {}): ComplaintParseOutput {
  return {
    symptoms: ['chest tightness'],
    durationDays: 2,
    suggestedSpecialtySlug: 'cardiology',
    urgency: AiUrgency.Emergency,
    redFlag: true,
    slugRejected: false,
    backstopMatched: false,
    cached: false,
    ...overrides,
  };
}

function inference(overrides: Partial<AiInference> = {}): AiInference {
  return new AiInference({
    id: 11,
    publicId: '3f1b6c62-6c1e-4a4b-8e0e-9d2c0a11b2c3',
    kind: AiInferenceKind.ComplaintParse,
    requestedByUserId: 42,
    inputSha256: 'a'.repeat(64),
    inputChars: 33,
    status: AiInferenceStatus.Succeeded,
    output: output(),
    errorCode: null,
    redFlag: true,
    model: 'gpt-5.4-mini-2026-03-17',
    promptVersion: 'cp-1',
    inputTokens: 320,
    outputTokens: 48,
    latencyMs: 812,
    createdAt: CREATED_AT,
    ...overrides,
  });
}

const specialty = new Specialty({
  id: 5,
  publicId: 'ccccdddd-6c1e-4a4b-8e0e-9d2c0a11b2c3',
  name: 'Cardiology',
  slug: 'cardiology',
  description: null,
  createdAt: CREATED_AT,
  updatedAt: CREATED_AT,
});

describe('advisoryFor — the advisory is a SERVER constant, never model prose (rule 14)', () => {
  it('should return the emergency advisory when redFlag is true', () => {
    expect(advisoryFor(true, AiUrgency.Emergency)).toBe(ADVISORY_EMERGENCY);
  });

  it('should return the emergency advisory when urgency is emergency even if redFlag were false', () => {
    // Coherence already forces the pair; if they ever disagreed the SAFER string must win.
    expect(advisoryFor(false, AiUrgency.Emergency)).toBe(ADVISORY_EMERGENCY);
  });

  it.each([
    [AiUrgency.Urgent, ADVISORY_URGENT],
    [AiUrgency.Soon, ADVISORY_SOON],
    [AiUrgency.Routine, ADVISORY_ROUTINE],
  ])('should return the %s advisory for a non-red-flag result', (urgency, expected) => {
    expect(advisoryFor(false, urgency)).toBe(expected);
  });

  it('should open every non-emergency advisory with the "not a diagnosis" disclaimer', () => {
    for (const text of [ADVISORY_URGENT, ADVISORY_SOON, ADVISORY_ROUTINE]) {
      expect(text.startsWith('This is a routing hint, not a diagnosis.')).toBe(true);
    }
    expect(ADVISORY_EMERGENCY).toContain('emergency');
  });
});

describe('estimateCostUsd — observability only, never enforcement (ai spec §14.2)', () => {
  it('should return undefined while both price envs are 0, so the log field is omitted', () => {
    expect(estimateCostUsd(1_000, 500, 0, 0)).toBeUndefined();
  });

  it('should compute a six-decimal estimate when a price is configured', () => {
    // 1M input tokens at $0.15 + 1M output tokens at $0.60.
    expect(estimateCostUsd(1_000_000, 1_000_000, 0.15, 0.6)).toBeCloseTo(0.75, 6);
    expect(estimateCostUsd(300, 40, 0.15, 0.6)).toBe(0.000069);
  });

  it('should stay defined when only one side is priced', () => {
    expect(estimateCostUsd(1_000_000, 0, 0.15, 0)).toBe(0.15);
  });
});

describe('ComplaintParseDto.from (ai spec §3.3)', () => {
  it('should expose the public_id, the validated output and a catalog specialty object', () => {
    const dto = ComplaintParseDto.from(inference(), specialty);
    expect(dto).toMatchObject({
      id: '3f1b6c62-6c1e-4a4b-8e0e-9d2c0a11b2c3',
      symptoms: ['chest tightness'],
      durationDays: 2,
      urgency: AiUrgency.Emergency,
      redFlag: true,
      advisory: ADVISORY_EMERGENCY,
      model: 'gpt-5.4-mini-2026-03-17',
      promptVersion: 'cp-1',
      createdAt: '2026-07-30T10:00:00.000Z',
    });
    expect(dto.suggestedSpecialty).toEqual({
      id: 'ccccdddd-6c1e-4a4b-8e0e-9d2c0a11b2c3',
      name: 'Cardiology',
      slug: 'cardiology',
    });
  });

  it('should return a null specialty when the slug was rejected by the allow-list (rule 13)', () => {
    const dto = ComplaintParseDto.from(
      inference({output: output({suggestedSpecialtySlug: null, slugRejected: true})}),
      null,
    );
    expect(dto.suggestedSpecialty).toBeNull();
  });

  it('should never expose input_sha256, token counts or the numeric id', () => {
    const dto = ComplaintParseDto.from(inference(), specialty) as unknown as Record<string, unknown>;
    for (const forbidden of [
      'inputSha256',
      'input_sha256',
      'inputTokens',
      'outputTokens',
      'inputChars',
      'requestedByUserId',
    ]) {
      expect(dto).not.toHaveProperty(forbidden);
    }
    expect(dto.id).not.toBe(11);
  });
});

describe('AiInferenceDto.from (ai spec §3.3)', () => {
  it('should project the stored slug from the JSONB, so a history page costs one query', () => {
    const dto = AiInferenceDto.from(inference());
    expect(dto).toMatchObject({
      id: '3f1b6c62-6c1e-4a4b-8e0e-9d2c0a11b2c3',
      kind: 'complaint_parse',
      status: 'succeeded',
      urgency: AiUrgency.Emergency,
      symptoms: ['chest tightness'],
      durationDays: 2,
      suggestedSpecialtySlug: 'cardiology',
      redFlag: true,
      cached: false,
      inputChars: 33,
      inputTokens: 320,
      outputTokens: 48,
      latencyMs: 812,
      errorCode: null,
    });
  });

  it('should null the urgency and empty the symptoms for a failed row', () => {
    const dto = AiInferenceDto.from(
      inference({
        status: AiInferenceStatus.Failed,
        output: null,
        errorCode: 'AiResponseIncomplete',
        redFlag: false,
        inputTokens: 120,
        outputTokens: 0,
      }),
    );
    expect(dto.urgency).toBeNull();
    expect(dto.symptoms).toEqual([]);
    expect(dto.durationDays).toBeNull();
    expect(dto.suggestedSpecialtySlug).toBeNull();
    expect(dto.cached).toBe(false);
    expect(dto.errorCode).toBe('AiResponseIncomplete');
  });

  it('should surface cached:true for a row served from the content-hash cache with zero spend', () => {
    const dto = AiInferenceDto.from(
      inference({output: output({cached: true}), inputTokens: 0, outputTokens: 0}),
    );
    expect(dto.cached).toBe(true);
    expect(dto.inputTokens).toBe(0);
    expect(dto.outputTokens).toBe(0);
  });

  it('should never expose input_sha256 — it is an internal fingerprint with no client use', () => {
    const dto = AiInferenceDto.from(inference()) as unknown as Record<string, unknown>;
    expect(dto).not.toHaveProperty('inputSha256');
    expect(dto).not.toHaveProperty('input_sha256');
    expect(JSON.stringify(dto)).not.toContain('a'.repeat(64));
  });
});
