import {IsNotEmpty, IsOptional, IsString, MaxLength} from 'class-validator';

// POST /records/{id}/attachments (spec §3.1). `fileUrl` is the object-storage KEY returned by
// upload-url; the service re-validates it belongs to this record's namespace before insert
// (spec §4 rule 10 — 400 InvalidStorageKey).
export class RecordAttachmentCreateDto {
  @IsString()
  @IsNotEmpty()
  fileUrl!: string; // object-storage key

  @IsString()
  @IsNotEmpty()
  fileType!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string | null;
}
