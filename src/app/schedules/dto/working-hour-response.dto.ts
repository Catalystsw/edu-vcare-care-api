import type {WorkingHour} from '../entity/working-hour.entity';

// Response DTO (CLAUDE.md §5.3) — controllers return this, never the entity. `id` is the public
// UUID; the internal numeric id and doctor_id never transit (PRD #8).
export class WorkingHourDto {
  id: string; // public_id
  weekday: number;
  startTime: string;
  endTime: string;

  private constructor(entity: WorkingHour) {
    this.id = entity.publicId;
    this.weekday = entity.weekday;
    this.startTime = entity.startTime;
    this.endTime = entity.endTime;
  }

  static from(entity: WorkingHour): WorkingHourDto {
    return new WorkingHourDto(entity);
  }
}
