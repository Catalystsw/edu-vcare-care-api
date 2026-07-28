import {InternalService} from '../../../src/app/internal/service/internal.service';
import {DoctorProfile} from '../../../src/app/doctors/entity/doctor-profile.entity';
import {Specialty} from '../../../src/app/specialties/entity/specialty.entity';
import {VerificationStatus} from '../../../src/app/doctors/enums';
import {DoctorProfileNotFoundError} from '../../../src/app/doctors/errors';
import type {DoctorsService} from '../../../src/app/doctors/service/doctors.service';
import type {SpecialtiesService} from '../../../src/app/specialties/service/specialty.service';

// Unit: isolate InternalService, mock the collaborating doctors/specialties SERVICES (CLAUDE.md
// §12 — mocks only here; §3 — cross-module reads go through services, never repositories).
function makeProfile(overrides: Partial<DoctorProfile> = {}): DoctorProfile {
  return new DoctorProfile({
    id: 10,
    publicId: 'doc-public-10',
    userId: 55,
    headline: 'Cardiologist',
    bio: 'private clinical-ish note that must NEVER surface',
    yearsExperience: 8,
    languages: ['en'],
    consultationFee: 5000,
    currency: 'USD',
    defaultSlotMinutes: 30,
    timezone: 'Europe/London',
    verificationStatus: VerificationStatus.Verified,
    isAcceptingPatients: true,
    createdAt: new Date('2026-07-28T10:00:00Z'),
    updatedAt: new Date('2026-07-28T10:00:00Z'),
    deletedAt: null,
    ...overrides,
  });
}

function makeSpecialty(name: string, id: number): Specialty {
  return new Specialty({
    id,
    publicId: `spec-${id}`,
    name,
    slug: name.toLowerCase(),
    description: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

function build(): {
  service: InternalService;
  doctors: jest.Mocked<Pick<DoctorsService, 'getProfileByUserId'>>;
  specialties: jest.Mocked<Pick<SpecialtiesService, 'listByDoctorId'>>;
} {
  const doctors = {getProfileByUserId: jest.fn()} as jest.Mocked<Pick<DoctorsService, 'getProfileByUserId'>>;
  const specialties = {listByDoctorId: jest.fn()} as jest.Mocked<Pick<SpecialtiesService, 'listByDoctorId'>>;
  const service = new InternalService(
    doctors as unknown as DoctorsService,
    specialties as unknown as SpecialtiesService,
  );
  return {service, doctors, specialties};
}

describe('InternalService.getDoctorSummary (unit)', () => {
  // Rule 3 — composes the non-clinical summary for a known user_id.
  it('returns the profile + resolved specialty names for a known user_id', async () => {
    const {service, doctors, specialties} = build();
    const profile = makeProfile();
    doctors.getProfileByUserId.mockResolvedValue(profile);
    specialties.listByDoctorId.mockResolvedValue([makeSpecialty('Cardiology', 1), makeSpecialty('Internal Medicine', 2)]);

    const view = await service.getDoctorSummary(55);

    expect(view.profile).toBe(profile);
    expect(view.specialtyNames).toEqual(['Cardiology', 'Internal Medicine']);
  });

  // Rule 5 — unknown / soft-deleted / patient-only user_id → 404.
  it('throws DoctorProfileNotFound when no non-deleted profile exists', async () => {
    const {service, doctors, specialties} = build();
    doctors.getProfileByUserId.mockResolvedValue(null);

    await expect(service.getDoctorSummary(999)).rejects.toBe(DoctorProfileNotFoundError);
    // No specialty fetch once the profile is absent.
    expect(specialties.listByDoctorId).not.toHaveBeenCalled();
  });

  // Rules 6 & 7 — keyed by the numeric user_id; one point read + one batched specialty query (no N+1).
  it('looks up by numeric user_id and batches specialties by the numeric profile id (no N+1)', async () => {
    const {service, doctors, specialties} = build();
    doctors.getProfileByUserId.mockResolvedValue(makeProfile({id: 10, userId: 55}));
    specialties.listByDoctorId.mockResolvedValue([]);

    await service.getDoctorSummary(55);

    expect(doctors.getProfileByUserId).toHaveBeenCalledTimes(1);
    expect(doctors.getProfileByUserId).toHaveBeenCalledWith(55);
    expect(specialties.listByDoctorId).toHaveBeenCalledTimes(1);
    expect(specialties.listByDoctorId).toHaveBeenCalledWith(10); // profile.id, not user_id
  });
});
