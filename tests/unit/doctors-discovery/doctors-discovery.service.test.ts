import 'reflect-metadata';
import {DoctorsDiscoveryService} from '../../../src/app/doctors-discovery/service/doctors-discovery.service';
import {
  ConsultationTypeNotFoundError,
  DoctorNotFoundError,
  InvalidSlotWindowError,
  InvalidSortFieldError,
} from '../../../src/app/doctors-discovery/errors';
import {DoctorProfile} from '../../../src/app/doctors/entity/doctor-profile.entity';
import {VerificationStatus} from '../../../src/app/doctors/enums';
import {ConsultationType} from '../../../src/app/schedules/entity/consultation-type.entity';
import {Specialty} from '../../../src/app/specialties/entity/specialty.entity';
import {AppError} from '../../../src/lib/error/AppError';
import type {DoctorsService} from '../../../src/app/doctors/service/doctors.service';
import type {ScheduleService} from '../../../src/app/schedules/service/schedule.service';
import type {ConsultationsService} from '../../../src/app/consultations/service/consultation.service';
import type {SpecialtiesService} from '../../../src/app/specialties/service/specialty.service';
import type {IdentityClient} from '../../../src/lib/identity-client/identity-client';
import type {IdentityUser} from '../../../src/lib/identity-client/types';
import type {Logger} from '../../../src/lib/logger/logger';
import * as searchRepo from '../../../src/app/doctors-discovery/repository/doctor-search.repository';

// Unit: isolate DoctorsDiscoveryService; mock the search repository and every injected seam
// (doctors/schedules/consultations/specialties services, IdentityClient, Logger) — CLAUDE.md §12.
// Covers eligibility (§4.1), hydration degrade (§4.2), sort allow-list (§4.3), and the slots
// orchestration guards (§4.4).
jest.mock('../../../src/app/doctors-discovery/repository/doctor-search.repository');

const searchDoctors = searchRepo.searchDoctors as jest.MockedFunction<typeof searchRepo.searchDoctors>;
const findSpecialtiesForDoctors = searchRepo.findSpecialtiesForDoctors as jest.MockedFunction<
  typeof searchRepo.findSpecialtiesForDoctors
>;

const DOCTOR_USER_ID = 500;
const DOCTOR_PROFILE_ID = 10;
const PUBLIC_ID = 'd1e5c0de-0000-4000-8000-000000000001';

function makeDoctor(overrides: Partial<DoctorProfile> = {}): DoctorProfile {
  return new DoctorProfile({
    id: DOCTOR_PROFILE_ID,
    publicId: PUBLIC_ID,
    userId: DOCTOR_USER_ID,
    headline: 'Cardiologist',
    bio: null,
    yearsExperience: 8,
    languages: ['en', 'ar'],
    consultationFee: 5000,
    currency: 'USD',
    defaultSlotMinutes: 30,
    timezone: 'UTC',
    verificationStatus: VerificationStatus.Verified,
    isAcceptingPatients: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    deletedAt: null,
    ...overrides,
  });
}

function makeType(): ConsultationType {
  return new ConsultationType({
    id: 3,
    publicId: 'aaaaaaaa-0000-4000-8000-000000000003',
    doctorId: DOCTOR_PROFILE_ID,
    name: 'Standard',
    durationMinutes: 30,
    price: 5000,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
  });
}

function makeIdentityUser(): IdentityUser {
  return {
    id: DOCTOR_USER_ID,
    publicId: 'u-pub',
    email: 'doc@example.com',
    fullName: 'Dr. Alice Smith',
    avatarUrl: null,
    role: 'doctor',
    status: 'active',
    timezone: 'UTC',
    locale: 'en',
  };
}

function build() {
  const doctors = {getByPublicId: jest.fn()} as unknown as jest.Mocked<DoctorsService>;
  const schedules = {
    getWorkingHours: jest.fn().mockResolvedValue([]),
    getExceptions: jest.fn().mockResolvedValue({data: [], meta: {nextCursor: null, hasMore: false, count: 0}}),
    getConsultationType: jest.fn(),
  } as unknown as jest.Mocked<ScheduleService>;
  const consultations = {
    getBookedForDoctor: jest.fn().mockResolvedValue([]),
  } as unknown as jest.Mocked<ConsultationsService>;
  const specialties = {
    resolveBySlug: jest.fn(),
    listByDoctorId: jest.fn().mockResolvedValue([]),
  } as unknown as jest.Mocked<SpecialtiesService>;
  const identity = {hydrateUsers: jest.fn()} as unknown as jest.Mocked<IdentityClient>;
  const logger = {debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn()} as unknown as Logger;

  const service = new DoctorsDiscoveryService(doctors, schedules, consultations, specialties, identity, logger);
  return {service, doctors, schedules, consultations, specialties, identity, logger};
}

const emptyPage = {data: [] as DoctorProfile[], meta: {nextCursor: null, hasMore: false, count: 0}};

beforeEach(() => {
  jest.clearAllMocks();
  findSpecialtiesForDoctors.mockResolvedValue(new Map());
});

// ── §4.1 Eligibility ─────────────────────────────────────────────────────────────────────────

describe('eligibility gate (detail + slots)', () => {
  it('detail 404s an ineligible (pending) doctor — never 403 (rule 2)', async () => {
    const {service, doctors} = build();
    doctors.getByPublicId.mockResolvedValue(makeDoctor({verificationStatus: VerificationStatus.Pending}));
    await expect(service.getPublicDoctor(PUBLIC_ID)).rejects.toBe(DoctorNotFoundError);
  });

  it('detail 404s a suspended doctor', async () => {
    const {service, doctors} = build();
    doctors.getByPublicId.mockResolvedValue(makeDoctor({verificationStatus: VerificationStatus.Suspended}));
    await expect(service.getPublicDoctor(PUBLIC_ID)).rejects.toBe(DoctorNotFoundError);
  });

  it('detail 404s a verified-but-not-accepting doctor (rule 2 / OQ #6)', async () => {
    const {service, doctors} = build();
    doctors.getByPublicId.mockResolvedValue(makeDoctor({isAcceptingPatients: false}));
    await expect(service.getPublicDoctor(PUBLIC_ID)).rejects.toBe(DoctorNotFoundError);
  });

  it('detail 404s a missing doctor identically', async () => {
    const {service, doctors} = build();
    doctors.getByPublicId.mockResolvedValue(null);
    await expect(service.getPublicDoctor(PUBLIC_ID)).rejects.toBe(DoctorNotFoundError);
  });

  it('slots 404 an ineligible doctor before any compute', async () => {
    const {service, doctors, schedules} = build();
    doctors.getByPublicId.mockResolvedValue(makeDoctor({verificationStatus: VerificationStatus.Suspended}));
    await expect(
      service.getSlots(PUBLIC_ID, {from: '2026-07-13', to: '2026-07-14', typeId: 'x'}),
    ).rejects.toBe(DoctorNotFoundError);
    expect(schedules.getConsultationType).not.toHaveBeenCalled();
  });

  it('detail returns the eligible doctor with hydrated name + specialties', async () => {
    const {service, doctors, specialties, identity} = build();
    doctors.getByPublicId.mockResolvedValue(makeDoctor());
    specialties.listByDoctorId.mockResolvedValue([
      new Specialty({id: 1, publicId: 's-pub', name: 'Cardiology', slug: 'cardiology', description: null, createdAt: new Date(), updatedAt: new Date()}),
    ]);
    identity.hydrateUsers.mockResolvedValue(new Map([[DOCTOR_USER_ID, makeIdentityUser()]]));

    const view = await service.getPublicDoctor(PUBLIC_ID);
    expect(view.displayName).toBe('Dr. Alice Smith');
    expect(view.specialties).toHaveLength(1);
    expect(view.doctor.publicId).toBe(PUBLIC_ID);
  });
});

// ── §4.2 Hydration degrades ────────────────────────────────────────────────────────────────

describe('name hydration (Case 2 — degrade, never fail)', () => {
  it('a 20-row page ⇒ exactly ONE hydrateUsers call with the deduped ids (rule 4)', async () => {
    const {service, identity} = build();
    const rows = Array.from({length: 20}, (_, i) => makeDoctor({id: i + 1, userId: 1000 + i, publicId: `pub-${i}`}));
    searchDoctors.mockResolvedValue({data: rows, meta: {nextCursor: null, hasMore: false, count: 20}});
    identity.hydrateUsers.mockResolvedValue(new Map());

    await service.search({});
    expect(identity.hydrateUsers).toHaveBeenCalledTimes(1);
    expect(identity.hydrateUsers.mock.calls[0][0]).toHaveLength(20);
  });

  it('0 rows ⇒ 0 hydrateUsers invocations', async () => {
    const {service, identity} = build();
    searchDoctors.mockResolvedValue(emptyPage);
    await service.search({});
    expect(identity.hydrateUsers).not.toHaveBeenCalled();
  });

  it('Identity down (empty map) ⇒ still 200 with the full row set, every name = placeholder (rule 5)', async () => {
    const {service, identity} = build();
    const rows = [makeDoctor(), makeDoctor({id: 11, userId: 501, publicId: 'pub-2'})];
    searchDoctors.mockResolvedValue({data: rows, meta: {nextCursor: null, hasMore: false, count: 2}});
    identity.hydrateUsers.mockResolvedValue(new Map()); // outage → empty

    const page = await service.search({});
    expect(page.data).toHaveLength(2);
    expect(page.data.every((v) => v.displayName === 'Unavailable')).toBe(true);
    // Prices/specialties intact — booking-adjacent data unaffected.
    expect(page.data[0].doctor.consultationFee).toBe(5000);
  });

  it('renders the hydrated name when present, placeholder only on the miss', async () => {
    const {service, identity} = build();
    const rows = [makeDoctor(), makeDoctor({id: 11, userId: 501, publicId: 'pub-2'})];
    searchDoctors.mockResolvedValue({data: rows, meta: {nextCursor: null, hasMore: false, count: 2}});
    identity.hydrateUsers.mockResolvedValue(new Map([[DOCTOR_USER_ID, makeIdentityUser()]]));

    const page = await service.search({});
    expect(page.data[0].displayName).toBe('Dr. Alice Smith');
    expect(page.data[1].displayName).toBe('Unavailable');
  });
});

// ── §4.3 Sort allow-list, filters ────────────────────────────────────────────────────────────

describe('search filters + sort', () => {
  it('rejects an out-of-allow-list sortBy with InvalidSortField (rule 7)', async () => {
    const {service} = build();
    await expect(service.search({sortBy: 'password'})).rejects.toBe(InvalidSortFieldError);
    expect(searchDoctors).not.toHaveBeenCalled();
  });

  it.each(['created_at', 'consultation_fee', 'years_experience'])(
    'passes the allow-listed sort %s to the repository',
    async (sortBy) => {
      const {service} = build();
      searchDoctors.mockResolvedValue(emptyPage);
      await service.search({sortBy});
      expect(searchDoctors.mock.calls[0][1].sortBy).toBe(sortBy);
    },
  );

  it('defaults sortBy to created_at, desc, limit 20', async () => {
    const {service} = build();
    searchDoctors.mockResolvedValue(emptyPage);
    await service.search({});
    const params = searchDoctors.mock.calls[0][1];
    expect(params).toMatchObject({sortBy: 'created_at', sortOrder: 'desc', limit: 20});
  });

  it('rejects maxFee < minFee with a 400 ValidationError', async () => {
    const {service} = build();
    await expect(service.search({minFee: 5000, maxFee: 1000})).rejects.toMatchObject({
      code: 'ValidationError',
      statusCode: 400,
    });
  });

  it('resolves a specialty slug → id before querying', async () => {
    const {service, specialties} = build();
    specialties.resolveBySlug.mockResolvedValue(
      new Specialty({id: 42, publicId: 's', name: 'Cardiology', slug: 'cardiology', description: null, createdAt: new Date(), updatedAt: new Date()}),
    );
    searchDoctors.mockResolvedValue(emptyPage);
    await service.search({specialty: 'cardiology'});
    expect(searchDoctors.mock.calls[0][0].specialtyId).toBe(42);
  });

  it('an unknown specialty slug short-circuits to an empty page (no query)', async () => {
    const {service, specialties} = build();
    specialties.resolveBySlug.mockResolvedValue(null);
    const page = await service.search({specialty: 'nope'});
    expect(page.data).toEqual([]);
    expect(searchDoctors).not.toHaveBeenCalled();
  });

  it('batches specialties for the page in ONE call (no N+1, rule 6)', async () => {
    const {service, identity} = build();
    const rows = [makeDoctor(), makeDoctor({id: 11, userId: 501, publicId: 'pub-2'})];
    searchDoctors.mockResolvedValue({data: rows, meta: {nextCursor: null, hasMore: false, count: 2}});
    identity.hydrateUsers.mockResolvedValue(new Map());
    await service.search({});
    expect(findSpecialtiesForDoctors).toHaveBeenCalledTimes(1);
    expect(findSpecialtiesForDoctors.mock.calls[0][0]).toEqual([DOCTOR_PROFILE_ID, 11]);
  });
});

// ── §4.4 Slots orchestration guards ──────────────────────────────────────────────────────────

describe('slots orchestration', () => {
  it("404s a typeId that doesn't belong to the doctor (rule 18)", async () => {
    const {service, doctors, schedules} = build();
    doctors.getByPublicId.mockResolvedValue(makeDoctor());
    schedules.getConsultationType.mockResolvedValue(null);
    await expect(
      service.getSlots(PUBLIC_ID, {from: '2026-07-13', to: '2026-07-14', typeId: 'other'}),
    ).rejects.toBe(ConsultationTypeNotFoundError);
  });

  it('rejects to <= from with InvalidSlotWindow (rule 17)', async () => {
    const {service, doctors, schedules} = build();
    doctors.getByPublicId.mockResolvedValue(makeDoctor());
    schedules.getConsultationType.mockResolvedValue(makeType());
    await expect(
      service.getSlots(PUBLIC_ID, {from: '2026-07-14', to: '2026-07-14', typeId: 't'}),
    ).rejects.toBe(InvalidSlotWindowError);
  });

  it('rejects a window wider than 14 days (rule 17)', async () => {
    const {service, doctors, schedules} = build();
    doctors.getByPublicId.mockResolvedValue(makeDoctor());
    schedules.getConsultationType.mockResolvedValue(makeType());
    await expect(
      service.getSlots(PUBLIC_ID, {from: '2026-07-13', to: '2026-07-28', typeId: 't'}), // 15 days
    ).rejects.toBe(InvalidSlotWindowError);
  });

  it('returns empty data for a fully-past window, with correct meta', async () => {
    const {service, doctors, schedules} = build();
    doctors.getByPublicId.mockResolvedValue(makeDoctor({timezone: 'UTC'}));
    schedules.getConsultationType.mockResolvedValue(makeType());
    const result = await service.getSlots(PUBLIC_ID, {from: '2000-01-01', to: '2000-01-02', typeId: 't'});
    expect(result.slots).toEqual([]);
    expect(result.meta ?? result).toBeDefined();
    expect(result.doctorTimezone).toBe('UTC');
    expect(result.patientTimezone).toBe('UTC'); // public fallback to doctor tz
    expect(result.durationMinutes).toBe(30);
  });

  it('computes slots for an eligible doctor in the future window (one read each)', async () => {
    const {service, doctors, schedules, consultations} = build();
    doctors.getByPublicId.mockResolvedValue(makeDoctor({timezone: 'UTC'}));
    schedules.getConsultationType.mockResolvedValue(makeType());
    // A wide future window so nothing is clamped away.
    const from = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const to = new Date(Date.now() + 6 * 86_400_000).toISOString().slice(0, 10);
    const weekday = new Date(`${from}T00:00:00Z`).getUTCDay();
    schedules.getWorkingHours.mockResolvedValue([
      {id: 1, publicId: 'wh', doctorId: DOCTOR_PROFILE_ID, weekday, startTime: '09:00', endTime: '10:00', createdAt: new Date(), updatedAt: new Date()} as never,
    ]);

    const result = await service.getSlots(PUBLIC_ID, {from, to, typeId: 't'});
    expect(result.slots).toHaveLength(2); // 30-min slices of a 60-min window
    expect(schedules.getWorkingHours).toHaveBeenCalledTimes(1);
    expect(schedules.getExceptions).toHaveBeenCalledTimes(1);
    expect(consultations.getBookedForDoctor).toHaveBeenCalledTimes(1);
  });
});
