import type {PresignUploadResult} from '../../../lib/storage/types';

// POST /doctors/me/documents/upload-url (spec §3.2). Returns the presigned PUT URL and the key
// the client must echo back to POST /doctors/me/documents.
export class UploadUrlResponseDto {
  uploadUrl: string;
  key: string;

  private constructor(result: PresignUploadResult) {
    this.uploadUrl = result.uploadUrl;
    this.key = result.key;
  }

  static from(result: PresignUploadResult): UploadUrlResponseDto {
    return new UploadUrlResponseDto(result);
  }
}
