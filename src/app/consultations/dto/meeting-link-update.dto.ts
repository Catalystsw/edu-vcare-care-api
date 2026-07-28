import {IsUrl} from 'class-validator';

// PATCH /consultations/{id}/meeting-link (spec §3.1). The URL is opaque to Care — stored, never
// validated/resolved/hosted (ADR 0009).
export class MeetingLinkUpdateDto {
  @IsUrl()
  meetingUrl!: string;
}
