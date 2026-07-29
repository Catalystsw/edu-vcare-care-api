import {inject, injectable} from 'tsyringe';
import type {DoctorsService} from '../../doctors/service/doctors.service';
import {DOCTORS_SERVICE} from '../../doctors/tokens';
import type {ConsultationRelationshipPort} from '../../patients/types';
import * as repo from '../repository/consultation.repository';

// The consultations-owned implementation of patients' ConsultationRelationshipPort (US4). It
// replaces the reconciler's deny-all placeholder: `hasRelationship` is TRUE iff the doctor has ≥ 1
// consultation with the patient in one of `statuses`.
//
// Contract (patients/types.ts): `doctorId` is the acting doctor's Identity user_id (from the
// verified JWT); `patientId` is the target patient_profiles.id. This adapter resolves the doctor's
// doctor_profiles.id from the user_id internally (so patients needs no dependency on the doctors
// module), then runs the index-backed EXISTS probe.
@injectable()
export class ConsultationRelationshipAdapter implements ConsultationRelationshipPort {
  constructor(@inject(DOCTORS_SERVICE) private readonly doctors: DoctorsService) {}

  async hasRelationship(doctorId: number, patientId: number, statuses: string[]): Promise<boolean> {
    const doctorProfile = await this.doctors.getProfileByUserId(doctorId);
    if (!doctorProfile) return false; // a caller with no doctor profile has no relationship
    return repo.existsRelationship(doctorProfile.id, patientId, statuses);
  }
}
