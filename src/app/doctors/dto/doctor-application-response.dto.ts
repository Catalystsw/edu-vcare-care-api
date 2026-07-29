import type {DoctorApplication} from '../types';
import {DoctorResponseDto} from './doctor-response.dto';
import {VerificationDocumentResponseDto} from './verification-document-response.dto';

// GET /doctors/me/application (spec §3.2 DoctorApplicationDto). Nests the doctor DTO and every
// document as a DTO carrying a fresh signedUrl (the service already minted them).
export class DoctorApplicationResponseDto {
  doctor: DoctorResponseDto;
  documents: VerificationDocumentResponseDto[];

  private constructor(application: DoctorApplication) {
    this.doctor = DoctorResponseDto.from(application.doctor);
    this.documents = application.documents.map((d) =>
      VerificationDocumentResponseDto.from(d.document, d.signedUrl),
    );
  }

  static from(application: DoctorApplication): DoctorApplicationResponseDto {
    return new DoctorApplicationResponseDto(application);
  }
}
