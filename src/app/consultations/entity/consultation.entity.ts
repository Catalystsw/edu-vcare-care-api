// Plain domain object (CLAUDE.md §5.1) — no decorators, no DB knowledge. Mirrors one
// `consultations` row after the repository has narrowed bigints to numbers. `startsAt`/`endsAt`/
// `joinedAt`/timestamps stay Date (TIMESTAMPTZ UTC). The four snapshot columns (durationMinutes,
// priceAmount, currency, patientTimezone) are write-once (ADR 0005).
export class Consultation {
  id!: number;
  publicId!: string;
  doctorId!: number; // doctor_profiles.id
  patientId!: number; // patient_profiles.id
  typeId!: number; // consultation_types.id
  startsAt!: Date;
  endsAt!: Date;
  durationMinutes!: number; // snapshot
  priceAmount!: number; // snapshot — minor units
  currency!: string; // snapshot
  status!: string; // ConsultationStatus
  complaintText!: string | null;
  patientTimezone!: string; // snapshot — IANA
  meetingUrl!: string | null; // doctor-supplied; gated to the session window on read
  joinedAt!: Date | null;
  cancelReason!: string | null;
  cancelledBy!: number | null; // Identity user_id
  createdAt!: Date;
  updatedAt!: Date;

  // Public UUIDs of the related rows, populated by the repository read-query joins (or set by the
  // service on the booking path from the already-loaded profiles/type). The external DTO addresses
  // by these, never by the internal numeric FK ids (PRD #8). Empty string until resolved.
  doctorPublicId = '';
  patientPublicId = '';
  typePublicId = '';

  // Counterparty Identity user_ids (from the joins) — NOT surfaced in the DTO; used only to feed
  // the best-effort Identity Case-2 name hydration (spec §4.4 rule 23). 0 until resolved.
  doctorUserId = 0;
  patientUserId = 0;

  constructor(partial: Partial<Consultation>) {
    Object.assign(this, partial);
  }
}
