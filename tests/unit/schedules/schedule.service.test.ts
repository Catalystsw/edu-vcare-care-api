import {ScheduleService} from '../../../src/app/schedules/service/schedule.service';
import {ConsultationType} from '../../../src/app/schedules/entity/consultation-type.entity';
import {ScheduleException} from '../../../src/app/schedules/entity/schedule-exception.entity';
import {WorkingHour} from '../../../src/app/schedules/entity/working-hour.entity';
import {ExceptionType} from '../../../src/app/schedules/enums';
import {
  ConsultationTypeNotFoundError,
  DoctorProfileNotFoundError,
  InvalidScheduleExceptionError,
  InvalidWorkingHoursError,
  ScheduleExceptionNotFoundError,
} from '../../../src/app/schedules/errors';
import type {DoctorsService} from '../../../src/app/doctors/service/doctors.service';
import {DoctorProfile} from '../../../src/app/doctors/entity/doctor-profile.entity';
import * as workingHourRepo from '../../../src/app/schedules/repository/working-hour.repository';
import * as scheduleExceptionRepo from '../../../src/app/schedules/repository/schedule-exception.repository';
import * as consultationTypeRepo from '../../../src/app/schedules/repository/consultation-type.repository';
import {db} from '../../../src/lib/knex/knex';
import type {Logger} from '../../../src/lib/logger/logger';

// Unit: isolate ScheduleService; mock its repositories, the DoctorsService ownership seam, and the
// knex transaction (CLAUDE.md §12 — mocks live only here). Covers the spec §4 business rules.
jest.mock('../../../src/app/schedules/repository/working-hour.repository');
jest.mock('../../../src/app/schedules/repository/schedule-exception.repository');
jest.mock('../../../src/app/schedules/repository/consultation-type.repository');
jest.mock('../../../src/lib/knex/knex', () => ({db: {transaction: jest.fn()}}));

const findWorkingHours = workingHourRepo.findByDoctorId as jest.MockedFunction<typeof workingHourRepo.findByDoctorId>;
const deleteWorkingHours = workingHourRepo.deleteByDoctorId as jest.MockedFunction<typeof workingHourRepo.deleteByDoctorId>;
const insertWorkingHours = workingHourRepo.insertMany as jest.MockedFunction<typeof workingHourRepo.insertMany>;

const insertException = scheduleExceptionRepo.insertScheduleException as jest.MockedFunction<typeof scheduleExceptionRepo.insertScheduleException>;
const listExceptions = scheduleExceptionRepo.listScheduleExceptions as jest.MockedFunction<typeof scheduleExceptionRepo.listScheduleExceptions>;
const deleteExceptionByPublicId = scheduleExceptionRepo.deleteByPublicId as jest.MockedFunction<typeof scheduleExceptionRepo.deleteByPublicId>;

const findTypes = consultationTypeRepo.findByDoctorId as jest.MockedFunction<typeof consultationTypeRepo.findByDoctorId>;
const findTypeByPublicId = consultationTypeRepo.findByDoctorAndPublicId as jest.MockedFunction<typeof consultationTypeRepo.findByDoctorAndPublicId>;
const findTypeById = consultationTypeRepo.findByDoctorAndId as jest.MockedFunction<typeof consultationTypeRepo.findByDoctorAndId>;
const insertType = consultationTypeRepo.insertConsultationType as jest.MockedFunction<typeof consultationTypeRepo.insertConsultationType>;
const updateType = consultationTypeRepo.updateConsultationType as jest.MockedFunction<typeof consultationTypeRepo.updateConsultationType>;

const dbTransaction = (db as unknown as {transaction: jest.Mock}).transaction;

function makeTrx() {
  return {commit: jest.fn().mockResolvedValue(undefined), rollback: jest.fn().mockResolvedValue(undefined)};
}

function makeLogger(): Logger {
  return {error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn()} as unknown as Logger;
}

// A minimal doctor profile — only `id` matters to the schedule service.
function profile(id = 10, userId = 55): DoctorProfile {
  return new DoctorProfile({id, publicId: `doc-${id}`, userId});
}

function makeDoctors(profileResult: DoctorProfile | null = profile()): jest.Mocked<DoctorsService> {
  return {
    getProfileByUserId: jest.fn().mockResolvedValue(profileResult),
  } as unknown as jest.Mocked<DoctorsService>;
}

function workingHour(overrides: Partial<WorkingHour> = {}): WorkingHour {
  return new WorkingHour({
    id: 1,
    publicId: 'wh-1',
    doctorId: 10,
    weekday: 1,
    startTime: '09:00',
    endTime: '17:00',
    createdAt: new Date('2026-07-28T10:00:00Z'),
    updatedAt: new Date('2026-07-28T10:00:00Z'),
    ...overrides,
  });
}

function consultationType(overrides: Partial<ConsultationType> = {}): ConsultationType {
  return new ConsultationType({
    id: 3,
    publicId: 'ct-3',
    doctorId: 10,
    name: 'Follow-up',
    durationMinutes: 30,
    price: 5000,
    createdAt: new Date('2026-07-28T10:00:00Z'),
    updatedAt: new Date('2026-07-28T10:00:00Z'),
    deletedAt: null,
    ...overrides,
  });
}

let doctors: jest.Mocked<DoctorsService>;
let logger: Logger;
let service: ScheduleService;

beforeEach(() => {
  jest.resetAllMocks();
  doctors = makeDoctors();
  logger = makeLogger();
  service = new ScheduleService(doctors, logger);
});

// ---- Ownership (rule 1) ----
describe('ScheduleService ownership (rule 1)', () => {
  it.each([
    ['getMyWorkingHours', () => service.getMyWorkingHours(55)],
    ['replaceMyWorkingHours', () => service.replaceMyWorkingHours(55, {workingHours: []})],
    ['listMyExceptions', () => service.listMyExceptions(55, {})],
    ['createMyException', () => service.createMyException(55, {date: '2026-08-01', type: ExceptionType.DayOff})],
    ['deleteMyException', () => service.deleteMyException(55, 'x')],
    ['listMyConsultationTypes', () => service.listMyConsultationTypes(55)],
    ['createMyConsultationType', () => service.createMyConsultationType(55, {name: 'x', durationMinutes: 30, price: 0})],
    ['updateMyConsultationType', () => service.updateMyConsultationType(55, 'ct-3', {name: 'y'})],
  ])('%s → 404 DoctorProfileNotFound when the caller owns no profile', async (_name, call) => {
    doctors.getProfileByUserId.mockResolvedValue(null);
    await expect(call()).rejects.toBe(DoctorProfileNotFoundError);
  });

  it('resolves ownership server-side from the JWT user_id (never client input)', async () => {
    findWorkingHours.mockResolvedValue([]);
    await service.getMyWorkingHours(55);
    expect(doctors.getProfileByUserId).toHaveBeenCalledWith(55);
    expect(findWorkingHours).toHaveBeenCalledWith(10, db); // scoped to the resolved doctor_id
  });
});

// ---- Working hours: weekday range + time order (rule 2) & no overlap (rule 3) & transactional (rule 5) ----
describe('ScheduleService.replaceMyWorkingHours', () => {
  it('rule 5: full replace runs in one trx — delete then insert, commit together', async () => {
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    findWorkingHours.mockResolvedValue([workingHour()]);

    await service.replaceMyWorkingHours(55, {
      workingHours: [{weekday: 1, startTime: '09:00', endTime: '17:00'}],
    });

    expect(deleteWorkingHours).toHaveBeenCalledWith(10, trx);
    expect(insertWorkingHours).toHaveBeenCalledWith(
      10,
      [{weekday: 1, startTime: '09:00', endTime: '17:00'}],
      trx,
    );
    // delete precedes insert within the transaction.
    expect(deleteWorkingHours.mock.invocationCallOrder[0]).toBeLessThan(
      insertWorkingHours.mock.invocationCallOrder[0],
    );
    expect(trx.commit).toHaveBeenCalledTimes(1);
    expect(trx.rollback).not.toHaveBeenCalled();
  });

  it('rule 5: an empty array clears the week (delete, no insert rows) and commits', async () => {
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    findWorkingHours.mockResolvedValue([]);

    await service.replaceMyWorkingHours(55, {workingHours: []});

    expect(deleteWorkingHours).toHaveBeenCalledWith(10, trx);
    expect(insertWorkingHours).toHaveBeenCalledWith(10, [], trx);
    expect(trx.commit).toHaveBeenCalledTimes(1);
  });

  it('rule 5: a repo failure rolls back and never commits', async () => {
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    const boom = new Error('db down');
    deleteWorkingHours.mockRejectedValue(boom);

    await expect(
      service.replaceMyWorkingHours(55, {workingHours: [{weekday: 0, startTime: '08:00', endTime: '09:00'}]}),
    ).rejects.toBe(boom);
    expect(trx.rollback).toHaveBeenCalledTimes(1);
    expect(trx.commit).not.toHaveBeenCalled();
  });

  it('rule 2: rejects endTime <= startTime with 400 InvalidWorkingHours — before any trx', async () => {
    await expect(
      service.replaceMyWorkingHours(55, {workingHours: [{weekday: 1, startTime: '17:00', endTime: '09:00'}]}),
    ).rejects.toBe(InvalidWorkingHoursError);
    expect(dbTransaction).not.toHaveBeenCalled();
  });

  it('rule 2: rejects an equal start/end (zero-length block)', async () => {
    await expect(
      service.replaceMyWorkingHours(55, {workingHours: [{weekday: 1, startTime: '09:00', endTime: '09:00'}]}),
    ).rejects.toBe(InvalidWorkingHoursError);
  });

  it('rule 2: rejects a weekday out of [0,6] (DB backstop re-checked in the service)', async () => {
    await expect(
      service.replaceMyWorkingHours(55, {workingHours: [{weekday: 7, startTime: '09:00', endTime: '10:00'}]}),
    ).rejects.toBe(InvalidWorkingHoursError);
  });

  it('rule 3: rejects overlapping blocks on the same weekday', async () => {
    await expect(
      service.replaceMyWorkingHours(55, {
        workingHours: [
          {weekday: 1, startTime: '09:00', endTime: '12:00'},
          {weekday: 1, startTime: '11:00', endTime: '15:00'},
        ],
      }),
    ).rejects.toBe(InvalidWorkingHoursError);
    expect(dbTransaction).not.toHaveBeenCalled();
  });

  it('rule 3: allows touching blocks on the same weekday (end == next start)', async () => {
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    findWorkingHours.mockResolvedValue([]);

    await expect(
      service.replaceMyWorkingHours(55, {
        workingHours: [
          {weekday: 1, startTime: '09:00', endTime: '12:00'},
          {weekday: 1, startTime: '12:00', endTime: '17:00'},
        ],
      }),
    ).resolves.toBeDefined();
    expect(trx.commit).toHaveBeenCalledTimes(1);
  });

  it('rule 3: allows overlapping windows on DIFFERENT weekdays', async () => {
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    findWorkingHours.mockResolvedValue([]);

    await expect(
      service.replaceMyWorkingHours(55, {
        workingHours: [
          {weekday: 1, startTime: '09:00', endTime: '17:00'},
          {weekday: 2, startTime: '09:00', endTime: '17:00'},
        ],
      }),
    ).resolves.toBeDefined();
    expect(trx.commit).toHaveBeenCalledTimes(1);
  });

  it('maps a DB CHECK violation (pg 23514) to 400 InvalidWorkingHours, not a 500', async () => {
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    insertWorkingHours.mockRejectedValue({code: '23514'});

    await expect(
      service.replaceMyWorkingHours(55, {workingHours: [{weekday: 1, startTime: '09:00', endTime: '10:00'}]}),
    ).rejects.toBe(InvalidWorkingHoursError);
    expect(trx.rollback).toHaveBeenCalledTimes(1);
  });
});

// ---- Exception shape (rule 4) ----
describe('ScheduleService.createMyException', () => {
  it('rule 4: custom_hours requires both ordered times — persists them', async () => {
    insertException.mockResolvedValue(
      new ScheduleException({id: 1, publicId: 'ex-1', doctorId: 10, date: '2026-08-01', type: 'custom_hours', startTime: '10:00', endTime: '14:00', reason: null, createdAt: new Date()}),
    );

    await service.createMyException(55, {
      date: '2026-08-01',
      type: ExceptionType.CustomHours,
      startTime: '10:00',
      endTime: '14:00',
    });

    expect(insertException).toHaveBeenCalledWith({
      doctorId: 10,
      date: '2026-08-01',
      type: 'custom_hours',
      startTime: '10:00',
      endTime: '14:00',
      reason: null,
    });
  });

  it('rule 4: custom_hours missing times → 400 InvalidScheduleException (no insert)', async () => {
    await expect(
      service.createMyException(55, {date: '2026-08-01', type: ExceptionType.CustomHours}),
    ).rejects.toBe(InvalidScheduleExceptionError);
    expect(insertException).not.toHaveBeenCalled();
  });

  it('rule 4: custom_hours with endTime <= startTime → 400 InvalidScheduleException', async () => {
    await expect(
      service.createMyException(55, {date: '2026-08-01', type: ExceptionType.CustomHours, startTime: '14:00', endTime: '10:00'}),
    ).rejects.toBe(InvalidScheduleExceptionError);
    expect(insertException).not.toHaveBeenCalled();
  });

  it('rule 4: day_off with any time → 400 InvalidScheduleException', async () => {
    await expect(
      service.createMyException(55, {date: '2026-08-01', type: ExceptionType.DayOff, startTime: '10:00'}),
    ).rejects.toBe(InvalidScheduleExceptionError);
    expect(insertException).not.toHaveBeenCalled();
  });

  it('rule 4: day_off with no times persists null/null', async () => {
    insertException.mockResolvedValue(
      new ScheduleException({id: 1, publicId: 'ex-1', doctorId: 10, date: '2026-08-01', type: 'day_off', startTime: null, endTime: null, reason: 'Holiday', createdAt: new Date()}),
    );

    await service.createMyException(55, {date: '2026-08-01', type: ExceptionType.DayOff, reason: 'Holiday'});

    expect(insertException).toHaveBeenCalledWith({
      doctorId: 10,
      date: '2026-08-01',
      type: 'day_off',
      startTime: null,
      endTime: null,
      reason: 'Holiday',
    });
  });

  it('maps a DB shape CHECK violation (pg 23514) to 400, not a 500', async () => {
    insertException.mockRejectedValue({code: '23514'});
    await expect(
      service.createMyException(55, {date: '2026-08-01', type: ExceptionType.CustomHours, startTime: '10:00', endTime: '14:00'}),
    ).rejects.toBe(InvalidScheduleExceptionError);
  });
});

// ---- Exceptions list + delete (rules 1 & 7) ----
describe('ScheduleService.listMyExceptions / deleteMyException', () => {
  it('forwards the [from, to) window and pagination, scoped to the doctor', async () => {
    listExceptions.mockResolvedValue({data: [], meta: {nextCursor: null, hasMore: false, count: 0}});
    await service.listMyExceptions(55, {from: '2026-08-01', to: '2026-09-01', limit: 10, cursor: 'c'});
    expect(listExceptions).toHaveBeenCalledWith(
      10,
      {from: '2026-08-01', to: '2026-09-01'},
      {limit: 10, cursor: 'c'},
      db,
    );
  });

  it('defaults the limit to 20 when unspecified', async () => {
    listExceptions.mockResolvedValue({data: [], meta: {nextCursor: null, hasMore: false, count: 0}});
    await service.listMyExceptions(55, {});
    expect(listExceptions).toHaveBeenCalledWith(10, {from: undefined, to: undefined}, {limit: 20, cursor: undefined}, db);
  });

  it('rule 7: deletes an owned row scoped to the doctor', async () => {
    deleteExceptionByPublicId.mockResolvedValue(1);
    await service.deleteMyException(55, 'ex-1');
    expect(deleteExceptionByPublicId).toHaveBeenCalledWith(10, 'ex-1');
  });

  it('rule 7: a missing/non-owned row → 404 ScheduleExceptionNotFound (never 403)', async () => {
    deleteExceptionByPublicId.mockResolvedValue(0);
    await expect(service.deleteMyException(55, 'other-doctors-row')).rejects.toBe(ScheduleExceptionNotFoundError);
  });
});

// ---- Consultation types (rules 6 & 8) ----
describe('ScheduleService consultation types', () => {
  it('lists a doctor\'s active types', async () => {
    findTypes.mockResolvedValue([consultationType()]);
    await expect(service.listMyConsultationTypes(55)).resolves.toHaveLength(1);
    expect(findTypes).toHaveBeenCalledWith(10, db);
  });

  it('rule 6: creates a type scoped to the resolved doctor_id', async () => {
    insertType.mockResolvedValue(consultationType());
    await service.createMyConsultationType(55, {name: 'Follow-up', durationMinutes: 30, price: 5000});
    expect(insertType).toHaveBeenCalledWith({doctorId: 10, name: 'Follow-up', durationMinutes: 30, price: 5000});
  });

  it('rule 8: partial update mutates only supplied fields of an owned row', async () => {
    findTypeByPublicId.mockResolvedValue(consultationType());
    updateType.mockResolvedValue(consultationType({price: 7000}));

    await service.updateMyConsultationType(55, 'ct-3', {price: 7000});

    expect(findTypeByPublicId).toHaveBeenCalledWith(10, 'ct-3');
    const [id, patch] = updateType.mock.calls[0];
    expect(id).toBe(3);
    expect(patch).toEqual({price: 7000});
  });

  it('rule 8: a missing/non-owned row → 404 ConsultationTypeNotFound (never 403)', async () => {
    findTypeByPublicId.mockResolvedValue(null);
    await expect(service.updateMyConsultationType(55, 'nope', {price: 1})).rejects.toBe(ConsultationTypeNotFoundError);
    expect(updateType).not.toHaveBeenCalled();
  });

  it('rule 8: an empty patch → 400 ValidationError', async () => {
    findTypeByPublicId.mockResolvedValue(consultationType());
    await expect(service.updateMyConsultationType(55, 'ct-3', {})).rejects.toMatchObject({
      code: 'ValidationError',
      statusCode: 400,
    });
    expect(updateType).not.toHaveBeenCalled();
  });
});

// ---- Consumer surface used by the slot half of US3 ----
describe('ScheduleService consumer surface (doctorId-scoped)', () => {
  it('getWorkingHours delegates to the repo', async () => {
    findWorkingHours.mockResolvedValue([workingHour()]);
    await expect(service.getWorkingHours(10)).resolves.toHaveLength(1);
    expect(findWorkingHours).toHaveBeenCalledWith(10, db);
  });

  it('getConsultationType resolves a public_id (string)', async () => {
    findTypeByPublicId.mockResolvedValue(consultationType());
    await service.getConsultationType(10, 'ct-3');
    expect(findTypeByPublicId).toHaveBeenCalledWith(10, 'ct-3', db);
    expect(findTypeById).not.toHaveBeenCalled();
  });

  it('getConsultationType resolves a numeric id', async () => {
    findTypeById.mockResolvedValue(consultationType());
    await service.getConsultationType(10, 3);
    expect(findTypeById).toHaveBeenCalledWith(10, 3, db);
    expect(findTypeByPublicId).not.toHaveBeenCalled();
  });

  it('getExceptions defaults the limit and forwards the window', async () => {
    listExceptions.mockResolvedValue({data: [], meta: {nextCursor: null, hasMore: false, count: 0}});
    await service.getExceptions(10, {from: '2026-08-01'});
    expect(listExceptions).toHaveBeenCalledWith(10, {from: '2026-08-01'}, {limit: 20, cursor: undefined}, db);
  });
});
