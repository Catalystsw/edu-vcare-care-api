import {IsNotEmpty, IsString, MaxLength} from 'class-validator';

// Body for PATCH /admin/doctors/{id}/suspend (spec §3.5). A reason is REQUIRED (task + spec §4
// rule 9): a missing/empty `reason` is a 400 BadRequest before any state change. The reason is
// forwarded to Identity but NEVER written to the audit trail or logs as free text (spec §6).
export class SuspendRequestDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  reason!: string;
}
