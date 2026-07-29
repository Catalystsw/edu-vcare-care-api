import {inject, injectable} from 'tsyringe';
import type {RecordsListForPatientParams, RecordsPage, RecordsPort} from '../../patients/types';
import {MedicalRecordDto} from '../dto/medical-record-response.dto';
import type {RecordsService} from '../service/records.service';
import {RECORDS_SERVICE} from '../tokens';

// The records-owned implementation of patients' RecordsPort (US5). `registerRecords` binds this and
// REBINDS patients' RECORDS_PORT to it — replacing the reconciler's "unbound → 501" state so
// GET /patients/{id}/records begins listing.
//
// Contract (patients/types.ts): `patientId` is the ALREADY-ACCESS-CHECKED target patient_profiles.id
// resolved by PatientService.assertRecordAccess (self OR assigned doctor; cross-owner → 404) — never
// client-supplied. This adapter only lists + maps to the clinical DTO (attachments omitted on a list
// to avoid N+1; fetch GET /records/{id} for signed attachments).
//
// AUDIT: `actorUserId` (the verified JWT subject) now travels through the RecordsPort, so
// RecordsService.listForPatient writes the mandatory clinical-access audit for this read BEFORE
// returning; a failed audit fails the request (CLAUDE.md §13, spec §4 rule 9).
@injectable()
export class RecordsPortAdapter implements RecordsPort {
  constructor(@inject(RECORDS_SERVICE) private readonly records: RecordsService) {}

  async listForPatient(params: RecordsListForPatientParams): Promise<RecordsPage<MedicalRecordDto>> {
    const page = await this.records.listForPatient(params.patientId, params.actorUserId, {
      limit: params.limit,
      cursor: params.cursor,
    });
    return {data: page.data.map((record) => MedicalRecordDto.from(record)), meta: page.meta};
  }
}
