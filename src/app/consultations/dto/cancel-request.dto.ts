import {IsNotEmpty, IsString, MaxLength} from 'class-validator';

// PATCH /consultations/{id}/cancel (spec §3.1).
export class CancelRequestDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  reason!: string;
}
