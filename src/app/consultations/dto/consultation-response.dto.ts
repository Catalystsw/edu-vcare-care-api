import type {Consultation} from '../entity/consultation.entity';

// Response DTO (CLAUDE.md §5.3) — mirrors the contract `Consultation` schema. Controllers always
// return this, never the entity. `id`/`doctorId`/`patientId`/`typeId` carry PUBLIC ids resolved by
// the service (the entity holds internal numeric ids); the service supplies them via `PublicIds`.
//
// `meetingUrl` is GATED (spec §3.3, §4.2 rule 8): it is emitted only when `revealMeetingUrl` is
// true (the caller is inside the session window); otherwise `null` even if a link is stored.
export class ConsultationDto {
  id: string; // public_id
  doctorId: string; // doctor_profiles.public_id
  patientId: string; // patient_profiles.public_id
  typeId: string; // consultation_types.public_id
  startsAt: string;
  endsAt: string;
  status: string;
  complaintText: string | null;
  patientTimezone: string;
  durationMinutes: number;
  priceAmount: number; // minor units
  currency: string;
  meetingUrl: string | null; // gated
  joinedAt: string | null;
  cancelReason: string | null;
  cancelledBy: number | null; // Identity user_id
  createdAt: string;

  private constructor(entity: Consultation, revealMeetingUrl: boolean) {
    this.id = entity.publicId;
    this.doctorId = entity.doctorPublicId;
    this.patientId = entity.patientPublicId;
    this.typeId = entity.typePublicId;
    this.startsAt = entity.startsAt.toISOString();
    this.endsAt = entity.endsAt.toISOString();
    this.status = entity.status;
    this.complaintText = entity.complaintText;
    this.patientTimezone = entity.patientTimezone;
    this.durationMinutes = entity.durationMinutes;
    this.priceAmount = entity.priceAmount;
    this.currency = entity.currency;
    this.meetingUrl = revealMeetingUrl ? entity.meetingUrl : null;
    this.joinedAt = entity.joinedAt ? entity.joinedAt.toISOString() : null;
    this.cancelReason = entity.cancelReason;
    this.cancelledBy = entity.cancelledBy;
    this.createdAt = entity.createdAt.toISOString();
  }

  static from(entity: Consultation, revealMeetingUrl = false): ConsultationDto {
    return new ConsultationDto(entity, revealMeetingUrl);
  }
}
