import type {PatientProfile} from '../entity/patient-profile.entity';

// Response DTO (CLAUDE.md §5.3) — controllers return this, never the entity. `id` is the
// external `public_id` (UUID); the internal numeric `id` is never exposed (PRD #8). There is no
// separate redacted shape — a caller reaching a profile at all (self, or a consulted doctor) may
// see its full non-clinical content, and no clinical field lives on this table (spec §3.2).
export class PatientResponseDto {
  id: string;
  userId: number;
  dateOfBirth: string | null;
  gender: string | null;
  bloodType: string | null;
  allergies: string | null;
  chronicConditions: string | null;
  timezone: string;

  private constructor(entity: PatientProfile) {
    this.id = entity.publicId;
    this.userId = entity.userId;
    this.dateOfBirth = entity.dateOfBirth;
    this.gender = entity.gender;
    this.bloodType = entity.bloodType;
    this.allergies = entity.allergies;
    this.chronicConditions = entity.chronicConditions;
    this.timezone = entity.timezone;
  }

  static from(entity: PatientProfile): PatientResponseDto {
    return new PatientResponseDto(entity);
  }
}
