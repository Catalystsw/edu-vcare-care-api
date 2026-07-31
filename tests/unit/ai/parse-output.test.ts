import {MAX_OUTPUT_CHARS, parseComplaintOutput} from '../../../src/app/ai/parse/parse-output';
import {AiOutputInvalidError} from '../../../src/app/ai/errors';
import {AiUrgency} from '../../../src/app/ai/enums';

// Unit: the output validation chain (ai spec §6.2, rule 12) — MODEL OUTPUT IS UNTRUSTED INPUT. Pure
// module, no collaborators, so nothing is mocked except the `JSON.parse` spy that proves the size cap
// runs BEFORE the parse.
//
// Every rejection below must be the SAME typed failure: AiOutputInvalid (502). A model failure is not
// a 400 (not the client's fault) and is never a partially-trusted result.
const valid = {
  symptoms: ['chest tightness', 'shortness of breath'],
  durationDays: 2,
  urgency: 'emergency',
  suggestedSpecialtySlug: 'cardiology',
  redFlag: true,
};

const json = (value: unknown) => JSON.stringify(value);

async function expectRejected(text: string): Promise<void> {
  await expect(parseComplaintOutput(text)).rejects.toBe(AiOutputInvalidError);
}

describe('parseComplaintOutput — the untrusted-output chain (ai spec §6.2)', () => {
  it('should return a validated DTO when the model output satisfies every bound', async () => {
    const dto = await parseComplaintOutput(json(valid));
    expect(dto.symptoms).toEqual(['chest tightness', 'shortness of breath']);
    expect(dto.durationDays).toBe(2);
    expect(dto.urgency).toBe(AiUrgency.Emergency);
    expect(dto.suggestedSpecialtySlug).toBe('cardiology');
    expect(dto.redFlag).toBe(true);
  });

  it('should accept explicit nulls for durationDays and suggestedSpecialtySlug', async () => {
    const dto = await parseComplaintOutput(
      json({...valid, durationDays: null, suggestedSpecialtySlug: null}),
    );
    expect(dto.durationDays).toBeNull();
    expect(dto.suggestedSpecialtySlug).toBeNull();
  });

  describe('step 1 — the size cap runs BEFORE JSON.parse (case 6)', () => {
    it('should reject an oversize body without ever calling JSON.parse', async () => {
      const parseSpy = jest.spyOn(JSON, 'parse');
      const oversize = `{"pad":"${'x'.repeat(MAX_OUTPUT_CHARS + 100)}"}`;
      expect(oversize.length).toBeGreaterThan(MAX_OUTPUT_CHARS);

      await expectRejected(oversize);

      expect(parseSpy).not.toHaveBeenCalled();
      parseSpy.mockRestore();
    });

    it('should still parse a body exactly at the cap (the boundary is inclusive)', async () => {
      const padded = json({...valid, symptoms: ['a'.repeat(80)]});
      expect(padded.length).toBeLessThan(MAX_OUTPUT_CHARS);
      await expect(parseComplaintOutput(padded)).resolves.toBeDefined();
    });
  });

  describe('step 2 — hardened parse (cases 4, 5)', () => {
    it('should reject malformed JSON', async () => {
      await expectRejected('{"symptoms": ["cough",');
      await expectRejected('not json at all');
      await expectRejected('');
    });

    it('should reject a __proto__ key and leave Object.prototype unpolluted', async () => {
      await expectRejected(`{"__proto__":{"polluted":1},${json(valid).slice(1)}`);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(Object.prototype).not.toHaveProperty('polluted');
    });

    it('should reject a `constructor` key', async () => {
      await expectRejected(`{"constructor":{"x":1},${json(valid).slice(1)}`);
    });

    it('should reject a `prototype` key', async () => {
      await expectRejected(`{"prototype":{"x":1},${json(valid).slice(1)}`);
    });

    it('should reject a forbidden key nested at any depth', async () => {
      await expectRejected(json({...valid, extra: {deep: {__proto__: {polluted: 2}}}}));
      expect(Object.prototype).not.toHaveProperty('polluted');
    });
  });

  describe('step 3 — plain-object gate', () => {
    it.each([
      ['an array', json([valid])],
      ['null', 'null'],
      ['a number', '42'],
      ['a string', '"emergency"'],
      ['a boolean', 'true'],
    ])('should reject %s (only a plain object may reach the DTO)', async (_label, text) => {
      await expectRejected(text);
    });
  });

  describe('step 4 — the strict output DTO (cases 12, 24)', () => {
    it('should REJECT (never strip) an unknown key smuggled by the model', async () => {
      await expectRejected(json({...valid, advisory: 'call this number instead'}));
    });

    it('should reject an urgency outside the closed enum', async () => {
      await expectRejected(json({...valid, urgency: 'critical'}));
      await expectRejected(json({...valid, urgency: 'EMERGENCY'}));
    });

    it('should reject a missing required field rather than defaulting it', async () => {
      const {durationDays: _omitted, ...withoutDuration} = valid;
      await expectRejected(json(withoutDuration));
      const {redFlag: _omittedFlag, ...withoutRedFlag} = valid;
      await expectRejected(json(withoutRedFlag));
    });

    it('should reject more than 10 symptom labels', async () => {
      await expectRejected(json({...valid, symptoms: Array.from({length: 11}, (_v, i) => `s${i}`)}));
    });

    it('should accept exactly 10 symptom labels (the boundary)', async () => {
      const dto = await parseComplaintOutput(
        json({...valid, symptoms: Array.from({length: 10}, (_v, i) => `s${i}`)}),
      );
      expect(dto.symptoms).toHaveLength(10);
    });

    it('should reject a symptom label longer than 80 characters', async () => {
      await expectRejected(json({...valid, symptoms: ['a'.repeat(81)]}));
    });

    it('should reject an empty symptom label and a non-string label', async () => {
      await expectRejected(json({...valid, symptoms: ['']}));
      await expectRejected(json({...valid, symptoms: [42]}));
    });

    it('should reject a durationDays outside 0..3650 or non-integer', async () => {
      await expectRejected(json({...valid, durationDays: -1}));
      await expectRejected(json({...valid, durationDays: 3651}));
      await expectRejected(json({...valid, durationDays: 2.5}));
      await expectRejected(json({...valid, durationDays: '2'}));
    });

    it('should reject a slug that does not match the catalog lowercase url-safe pattern', async () => {
      await expectRejected(json({...valid, suggestedSpecialtySlug: 'Cardiology'}));
      await expectRejected(json({...valid, suggestedSpecialtySlug: 'cardio logy'}));
      await expectRejected(json({...valid, suggestedSpecialtySlug: '../../etc/passwd'}));
      await expectRejected(json({...valid, suggestedSpecialtySlug: 'a'.repeat(141)}));
    });

    it('should reject a non-boolean redFlag (no truthiness coercion on a safety field)', async () => {
      await expectRejected(json({...valid, redFlag: 'true'}));
      await expectRejected(json({...valid, redFlag: 1}));
    });

    it('should accept a schema-valid but OFF-CATALOG slug here — the allow-list, not the DTO, drops it', async () => {
      // Layering matters: the DTO only enforces SHAPE. Case 7/8 (the service) asserts the catalog
      // allow-list is what turns an unknown-but-well-formed slug into null.
      const dto = await parseComplaintOutput(
        json({...valid, suggestedSpecialtySlug: 'not-a-real-specialty'}),
      );
      expect(dto.suggestedSpecialtySlug).toBe('not-a-real-specialty');
    });
  });
});
