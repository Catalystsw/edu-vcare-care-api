import type {DoctorProfile} from '../../doctors/entity/doctor-profile.entity';

// Response DTO (CLAUDE.md §5.3) — the controller returns this, never an entity. Mirrors the
// contract's `InternalDoctorSummary` EXACTLY (internal spec §3.1). Every field is NON-CLINICAL:
// profile status + specialty display names + the commercial fee/currency. `from()` accepts ONLY a
// `doctor_profiles` projection plus specialty names, so a clinical value cannot be constructed
// into the response (spec §4.4). Keyed by Identity's numeric `userId`; `doctorId` is the public
// UUID (`doctor_profiles.public_id`) — the internal numeric profile id never transits.
export class InternalDoctorSummaryResponseDto {
  userId: number; // doctor_profiles.user_id (Identity numeric id)
  doctorId: string; // doctor_profiles.public_id (UUID)
  headline: string;
  verificationStatus: string; // pending|under_review|verified|rejected|suspended
  isAcceptingPatients: boolean;
  specialties: string[]; // specialty display names
  consultationFee: number; // minor units (commercial, non-clinical)
  currency: string; // ISO 4217

  private constructor(profile: DoctorProfile, specialtyNames: string[]) {
    this.userId = profile.userId;
    this.doctorId = profile.publicId;
    this.headline = profile.headline;
    this.verificationStatus = profile.verificationStatus;
    this.isAcceptingPatients = profile.isAcceptingPatients;
    this.specialties = specialtyNames;
    this.consultationFee = profile.consultationFee;
    this.currency = profile.currency;
  }

  static from(profile: DoctorProfile, specialtyNames: string[]): InternalDoctorSummaryResponseDto {
    return new InternalDoctorSummaryResponseDto(profile, specialtyNames);
  }
}
