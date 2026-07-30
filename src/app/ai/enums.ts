// AI module vocabulary (CLAUDE.md §5.8). Every value is persisted verbatim and is mirrored by a
// `VARCHAR CHECK` in src/migrations/20260730000000_create_ai_inferences.ts — change one and you
// must change the other in the same commit.

// What kind of inference the row records. One value today; the column is VARCHAR(40) with a CHECK
// so a later capability is an append-only change rather than a type migration.
export enum AiInferenceKind {
  ComplaintParse = 'complaint_parse',
}

// The outcome of one attempt. `refused` is a first-class OUTCOME, not a hidden error: the model
// declining is information about the request, and burying it as a 500 would hide real spend.
export enum AiInferenceStatus {
  Succeeded = 'succeeded',
  Failed = 'failed',
  Refused = 'refused',
}

// Routing urgency. A CLOSED enum, checked server-side after the model answers — the model cannot
// invent a fifth level. `emergency` is coupled to `redFlag` in both directions (ai spec rule 14).
export enum AiUrgency {
  Routine = 'routine',
  Soon = 'soon',
  Urgent = 'urgent',
  Emergency = 'emergency',
}
