import {IsEnum, IsOptional, IsString, Matches, MaxLength} from 'class-validator';
import {ExceptionType} from '../enums';

const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;
const YYYY_MM_DD = /^\d{4}-\d{2}-\d{2}$/;

// POST /doctors/me/exceptions (spec §3.1). The cross-field shape (custom_hours ⇒ both times +
// ordered; day_off ⇒ neither) is enforced in the service (rule 4) and by the DB CHECK.
export class ScheduleExceptionCreateDto {
  @Matches(YYYY_MM_DD, {message: 'date must be YYYY-MM-DD'})
  date!: string;

  @IsEnum(ExceptionType)
  type!: ExceptionType;

  @IsOptional()
  @Matches(HH_MM, {message: 'startTime must be HH:MM (00:00-23:59)'})
  startTime?: string | null;

  @IsOptional()
  @Matches(HH_MM, {message: 'endTime must be HH:MM (00:00-23:59)'})
  endTime?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string | null;
}
