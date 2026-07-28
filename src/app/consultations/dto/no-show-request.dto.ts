import {IsOptional, IsString, MaxLength} from 'class-validator';

// PATCH /consultations/{id}/no-show (spec §3.1) — body optional.
export class NoShowRequestDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}
