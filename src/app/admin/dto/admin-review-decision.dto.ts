import {IsNotEmpty, IsOptional, IsString, MaxLength} from 'class-validator';

// Body for PATCH /admin/applications/{id}/approve (spec §3.3). `note` is OPTIONAL free text
// (contract field name is `note`). Treated read-only; whitelist strips any injected
// verification_status/userId/reviewed_by.
export class AdminReviewDecisionDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}

// Body for PATCH /admin/applications/{id}/reject (spec §3.4). Reject REQUIRES a reason (task +
// spec §4 rule 9): a missing/empty `note` is a 400 BadRequest before any state change.
export class RejectDecisionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  note!: string;
}
