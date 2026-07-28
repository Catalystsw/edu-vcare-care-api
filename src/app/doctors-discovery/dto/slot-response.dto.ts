import type {SlotComputation, SlotInterval} from '../types';

// A single computed availability slot (spec §3.3) — UTC instants on the wire (always UTC,
// regardless of the doctor/patient tz labels in meta). Mirrors the contract `Slot`.
export class SlotDto {
  startsAt: string; // UTC ISO-8601
  endsAt: string; // UTC ISO-8601

  private constructor(slot: SlotInterval) {
    this.startsAt = slot.startsAt.toISOString();
    this.endsAt = slot.endsAt.toISOString();
  }

  static from(slot: SlotInterval): SlotDto {
    return new SlotDto(slot);
  }
}

// The computed-availability envelope payload (spec §3.3) — mirrors the contract `SlotListResponse`.
// `data` is the ascending slot set; `meta` carries the tz labels (doctor tz math, patient tz
// rendering) + the ConsultationType slice size. Slots are NEVER stored (ADR 0001) — this is
// computed per request.
export class SlotListResponseDto {
  data: SlotDto[];
  meta: {
    doctorTimezone: string;
    patientTimezone: string;
    typeId: string;
    durationMinutes: number;
  };

  private constructor(computation: SlotComputation) {
    this.data = computation.slots.map(SlotDto.from);
    this.meta = {
      doctorTimezone: computation.doctorTimezone,
      patientTimezone: computation.patientTimezone,
      typeId: computation.typeId,
      durationMinutes: computation.durationMinutes,
    };
  }

  static from(computation: SlotComputation): SlotListResponseDto {
    return new SlotListResponseDto(computation);
  }
}
