import {Type} from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

// 24-hour HH:MM in the doctor's tz (spec §3.1). Cross-field endTime > startTime is enforced in
// the service (rule 2) so it is a unit-testable business rule.
const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;

// One weekly block (element of the replace). weekday 0 = Sunday.
export class WorkingHourItemDto {
  @IsInt()
  @Min(0)
  @Max(6)
  weekday!: number;

  @Matches(HH_MM, {message: 'startTime must be HH:MM (00:00-23:59)'})
  startTime!: string;

  @Matches(HH_MM, {message: 'endTime must be HH:MM (00:00-23:59)'})
  endTime!: string;
}

// PUT /doctors/me/working-hours — the full weekly replace (spec §3.1). May be empty (clears the
// week); @ArrayMaxSize guards abuse. The nested items are validated element-wise.
export class WorkingHoursReplaceDto {
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({each: true})
  @Type(() => WorkingHourItemDto)
  workingHours!: WorkingHourItemDto[];
}
