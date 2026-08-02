import {IsOptional, IsString, IsUUID, Length} from 'class-validator';
import {MAX_MESSAGE_CHARS} from '../prompt/booking-agent.prompt';
import type {AgentProposal, AgentTurnResult} from '../types';

// Request + response DTOs for both endpoints (spec §3). One file: four small shapes describing one
// two-step flow, where the thing worth seeing is what the client may say and what it may not.

// POST /ai/booking-agent/messages. Two fields, neither an identity — the acting patient comes from
// the verified JWT (CLAUDE.md §14–15), so the body cannot express "book for someone else".
export class AgentMessageRequestDto {
  // Same cap as the sanitizer, so an oversize body is a clean 400 rather than silent truncation.
  @IsString()
  @Length(1, MAX_MESSAGE_CHARS)
  message!: string;

  // Absent on the first message. Malformed ⇒ 400 here; someone else's ⇒ 404 from the store.
  @IsOptional()
  @IsUUID('4')
  sessionId?: string;
}

// POST /ai/booking-agent/bookings — the HUMAN CONFIRMATION, and the module's security argument in
// one DTO. No doctorId, no typeId, no startsAt, no price: the client cannot state the terms at all,
// only point at a proposal the server created. A compromised client, a prompt injection or a
// hallucinating model has no field in which to put terms the patient was never shown.
export class AgentConfirmRequestDto {
  @IsUUID('4')
  sessionId!: string;

  @IsUUID('4')
  proposalId!: string;
}

// Two channels on purpose: `reply` is model prose (display text only), `proposal` is the
// server-authored terms the patient actually confirms. Render the fields, not the sentence.
export class AgentProposalDto {
  proposalId!: string;
  doctorId!: string;
  doctorName!: string;
  typeId!: string;
  typeName!: string;
  startsAt!: string;
  endsAt!: string;
  durationMinutes!: number;
  price!: number; // minor units
  currency!: string;
  doctorTimezone!: string;

  static from(p: AgentProposal): AgentProposalDto {
    const dto = new AgentProposalDto();
    Object.assign(dto, {
      proposalId: p.proposalId,
      doctorId: p.doctorId,
      doctorName: p.doctorName,
      typeId: p.typeId,
      typeName: p.typeName,
      startsAt: p.startsAt,
      endsAt: p.endsAt,
      durationMinutes: p.durationMinutes,
      price: p.price,
      currency: p.currency,
      doctorTimezone: p.doctorTimezone,
    });
    return dto;
  }
}

export class AgentMessageDto {
  sessionId!: string;
  reply!: string;
  proposal!: AgentProposalDto | null;
  // Tool NAMES only, in call order. Arguments are model output about a patient's search.
  toolsUsed!: string[];
  // Advisory, never billing. Enforcement is the spend guard's.
  tokensSpent!: number;

  static from(result: AgentTurnResult): AgentMessageDto {
    const dto = new AgentMessageDto();
    dto.sessionId = result.sessionId;
    dto.reply = result.reply;
    dto.proposal = result.proposal ? AgentProposalDto.from(result.proposal) : null;
    dto.toolsUsed = result.toolsUsed;
    dto.tokensSpent = result.tokensSpent;
    return dto;
  }
}
