import {IsEnum, IsNotEmpty, IsString} from 'class-validator';
import {DocumentType} from '../enums';

// POST /doctors/me/documents (spec §3.1). `fileUrl` is the object-storage KEY returned by
// upload-url; the service re-validates it belongs to the caller's namespace before insert
// (spec §4.7 — 400 InvalidStorageKey).
export class VerificationDocumentCreateDto {
  @IsEnum(DocumentType)
  type!: DocumentType;

  @IsString()
  @IsNotEmpty()
  fileUrl!: string; // object-storage key
}
