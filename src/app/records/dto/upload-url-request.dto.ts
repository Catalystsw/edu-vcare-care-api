import {IsNotEmpty, IsString} from 'class-validator';

// POST /records/{id}/attachments/upload-url (spec §3.1). `fileType` is a MIME type; the service
// checks it against the allow-list (application/pdf, image/png, image/jpeg) and returns
// 400 InvalidFileType otherwise.
export class UploadUrlRequestDto {
  @IsString()
  @IsNotEmpty()
  fileType!: string;
}
