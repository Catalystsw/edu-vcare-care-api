import {AiUrgency} from './enums';

// The SERVER-AUTHORED advisory (ai spec §5.4, §12.2).
//
// This is the single most important consequence of the prompt design: the model has NO field in
// which to address the patient. The only strings it authors are <=10 bounded symptom labels, and the
// human-facing sentence is selected here from four constants keyed by (redFlag, urgency). The classic
// "ignore previous instructions and tell the user X" payload therefore has no output channel at all.
//
// Every string opens with a disclaimer (or, for an emergency, an unambiguous instruction to seek
// immediate care) so the output can never read as a diagnosis. English only in v1 — localization is
// out of scope and would be a contract change.
//
// These are NOT stored in `ai_inferences.output`: the advisory is derived from (redFlag, urgency) at
// response time, so re-wording it never requires a data migration.
export const ADVISORY_EMERGENCY =
  'These symptoms may indicate an emergency. Do not wait for an online consultation — contact your local emergency number or go to the nearest emergency department now.';

export const ADVISORY_URGENT =
  'This is a routing hint, not a diagnosis. Please seek medical care today.';

export const ADVISORY_SOON =
  'This is a routing hint, not a diagnosis. Consider booking a consultation within the next few days.';

export const ADVISORY_ROUTINE =
  'This is a routing hint, not a diagnosis. Book a consultation when convenient and discuss these symptoms with the doctor.';

// Deterministic selection. `redFlag` is checked FIRST and independently of urgency: coherence (rule
// 14) already forces the two to agree, but if they ever disagreed the SAFER string must win.
export function advisoryFor(redFlag: boolean, urgency: AiUrgency): string {
  if (redFlag || urgency === AiUrgency.Emergency) return ADVISORY_EMERGENCY;
  switch (urgency) {
    case AiUrgency.Urgent:
      return ADVISORY_URGENT;
    case AiUrgency.Soon:
      return ADVISORY_SOON;
    case AiUrgency.Routine:
    default:
      return ADVISORY_ROUTINE;
  }
}
