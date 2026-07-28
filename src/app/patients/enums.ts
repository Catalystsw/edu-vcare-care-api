// Patients vocabulary (CLAUDE.md §5.8). The status sets below are the caller-supplied argument
// to the ConsultationRelationshipPort probe (spec §3.3, §7). They are *string literals* — the
// canonical ConsultationStatus enum is owned by the `consultations` module (US4); patients only
// names the subsets it needs, so it never imports consultations internals.

// Profile access (GET /patients/{id}): a doctor may view the profile of a patient they have a
// real care relationship with — booked/waiting/in_progress/completed (excludes cancelled/
// no_show). Widened beyond `completed` so a doctor can prepare for an upcoming visit (spec §9).
export const PROFILE_ACCESS_STATUSES: readonly string[] = [
  'booked',
  'waiting',
  'in_progress',
  'completed',
] as const;

// Record access (GET /patients/{id}/records): stricter than profile access — a record exists
// only for a completed consultation, so the doctor branch requires `completed` (spec §3.4, §7).
export const RECORD_ACCESS_STATUSES: readonly string[] = ['completed'] as const;
