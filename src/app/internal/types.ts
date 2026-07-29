import type {DoctorProfile} from '../doctors/entity/doctor-profile.entity';

// Module type aliases (CLAUDE.md §6 — no inline interfaces in service/controller files). The
// composite the service returns and the controller maps to the response DTO: a `doctor_profiles`
// projection plus resolved specialty display names — NON-clinical only (internal spec §3.1, §4.4).
export interface DoctorSummaryView {
  profile: DoctorProfile;
  specialtyNames: string[];
}
