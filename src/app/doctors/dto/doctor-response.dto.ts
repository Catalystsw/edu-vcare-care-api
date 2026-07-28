import type {DoctorProfile} from '../entity/doctor-profile.entity';
import type {DoctorSpecialtyRef} from '../types';

// Response DTO (CLAUDE.md §5.3) — controllers return this, never the entity. `id` is the public
// UUID; internal numeric ids never transit (PRD #8). `specialties` defaults to [] until the
// specialties module links them (spec §1 dependency). Built to also carry the US3 discovery shape.
export class DoctorResponseDto {
  id: string; // public_id
  userId: number;
  headline: string;
  bio: string | null;
  yearsExperience: number;
  languages: string[];
  consultationFee: number; // minor units
  currency: string;
  defaultSlotMinutes: number;
  timezone: string;
  verificationStatus: string;
  isAcceptingPatients: boolean;
  specialties: DoctorSpecialtyRef[];
  createdAt: string; // ISO-8601

  private constructor(entity: DoctorProfile, specialties: DoctorSpecialtyRef[]) {
    this.id = entity.publicId;
    this.userId = entity.userId;
    this.headline = entity.headline;
    this.bio = entity.bio;
    this.yearsExperience = entity.yearsExperience;
    this.languages = entity.languages;
    this.consultationFee = entity.consultationFee;
    this.currency = entity.currency;
    this.defaultSlotMinutes = entity.defaultSlotMinutes;
    this.timezone = entity.timezone;
    this.verificationStatus = entity.verificationStatus;
    this.isAcceptingPatients = entity.isAcceptingPatients;
    this.specialties = specialties;
    this.createdAt = entity.createdAt.toISOString();
  }

  static from(entity: DoctorProfile, specialties: DoctorSpecialtyRef[] = []): DoctorResponseDto {
    return new DoctorResponseDto(entity, specialties);
  }
}
