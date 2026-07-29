import {IsISO8601} from 'class-validator';

// PATCH /consultations/{id}/reschedule (spec §3.1). Duration stays the booking snapshot, so
// ends_at = startsAt + duration_minutes (recomputed in the service).
export class RescheduleRequestDto {
  @IsISO8601()
  startsAt!: string; // new UTC start
}
