import {IsOptional, IsString, IsUUID, Length} from 'class-validator';
import {MAX_MESSAGE_CHARS} from '../prompt/booking-agent.prompt';
import type {AgentProposal, AgentTurnResult} from '../types';

// Request + response DTOs for both endpoints (docs/booking-agent/spec.md §3). Kept in one file
// because they are four small shapes describing one two-step flow, and splitting them across four
// files would hide the thing worth seeing: what the client may say, and what it may not.

// POST /api/ai/booking-agent/messages
//
// TWO fields, and neither is an identity. There is deliberately no `userId`, no `patientId` and no
// `asUser`: the acting patient comes from the verified JWT and nowhere else (CLAUDE.md §14–15), so
// the request body cannot express "book for someone else" even before any guard runs.
export class AgentMessageRequestDto {
  // Capped at the SAME limit the sanitizer enforces, so an oversize body is a clean 400 at the edge
  // rather than silent truncation into a message the patient did not write. Also rejects ''.
  @IsString()
  @Length(1, MAX_MESSAGE_CHARS)
  message!: string;

  // Absent on the first message — the service mints one and returns it. A malformed id is a 400
  // here; a well-formed id belonging to someone else is a 404 from the session store, never a 403.
  @IsOptional()
  @IsUUID('4')
  sessionId?: string;
}

// POST /api/ai/booking-agent/bookings — the HUMAN CONFIRMATION.
//
// Note what is NOT here: no doctorId, no typeId, no startsAt, no price. The client cannot state the
// terms of the booking at all. It can only point at a proposal the SERVER created and stored, and
// the server reads the terms back from its own record.
//
// That is the whole security argument of the module in one DTO: a compromised client, a prompt
// injection, or a hallucinating model can none of them cause a consultation with terms the patient
// was never shown, because there is no field in which to put them.
export class AgentConfirmRequestDto {
  @IsUUID('4')
  sessionId!: string;

  @IsUUID('4')
  proposalId!: string;
}

// The response is a deliberate two-channel design:
//   `reply`    — model prose. Bounded, sanitized, prose-scanned. Display text ONLY.
//   `proposal` — SERVER-AUTHORED terms, read from Care's own tables. This is what the patient
//                confirms, and a client should render it as structured fields rather than trusting
//                the sentence beside it.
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
  // Tool NAMES only, in call order. Arguments are never exposed — they are model output about a
  // specific patient's search.
  toolsUsed!: string[];
  // Advisory, never billing: the turn's real provider spend. Enforcement is the spend guard's.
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
