// Module type aliases (CLAUDE.md §6 — no inline interfaces in service/controller). The admin
// module owns no entity/repository; these describe the composite shapes the service returns to
// the controller (which maps them to the reused doctors DTOs + the admin list-item DTO).
import type {PaginationMeta} from '../../lib/http/pagination/cursor-pagination';
import type {DoctorProfile} from '../doctors/entity/doctor-profile.entity';
import type {DoctorApplication} from '../doctors/types';

// One row of GET /admin/applications: the doctor plus the applicant's hydrated display name
// (Case 2 — batch-hydrated via IdentityClient, placeholder on Identity outage; spec §3.1).
export interface AdminApplicationListItem {
  doctor: DoctorProfile;
  applicantName: string;
}

// The cursor-paginated admin applications page returned by AdminService.listApplications.
export interface AdminApplicationsPage {
  items: AdminApplicationListItem[];
  meta: PaginationMeta;
}

// Re-exported so the controller/service reference the detail shape from one place. The detail
// view (doctor + documents-with-signed-URLs) is produced by DoctorsService (spec §3.2).
export type {DoctorApplication};
