import {IsISO8601, IsOptional, IsString, IsUUID, MaxLength} from 'class-validator';

// POST /consultations (spec §3.1). `class-validator` DTO validated via validateBody; unknown keys
// are stripped (whitelist), so status/priceAmount/currency/patientId can never be injected by the
// client (spec §6). Treated read-only by the service.
export class ConsultationCreateDto {
  @IsUUID('4')
  doctorId!: string; // doctor_profiles.public_id

  @IsUUID('4')
  typeId!: string; // consultation_types.public_id — duration + price derive from it

  @IsISO8601()
  startsAt!: string; // UTC instant; future-only, ≤ horizon (enforced in the service)

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  complaintText?: string | null;
}
