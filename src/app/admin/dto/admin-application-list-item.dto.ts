import {DoctorResponseDto} from '../../doctors/dto/doctor-response.dto';
import type {AdminApplicationListItem} from '../types';

// Response DTO for one row of GET /admin/applications (spec §3.1, §8 #1). Wraps the reused
// DoctorResponseDto and surfaces the Case-2 hydrated `applicantName` (a placeholder on Identity
// outage). This is the module's ONLY response DTO; approve/reject/detail reuse the doctors DTOs.
// Numeric ids never transit — `doctor.id` is the public UUID.
export class AdminApplicationListItemDto {
  doctor: DoctorResponseDto;
  applicantName: string;

  private constructor(item: AdminApplicationListItem) {
    this.doctor = DoctorResponseDto.from(item.doctor);
    this.applicantName = item.applicantName;
  }

  static from(item: AdminApplicationListItem): AdminApplicationListItemDto {
    return new AdminApplicationListItemDto(item);
  }
}
