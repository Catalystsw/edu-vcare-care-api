import type {ScheduleException} from '../entity/schedule-exception.entity';

// Response DTO (CLAUDE.md §5.3). `id` is the public UUID; internal ids never transit (PRD #8).
export class ScheduleExceptionDto {
  id: string; // public_id
  date: string;
  type: string;
  startTime: string | null;
  endTime: string | null;
  reason: string | null;

  private constructor(entity: ScheduleException) {
    this.id = entity.publicId;
    this.date = entity.date;
    this.type = entity.type;
    this.startTime = entity.startTime;
    this.endTime = entity.endTime;
    this.reason = entity.reason;
  }

  static from(entity: ScheduleException): ScheduleExceptionDto {
    return new ScheduleExceptionDto(entity);
  }
}
