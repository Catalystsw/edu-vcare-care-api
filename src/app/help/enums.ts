// Help vocabulary (CLAUDE.md §5.8). String enum values are persisted verbatim to
// `help_articles.audience VARCHAR(16)` and MUST match the CHECK constraint
// `chk_help_articles_audience` (audience IN ('patient','doctor')).
export enum Audience {
  PATIENT = 'patient',
  DOCTOR = 'doctor',
}
