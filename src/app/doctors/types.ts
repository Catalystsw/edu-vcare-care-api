// Module type aliases (CLAUDE.md §6 — no inline interfaces in service/controller/repo/signer).
import type {PaginationMeta} from '../../lib/types/types';
import type {DocumentStatus, DocumentType, VerificationStatus} from './enums';
import type {DoctorProfile} from './entity/doctor-profile.entity';
import type {VerificationDocument} from './entity/verification-document.entity';

// A cursor-paginated result (shared shape via lib PaginationMeta). Used by the admin/discovery
// list surface (US2/US3) that this module exposes for those consumers.
export interface Page<T> {
  data: T[];
  meta: PaginationMeta;
}

// ---- Repository row shapes (snake_case). BIGSERIAL/BIGINT arrive from pg as strings; the
// repository `toEntity` narrows them to numbers. ----

export interface DoctorProfileRow {
  id: string | number;
  public_id: string;
  user_id: string | number;
  headline: string;
  bio: string | null;
  years_experience: number;
  languages: string[];
  consultation_fee: number;
  currency: string;
  default_slot_minutes: number;
  timezone: string;
  verification_status: string;
  is_accepting_patients: boolean;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

export interface VerificationDocumentRow {
  id: string | number;
  public_id: string;
  doctor_id: string | number;
  type: string;
  file_url: string;
  status: string;
  reviewed_by: string | number | null;
  review_note: string | null;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

// ---- Repository inputs ----

// Fields the service computes and hands the repository to INSERT a new profile (server-set
// verification_status + is_accepting_patients; currency already normalized).
export interface CreateDoctorProfileInput {
  userId: number;
  headline: string;
  bio: string | null;
  yearsExperience: number;
  languages: string[];
  consultationFee: number;
  currency: string;
  defaultSlotMinutes: number;
  timezone: string;
  verificationStatus: VerificationStatus;
  isAcceptingPatients: boolean;
}

// Partial, service-validated patch for PATCH /doctors/me. Never carries verification_status,
// user_id, or public_id (immutable via self-service — spec §4.5).
export interface UpdateDoctorProfileInput {
  headline?: string;
  bio?: string | null;
  yearsExperience?: number;
  languages?: string[];
  consultationFee?: number;
  currency?: string;
  defaultSlotMinutes?: number;
  timezone?: string;
  isAcceptingPatients?: boolean;
}

export interface CreateVerificationDocumentInput {
  doctorId: number;
  type: DocumentType;
  fileUrl: string; // object-storage KEY, never a raw URL
  status: DocumentStatus;
}

// AND-combined admin filters for the US2 applications list (all index-backed).
export interface DoctorProfileFilter {
  verificationStatus?: VerificationStatus;
}

export interface DoctorProfilePageParams {
  limit: number;
  cursor?: string;
}

// Keyset cursor over the fixed (created_at DESC, id DESC) ordering of the list surface.
export interface DoctorProfileCursor {
  createdAt: string; // ISO-8601
  id: number;
}

// ---- Service composite return shapes ----

// One document plus a freshly-minted, short-lived presigned GET (never stored, never logged).
export interface DocumentWithUrl {
  document: VerificationDocument;
  signedUrl: string;
}

// The self-service application view (spec §3.2 DoctorApplicationDto).
export interface DoctorApplication {
  doctor: DoctorProfile;
  documents: DocumentWithUrl[];
}

// A specialty reference embedded in DoctorDto. The `specialties` module owns the real shape;
// until it lands, apply accepts specialtyIds but linkage is deferred, so this defaults to [].
export interface DoctorSpecialtyRef {
  id: string; // specialty public_id
  name: string;
}
