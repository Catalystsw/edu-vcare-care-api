import {SpecialtyResponseDto} from '../../specialties/dto/specialty-response.dto';
import type {DoctorProfile} from '../../doctors/entity/doctor-profile.entity';
import type {Specialty} from '../../specialties/entity/specialty.entity';

// Public doctor projection (spec §3.1) — mirrors the contract `DoctorPublic`. Controllers return
// this, never the entity. DELIBERATELY OMITS `userId`, `timezone`, and `isAcceptingPatients`: the
// numeric Identity id never leaks, and a public caller sees no tz/accepting internals (spec §6).
// `id` is the EXTERNAL public_id (UUID). `displayName` is the Identity-hydrated name or the
// placeholder on a hydration miss (Case 2 — the service decides; degrade never fails).
export class DoctorPublicDto {
  id: string;
  displayName: string;
  headline: string;
  bio: string | null;
  yearsExperience: number;
  languages: string[];
  consultationFee: number; // minor units
  currency: string;
  specialties: SpecialtyResponseDto[];

  private constructor(doctor: DoctorProfile, specialties: Specialty[], displayName: string) {
    this.id = doctor.publicId;
    this.displayName = displayName;
    this.headline = doctor.headline;
    this.bio = doctor.bio;
    this.yearsExperience = doctor.yearsExperience;
    this.languages = doctor.languages;
    this.consultationFee = doctor.consultationFee;
    this.currency = doctor.currency;
    this.specialties = specialties.map(SpecialtyResponseDto.from);
  }

  static from(
    doctor: DoctorProfile,
    specialties: Specialty[],
    displayName: string,
  ): DoctorPublicDto {
    return new DoctorPublicDto(doctor, specialties, displayName);
  }
}
