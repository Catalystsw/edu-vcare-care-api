import {PatientService} from '../../../src/app/patients/service/patient.service';
import {PatientProfile} from '../../../src/app/patients/entity/patient-profile.entity';
import {
  InvalidDateOfBirthError,
  InvalidTimezoneError,
  PatientProfileNotFoundError,
  TimezoneRequiredError,
} from '../../../src/app/patients/errors';
import {
  PROFILE_ACCESS_STATUSES,
  RECORD_ACCESS_STATUSES,
} from '../../../src/app/patients/enums';
import type {
  ConsultationRelationshipPort,
  PatientUpsertInput,
} from '../../../src/app/patients/types';
import * as repo from '../../../src/app/patients/repository/patient-profile.repository';

// Unit: isolate PatientService; mock the repository + inject a stub relationship port
// (CLAUDE.md §12 — mocks live only here). The port is BOUND by the consultations module (US4) in
// production; here it is a jest stub so the doctor-access branch is testable without US4.
jest.mock('../../../src/app/patients/repository/patient-profile.repository');

const findByUserId = repo.findByUserId as jest.MockedFunction<typeof repo.findByUserId>;
const findByPublicId = repo.findByPublicId as jest.MockedFunction<typeof repo.findByPublicId>;
const insertProfile = repo.insertProfile as jest.MockedFunction<typeof repo.insertProfile>;
const updateByUserId = repo.updateByUserId as jest.MockedFunction<typeof repo.updateByUserId>;

function makeProfile(overrides: Partial<PatientProfile> = {}): PatientProfile {
  return new PatientProfile({
    id: 10,
    publicId: '11111111-1111-4111-8111-111111111111',
    userId: 100,
    dateOfBirth: null,
    gender: null,
    bloodType: null,
    allergies: null,
    chronicConditions: null,
    timezone: 'Africa/Cairo',
    createdAt: new Date('2026-07-28T00:00:00Z'),
    updatedAt: new Date('2026-07-28T00:00:00Z'),
    deletedAt: null,
    ...overrides,
  });
}

function makeService(port?: Partial<ConsultationRelationshipPort>): {
  service: PatientService;
  port: jest.Mocked<ConsultationRelationshipPort>;
} {
  const mockPort: jest.Mocked<ConsultationRelationshipPort> = {
    hasRelationship: jest.fn().mockResolvedValue(false),
    ...port,
  } as jest.Mocked<ConsultationRelationshipPort>;
  return {service: new PatientService(mockPort), port: mockPort};
}

beforeEach(() => jest.clearAllMocks());

describe('PatientService.getOwnProfile (spec §4 rule 1)', () => {
  it('404 PatientProfileNotFound before the first lazy upsert (no active profile)', async () => {
    findByUserId.mockResolvedValue(null);
    const {service} = makeService();
    await expect(service.getOwnProfile(100)).rejects.toBe(PatientProfileNotFoundError);
    expect(PatientProfileNotFoundError.statusCode).toBe(404);
  });

  it('returns the caller’s own profile when one exists', async () => {
    const profile = makeProfile();
    findByUserId.mockResolvedValue(profile);
    const {service} = makeService();
    await expect(service.getOwnProfile(100)).resolves.toBe(profile);
    expect(findByUserId).toHaveBeenCalledWith(100);
  });
});

describe('PatientService.upsertOwnProfile — lazy upsert (spec §4 rules 1–3)', () => {
  it('CREATES a profile on first PATCH when none exists (from body timezone)', async () => {
    findByUserId.mockResolvedValue(null);
    insertProfile.mockResolvedValue(makeProfile({timezone: 'Europe/London'}));
    const {service} = makeService();

    const input: PatientUpsertInput = {timezone: 'Europe/London', gender: 'female'};
    await service.upsertOwnProfile(100, input);

    expect(insertProfile).toHaveBeenCalledTimes(1);
    expect(insertProfile).toHaveBeenCalledWith({
      user_id: 100,
      timezone: 'Europe/London',
      gender: 'female',
    });
    expect(updateByUserId).not.toHaveBeenCalled();
  });

  it('UPDATES in place when a profile already exists (no insert)', async () => {
    findByUserId.mockResolvedValue(makeProfile());
    updateByUserId.mockResolvedValue(makeProfile({allergies: 'penicillin'}));
    const {service} = makeService();

    await service.upsertOwnProfile(100, {allergies: 'penicillin'});

    expect(updateByUserId).toHaveBeenCalledWith(100, {allergies: 'penicillin'});
    expect(insertProfile).not.toHaveBeenCalled();
  });

  it('resolves a concurrent lazy-create race (23505) by re-reading + updating — never a 500', async () => {
    // First read: no row. Insert loses the race (unique violation). Second read: the row now
    // exists → apply our update to it (spec §4 rule 3).
    findByUserId.mockResolvedValueOnce(null).mockResolvedValueOnce(makeProfile());
    insertProfile.mockRejectedValue({code: '23505'});
    updateByUserId.mockResolvedValue(makeProfile({gender: 'male'}));
    const {service} = makeService();

    await expect(service.upsertOwnProfile(100, {timezone: 'Africa/Cairo', gender: 'male'})).resolves.toBeDefined();

    expect(insertProfile).toHaveBeenCalledTimes(1);
    expect(findByUserId).toHaveBeenCalledTimes(2);
    expect(updateByUserId).toHaveBeenCalledWith(100, {timezone: 'Africa/Cairo', gender: 'male'});
  });

  it('rethrows a non-unique insert failure (does not swallow)', async () => {
    findByUserId.mockResolvedValue(null);
    const dbErr = {code: '23502'}; // not-null violation, not a race
    insertProfile.mockRejectedValue(dbErr);
    const {service} = makeService();
    await expect(service.upsertOwnProfile(100, {timezone: 'Africa/Cairo'})).rejects.toBe(dbErr);
  });
});

describe('PatientService.upsertOwnProfile — timezone rules (spec §4 rule 2)', () => {
  it('CREATE with neither a body nor a JWT timezone → 400 TimezoneRequired', async () => {
    findByUserId.mockResolvedValue(null);
    const {service} = makeService();
    await expect(service.upsertOwnProfile(100, {gender: 'x'})).rejects.toBe(TimezoneRequiredError);
    expect(insertProfile).not.toHaveBeenCalled();
  });

  it('CREATE seeds the timezone from a valid JWT tz claim when the body omits it', async () => {
    findByUserId.mockResolvedValue(null);
    insertProfile.mockResolvedValue(makeProfile({timezone: 'America/New_York'}));
    const {service} = makeService();

    await service.upsertOwnProfile(100, {jwtTimezone: 'America/New_York', gender: 'x'});

    expect(insertProfile).toHaveBeenCalledWith({
      user_id: 100,
      timezone: 'America/New_York',
      gender: 'x',
    });
  });

  it('CREATE with an invalid JWT tz and no body tz → TimezoneRequired', async () => {
    findByUserId.mockResolvedValue(null);
    const {service} = makeService();
    await expect(
      service.upsertOwnProfile(100, {jwtTimezone: 'Not/AZone'}),
    ).rejects.toBe(TimezoneRequiredError);
  });

  it('a body timezone that is not a valid IANA zone → 400 InvalidTimezone (create branch)', async () => {
    findByUserId.mockResolvedValue(null);
    const {service} = makeService();
    await expect(
      service.upsertOwnProfile(100, {timezone: 'Mars/Phobos'}),
    ).rejects.toBe(InvalidTimezoneError);
  });

  it('a body timezone that is not a valid IANA zone → InvalidTimezone (update branch)', async () => {
    findByUserId.mockResolvedValue(makeProfile());
    const {service} = makeService();
    await expect(
      service.upsertOwnProfile(100, {timezone: 'Mars/Phobos'}),
    ).rejects.toBe(InvalidTimezoneError);
    expect(updateByUserId).not.toHaveBeenCalled();
  });

  it('UPDATE without a timezone is allowed (the existing row already has one)', async () => {
    findByUserId.mockResolvedValue(makeProfile());
    updateByUserId.mockResolvedValue(makeProfile({allergies: 'latex'}));
    const {service} = makeService();
    await expect(service.upsertOwnProfile(100, {allergies: 'latex'})).resolves.toBeDefined();
    expect(updateByUserId).toHaveBeenCalledWith(100, {allergies: 'latex'});
  });
});

describe('PatientService.upsertOwnProfile — dateOfBirth sanity (spec §4 rule 8)', () => {
  it('rejects a future dateOfBirth → 400 InvalidDateOfBirth', async () => {
    findByUserId.mockResolvedValue(makeProfile());
    const {service} = makeService();
    const future = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    await expect(service.upsertOwnProfile(100, {dateOfBirth: future})).rejects.toBe(
      InvalidDateOfBirthError,
    );
  });

  it('rejects an unparseable dateOfBirth', async () => {
    findByUserId.mockResolvedValue(makeProfile());
    const {service} = makeService();
    await expect(service.upsertOwnProfile(100, {dateOfBirth: 'not-a-date'})).rejects.toBe(
      InvalidDateOfBirthError,
    );
  });

  it('accepts a valid past dateOfBirth', async () => {
    findByUserId.mockResolvedValue(makeProfile());
    updateByUserId.mockResolvedValue(makeProfile({dateOfBirth: '1990-05-01'}));
    const {service} = makeService();
    await expect(service.upsertOwnProfile(100, {dateOfBirth: '1990-05-01'})).resolves.toBeDefined();
    expect(updateByUserId).toHaveBeenCalledWith(100, {date_of_birth: '1990-05-01'});
  });
});

describe('PatientService — patients never write clinical/privileged fields (spec §4 rules 6, 7)', () => {
  it('the write payload carries ONLY whitelisted profile columns — no user_id from input, no id/public_id/timestamps', async () => {
    findByUserId.mockResolvedValue(makeProfile());
    updateByUserId.mockResolvedValue(makeProfile());
    const {service} = makeService();

    // A malicious body attempting to inject privileged/immutable fields (typed loosely to mimic
    // what an attacker could send past a lax boundary).
    const hostile = {
      allergies: 'dust',
      userId: 999,
      publicId: 'deadbeef',
      id: 7,
      createdAt: '1970-01-01',
      diagnosis: 'clinical-should-never-be-here',
    } as unknown as PatientUpsertInput;

    await service.upsertOwnProfile(100, hostile);

    const patch = updateByUserId.mock.calls[0][1];
    expect(patch).toEqual({allergies: 'dust'});
    expect(Object.keys(patch)).not.toEqual(expect.arrayContaining(['user_id', 'public_id', 'id', 'created_at', 'diagnosis']));
  });
});

describe('PatientService.getProfileForReader — self-or-consulted-doctor (spec §3.3, §4 rules 4, 5, 9)', () => {
  const publicId = '22222222-2222-4222-8222-222222222222';

  it('authorizes the owner (self) without consulting the relationship port', async () => {
    const target = makeProfile({userId: 100, publicId});
    findByPublicId.mockResolvedValue(target);
    const {service, port} = makeService();

    await expect(service.getProfileForReader(publicId, {userId: 100, role: 'patient'})).resolves.toBe(target);
    expect(port.hasRelationship).not.toHaveBeenCalled();
  });

  it('authorizes a doctor with a real care relationship (probes the port with the caller’s user_id + target id + PROFILE_ACCESS_STATUSES)', async () => {
    const target = makeProfile({id: 55, userId: 200, publicId});
    findByPublicId.mockResolvedValue(target);
    const {service, port} = makeService({hasRelationship: jest.fn().mockResolvedValue(true)});

    await expect(service.getProfileForReader(publicId, {userId: 100, role: 'doctor'})).resolves.toBe(target);
    expect(port.hasRelationship).toHaveBeenCalledWith(100, 55, [...PROFILE_ACCESS_STATUSES]);
  });

  it('a doctor WITHOUT a relationship → 404 (not 403) — existence is not leaked', async () => {
    findByPublicId.mockResolvedValue(makeProfile({userId: 200, publicId}));
    const {service, port} = makeService({hasRelationship: jest.fn().mockResolvedValue(false)});
    await expect(service.getProfileForReader(publicId, {userId: 100, role: 'doctor'})).rejects.toBe(
      PatientProfileNotFoundError,
    );
    expect(port.hasRelationship).toHaveBeenCalled();
    expect(PatientProfileNotFoundError.statusCode).toBe(404);
  });

  it('a non-doctor cross-owner → 404, and the relationship port is never consulted', async () => {
    findByPublicId.mockResolvedValue(makeProfile({userId: 200, publicId}));
    const {service, port} = makeService();
    await expect(service.getProfileForReader(publicId, {userId: 100, role: 'patient'})).rejects.toBe(
      PatientProfileNotFoundError,
    );
    expect(port.hasRelationship).not.toHaveBeenCalled();
  });

  it('unknown target public_id → 404', async () => {
    findByPublicId.mockResolvedValue(null);
    const {service} = makeService();
    await expect(service.getProfileForReader(publicId, {userId: 100, role: 'doctor'})).rejects.toBe(
      PatientProfileNotFoundError,
    );
  });
});

describe('PatientService.assertRecordAccess — stricter than profile access (spec §3.4)', () => {
  const publicId = '33333333-3333-4333-8333-333333333333';

  it('self is authorized and returns the resolved target profile', async () => {
    const target = makeProfile({userId: 100, publicId});
    findByPublicId.mockResolvedValue(target);
    const {service} = makeService();
    await expect(service.assertRecordAccess(publicId, {userId: 100, role: 'patient'})).resolves.toBe(target);
  });

  it('the assigned doctor is authorized only via a COMPLETED consultation (RECORD_ACCESS_STATUSES)', async () => {
    const target = makeProfile({id: 77, userId: 200, publicId});
    findByPublicId.mockResolvedValue(target);
    const {service, port} = makeService({hasRelationship: jest.fn().mockResolvedValue(true)});

    await expect(service.assertRecordAccess(publicId, {userId: 100, role: 'doctor'})).resolves.toBe(target);
    expect(port.hasRelationship).toHaveBeenCalledWith(100, 77, [...RECORD_ACCESS_STATUSES]);
    expect([...RECORD_ACCESS_STATUSES]).toEqual(['completed']);
  });

  it('a doctor with no completed consultation → 404', async () => {
    findByPublicId.mockResolvedValue(makeProfile({userId: 200, publicId}));
    const {service} = makeService({hasRelationship: jest.fn().mockResolvedValue(false)});
    await expect(service.assertRecordAccess(publicId, {userId: 100, role: 'doctor'})).rejects.toBe(
      PatientProfileNotFoundError,
    );
  });
});
