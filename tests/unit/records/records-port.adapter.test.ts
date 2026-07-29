import {RecordsPortAdapter} from '../../../src/app/records/adapter/records-port.adapter';
import {MedicalRecord} from '../../../src/app/records/entity/medical-record.entity';
import {MedicalRecordDto} from '../../../src/app/records/dto/medical-record-response.dto';
import type {RecordsService} from '../../../src/app/records/service/records.service';

// Unit: the adapter implementing patients' RecordsPort (US5). Mocks the records service; verifies it
// lists scoped to the ALREADY-ACCESS-CHECKED patientId, maps rows to the clinical DTO (no attachments
// on a list — avoids N+1), and preserves the cursor meta.
function makeService(page: {data: MedicalRecord[]; meta: {nextCursor: string | null; hasMore: boolean; count: number}}): jest.Mocked<RecordsService> {
  return {listForPatient: jest.fn().mockResolvedValue(page)} as unknown as jest.Mocked<RecordsService>;
}

function record(id: number): MedicalRecord {
  return new MedicalRecord({
    id,
    publicId: `rec-${id}`,
    consultationId: 1,
    patientId: 20,
    doctorId: 10,
    chiefComplaint: null,
    examinationNotes: null,
    diagnosisText: null,
    diagnosisCode: null,
    treatmentPlan: null,
    followUpInDays: null,
    isAmended: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    consultationPublicId: 'cons-pub',
    patientPublicId: 'pat-pub',
    doctorPublicId: 'doc-pub',
  });
}

it('lists scoped to patientId and maps to MedicalRecordDto with cursor meta', async () => {
  const meta = {nextCursor: 'next', hasMore: true, count: 1};
  const service = makeService({data: [record(1)], meta});
  const adapter = new RecordsPortAdapter(service);

  const page = await adapter.listForPatient({patientId: 20, actorUserId: 999, cursor: 'c1', limit: 20});

  // The verified actor is threaded through to the service so the read is audited there.
  expect(service.listForPatient).toHaveBeenCalledWith(20, 999, {limit: 20, cursor: 'c1'});
  expect(page.meta).toBe(meta);
  expect(page.data[0]).toBeInstanceOf(MedicalRecordDto);
  expect(page.data[0].id).toBe('rec-1');
  expect(page.data[0].attachments).toEqual([]); // list omits attachments (no N+1)
});
