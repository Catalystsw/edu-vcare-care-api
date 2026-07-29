// Plain domain object (CLAUDE.md §5.1) — no decorators, no DB knowledge. Mirrors one
// `working_hours` row after the repository has narrowed bigints to numbers. `startTime`/`endTime`
// are wall-clock `HH:MM` strings in the doctor's tz (never an instant).
export class WorkingHour {
  id!: number;
  publicId!: string;
  doctorId!: number;
  weekday!: number; // 0 = Sunday .. 6 = Saturday
  startTime!: string; // HH:MM (doctor-tz wall clock)
  endTime!: string; // HH:MM
  createdAt!: Date;
  updatedAt!: Date;

  constructor(partial: Partial<WorkingHour>) {
    Object.assign(this, partial);
  }
}
