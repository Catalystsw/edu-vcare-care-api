import {IsNotEmpty, IsString} from 'class-validator';

// POST /doctors/me/documents/upload-url (spec §3.1). `fileType` is a MIME type; the service
// checks it against the allow-list (application/pdf, image/png, image/jpeg) and returns
// 400 InvalidFileType otherwise (spec §4 / §5).
export class UploadUrlRequestDto {
  @IsString()
  @IsNotEmpty()
  fileType!: string;
}
