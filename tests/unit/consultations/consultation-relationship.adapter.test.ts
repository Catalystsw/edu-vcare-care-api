import {ConsultationRelationshipAdapter} from '../../../src/app/consultations/adapter/consultation-relationship.adapter';
import {DoctorProfile} from '../../../src/app/doctors/entity/doctor-profile.entity';
import type {DoctorsService} from '../../../src/app/doctors/service/doctors.service';
import * as repo from '../../../src/app/consultations/repository/consultation.repository';

// Unit: the adapter that implements patients' ConsultationRelationshipPort (US4). Mocks the doctors
// seam + the repo probe. It resolves the doctor's profile id from the JWT user_id, then runs the
// EXISTS query — and denies when the caller has no doctor profile.
jest.mock('../../../src/app/consultations/repository/consultation.repository');

const existsRelationship = repo.existsRelationship as jest.MockedFunction<typeof repo.existsRelationship>;

const DOCTOR_USER_ID = 500;
const DOCTOR_PROFILE_ID = 10;
const PATIENT_PROFILE_ID = 20;

function makeDoctors(profile: DoctorProfile | null): jest.Mocked<DoctorsService> {
  return {getProfileByUserId: jest.fn().mockResolvedValue(profile)} as unknown as jest.Mocked<DoctorsService>;
}

beforeEach(() => jest.clearAllMocks());

it('resolves the doctor profile id from the user_id and probes the relationship', async () => {
  const doctors = makeDoctors(new DoctorProfile({id: DOCTOR_PROFILE_ID, userId: DOCTOR_USER_ID}));
  existsRelationship.mockResolvedValue(true);
  const adapter = new ConsultationRelationshipAdapter(doctors);

  const result = await adapter.hasRelationship(DOCTOR_USER_ID, PATIENT_PROFILE_ID, ['completed']);

  expect(result).toBe(true);
  expect(existsRelationship).toHaveBeenCalledWith(DOCTOR_PROFILE_ID, PATIENT_PROFILE_ID, ['completed']);
});

it('denies (false) when the caller owns no doctor profile — never probes', async () => {
  const doctors = makeDoctors(null);
  const adapter = new ConsultationRelationshipAdapter(doctors);

  const result = await adapter.hasRelationship(DOCTOR_USER_ID, PATIENT_PROFILE_ID, ['completed', 'in_progress']);

  expect(result).toBe(false);
  expect(existsRelationship).not.toHaveBeenCalled();
});
