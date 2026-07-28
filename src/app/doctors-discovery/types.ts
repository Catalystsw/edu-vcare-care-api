// Module type aliases (CLAUDE.md §6 — no inline interfaces in service/controller/repository/
// routes/slot-window). All discovery shapes live here.
import type {PaginationMeta} from '../../lib/types/types';
import type {DoctorProfile} from '../doctors/entity/doctor-profile.entity';
import type {Specialty} from '../specialties/entity/specialty.entity';

// The three allow-listed, index-backed sort columns (spec §4.3 rule 7). The validated `sortBy`
// maps to one of these fixed identifiers; nothing else ever reaches SQL.
export type DoctorSortColumn = 'created_at' | 'consultation_fee' | 'years_experience';

// A cursor-paginated result (shared meta shape).
export interface Page<T> {
  data: T[];
  meta: PaginationMeta;
}

// Service-built, index-backed search filters (already resolved: `specialty` slug → numeric id).
// Treated read-only by the repository.
export interface DoctorSearchFilter {
  specialtyId?: number; // resolved from the slug via SpecialtiesService (join doctor_specialties)
  language?: string; // single ISO code — languages @> ARRAY[language]
  minFee?: number; // minor units
  maxFee?: number; // minor units
}

// Keyset pagination params for the search (over (sortColumn, id), stable id tiebreak).
export interface DoctorSearchPageParams {
  limit: number;
  cursor?: string;
  sortBy: DoctorSortColumn;
  sortOrder: 'asc' | 'desc';
}

// Opaque keyset cursor: the last row's sort-column value (as text — timestamp ISO or numeric
// string) plus its stable numeric id.
export interface DoctorSearchCursor {
  value: string;
  id: number;
}

// A doctor row plus its (batched) specialties, assembled by the repository for the page. The
// display name is hydrated separately (Identity, Case 2) so a hydration outage never blocks this.
export interface DoctorWithSpecialties {
  doctor: DoctorProfile;
  specialties: Specialty[];
}

// The service-assembled public view the controller maps to DoctorPublicDto. `displayName` is
// already resolved (hydrated Identity name or the placeholder on a Case-2 miss).
export interface DoctorPublicView {
  doctor: DoctorProfile;
  specialties: Specialty[];
  displayName: string;
}

// The service inputs the controller builds from the validated query DTO (read-only).
export interface DoctorSearchInput {
  specialty?: string; // slug
  language?: string;
  minFee?: number;
  maxFee?: number;
  availableFrom?: string; // best-effort secondary filter (spec §4.3 rule 10)
  cursor?: string;
  limit?: number;
  sortBy?: string; // validated against the allow-list in the service → InvalidSortField
  sortOrder?: 'asc' | 'desc';
}

export interface SlotQueryInput {
  from: string; // YYYY-MM-DD (doctor tz)
  to: string; // YYYY-MM-DD (doctor tz)
  typeId: string; // consultation_types.public_id (UUID v4)
}

// The fully-assembled slots result the controller maps to the DTO.
export interface SlotComputation {
  slots: SlotInterval[];
  doctorTimezone: string;
  patientTimezone: string;
  typeId: string;
  durationMinutes: number;
}

// A single computed slot — UTC instants (emitted as ISO-8601 on the wire).
export interface SlotInterval {
  startsAt: Date;
  endsAt: Date;
}

// A half-open UTC instant window [from, to) — the effective, clamped compute bounds and the
// booked-consultation read window (matches ConsultationsService.getBookedForDoctor's window shape).
export interface InstantWindow {
  from: Date;
  to: Date;
}

// A booked-consultation instant window [start, end) subtracted from a working window.
export interface BookingInterval {
  start: Date;
  end: Date;
}

// A doctor-tz availability block for one local date, in minutes-since-local-midnight [start, end).
export interface AvailabilityBlock {
  start: number;
  end: number;
}

// A UTC free interval [start, end) produced by subtracting bookings from a working window.
export interface FreeInterval {
  start: Date;
  end: Date;
}

export type {DoctorProfile, Specialty};
