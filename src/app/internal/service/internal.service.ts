import {inject, injectable} from 'tsyringe';
import {DoctorProfileNotFoundError} from '../../doctors/errors';
import type {DoctorsService} from '../../doctors/service/doctors.service';
import {DOCTORS_SERVICE} from '../../doctors/tokens';
import type {SpecialtiesService} from '../../specialties/service/specialty.service';
import {SPECIALTIES_TOKENS} from '../../specialties/tokens';
import type {DoctorSummaryView} from '../types';

// Internal (S2S) module service (internal spec §1). A THIN composition layer — owns no table,
// entity, or repository; reads only through the `doctors` and `specialties` SERVICES (cross-module
// calls go through services, never another module's repository — CLAUDE.md §3). Returns a
// NON-CLINICAL composite (profile + specialty display names); the controller maps it to the DTO.
@injectable()
export class InternalService {
  constructor(
    @inject(DOCTORS_SERVICE) private readonly doctorsService: DoctorsService,
    @inject(SPECIALTIES_TOKENS.SpecialtiesService) private readonly specialtiesService: SpecialtiesService,
  ) {}

  // Compose the non-clinical doctor summary for the Identity numeric `userId` (spec §3, §4).
  // A single index-backed point read (`uq_doctor_profiles_user_id`, soft-delete aware) resolves the
  // profile; a soft-deleted / absent profile — or a patient-only user — is treated as NOT FOUND
  // (404, no enumeration signal). Specialty names are then fetched in one batched query (no N+1).
  async getDoctorSummary(userId: number): Promise<DoctorSummaryView> {
    const profile = await this.doctorsService.getProfileByUserId(userId);
    if (!profile) {
      throw DoctorProfileNotFoundError;
    }

    const specialties = await this.specialtiesService.listByDoctorId(profile.id);
    return {profile, specialtyNames: specialties.map((s) => s.name)};
  }
}
