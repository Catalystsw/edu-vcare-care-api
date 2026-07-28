// Plain domain object (CLAUDE.md §5.1) — mirrors one `schedule_exceptions` row. `date` is a
// calendar date string (YYYY-MM-DD) and `startTime`/`endTime` are wall-clock `HH:MM`, all in the
// doctor's tz. `day_off` carries null times; `custom_hours` carries both.
export class ScheduleException {
  id!: number;
  publicId!: string;
  doctorId!: number;
  date!: string; // YYYY-MM-DD (doctor-tz calendar date)
  type!: string; // ExceptionType
  startTime!: string | null; // HH:MM or null (day_off)
  endTime!: string | null; // HH:MM or null (day_off)
  reason!: string | null;
  createdAt!: Date;

  constructor(partial: Partial<ScheduleException>) {
    Object.assign(this, partial);
  }
}
