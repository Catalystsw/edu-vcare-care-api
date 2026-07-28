import {IsUUID, Matches} from 'class-validator';

const YYYY_MM_DD = /^\d{4}-\d{2}-\d{2}$/;

// Query DTO for GET /doctors/{id}/slots (spec §3.3). All three params are REQUIRED per the
// contract. `from`/`to` are calendar dates in the DOCTOR's tz bounding the half-open [from, to)
// window; `typeId` is a `consultation_types.public_id` (its `duration_minutes` is the slice size).
// Window-size / past / horizon rules are enforced in the service (they need the doctor tz + clock),
// yielding `400 InvalidSlotWindow`; a bad `typeId` shape is a `400 ValidationError` here.
export class SlotQueryDto {
  @Matches(YYYY_MM_DD, {message: 'from must be YYYY-MM-DD'})
  from!: string;

  @Matches(YYYY_MM_DD, {message: 'to must be YYYY-MM-DD'})
  to!: string;

  @IsUUID('4', {message: 'typeId must be a v4 UUID'})
  typeId!: string;
}
