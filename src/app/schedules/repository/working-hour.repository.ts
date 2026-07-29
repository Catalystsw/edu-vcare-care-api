import type {Knex} from 'knex';
import {db} from '../../../lib/knex/knex';
import {WorkingHour} from '../entity/working-hour.entity';
import type {WorkingHourInput, WorkingHourRow} from '../types';

// Explicit projection — NEVER `SELECT *` (CLAUDE.md §5.4, §16).
const WORKING_HOURS_COLUMNS = [
  'id',
  'public_id',
  'doctor_id',
  'weekday',
  'start_time',
  'end_time',
  'created_at',
  'updated_at',
] as const;

// TIME arrives from pg as `HH:MM:SS`; the DTO/entity surface is `HH:MM`, so trim to minutes.
function toHhMm(time: string): string {
  return time.slice(0, 5);
}

function toEntity(row: WorkingHourRow): WorkingHour {
  return new WorkingHour({
    id: Number(row.id),
    publicId: row.public_id,
    doctorId: Number(row.doctor_id),
    weekday: Number(row.weekday),
    startTime: toHhMm(row.start_time),
    endTime: toHhMm(row.end_time),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

// All of a doctor's weekly blocks, ordered (weekday, start_time) — index-backed on
// idx_working_hours_doctor_id_weekday (spec §2.1). Unpaginated (naturally bounded per doctor).
export async function findByDoctorId(
  doctorId: number,
  conn: Knex = db,
): Promise<WorkingHour[]> {
  const rows = (await conn('working_hours')
    .select(WORKING_HOURS_COLUMNS)
    .where('doctor_id', doctorId)
    .orderBy('weekday', 'asc')
    .orderBy('start_time', 'asc')) as WorkingHourRow[];
  return rows.map(toEntity);
}

// Delete every block for a doctor — the first half of the transactional full replace
// (spec §4 rule 5). Composes into the caller's trx via `conn`.
export async function deleteByDoctorId(doctorId: number, conn: Knex = db): Promise<void> {
  await conn('working_hours').where('doctor_id', doctorId).del();
}

// Bulk-insert the submitted blocks — the second half of the replace. An empty `items` is a no-op
// (the delete already cleared the week). Composes into the caller's trx via `conn`.
export async function insertMany(
  doctorId: number,
  items: WorkingHourInput[],
  conn: Knex = db,
): Promise<WorkingHour[]> {
  if (items.length === 0) return [];
  const rows = (await conn('working_hours')
    .insert(
      items.map((item) => ({
        doctor_id: doctorId,
        weekday: item.weekday,
        start_time: item.startTime,
        end_time: item.endTime,
      })),
    )
    .returning(WORKING_HOURS_COLUMNS as unknown as string[])) as WorkingHourRow[];
  return rows.map(toEntity);
}
