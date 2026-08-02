import type {NextFunction, Request, Response} from 'express';
import {inject, injectable} from 'tsyringe';
import {sendSuccess} from '../../../../lib/http/response';
import {validateBody} from '../../../../lib/validation/validate';
import {secondsUntilUtcMidnight} from '../../../../pkg/utils/time';
import {ConsultationDto} from '../../../consultations/dto/consultation-response.dto';
import {
  AgentConfirmRequestDto,
  AgentMessageDto,
  AgentMessageRequestDto,
} from '../dto/booking-agent.dto';
import {AiDailyTokenBudgetExceededError} from '../../errors';
import {BOOKING_AGENT_SERVICE} from '../tokens';
import type {BookingAgentService} from '../service/booking-agent.service';

// Booking-agent controller (docs/booking-agent/spec.md §3). validate → service → DTO →
// sendSuccess, `catch → next`.
//
// Authentication and the patient-only role guard are enforced by the route middleware. The acting
// user — id, role AND status — comes from the VERIFIED JWT here and nowhere else: never a body
// field, never `X-User-Id` (CLAUDE.md §14–15). `status` matters because booking's own rule 3
// requires a verified (active) account, and the confirm path runs that rule unchanged.
@injectable()
export class BookingAgentController {
  constructor(@inject(BOOKING_AGENT_SERVICE) private readonly agent: BookingAgentService) {}

  // POST /api/ai/booking-agent/messages → 200 with the assistant's reply and, at most, one offer.
  //
  // A POST because it spends provider tokens and mutates server-side conversation state. It is NOT
  // idempotency-keyed: no domain row is written, and replaying a cached turn would silently hide a
  // new message from the conversation.
  sendMessage = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(AgentMessageRequestDto, req.body);
      const result = await this.agent.turn({
        userId: req.user?.userId ?? 0,
        role: req.user?.role ?? '',
        status: req.user?.status ?? '',
        message: dto.message,
        ...(dto.sessionId ? {sessionId: dto.sessionId} : {}),
        ...(req.correlationId ? {correlationId: req.correlationId} : {}),
      });
      sendSuccess(res, AgentMessageDto.from(result));
    } catch (err) {
      // A daily-quota rejection carries Retry-After to the next UTC midnight, where budgets reset,
      // so a client backs off usefully instead of retrying into the same wall. Set here because the
      // guard that raises it lives in the service, not in middleware.
      if (err === AiDailyTokenBudgetExceededError && !res.headersSent) {
        res.setHeader('Retry-After', String(secondsUntilUtcMidnight()));
      }
      next(err);
    }
  };

  // POST /api/ai/booking-agent/bookings → 201 with the created consultation.
  //
  // 201, and it returns the SAME ConsultationDto as POST /consultations — because it created the
  // same thing, through the same service. There is no agent-flavoured consultation.
  confirmBooking = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(AgentConfirmRequestDto, req.body);
      const consultation = await this.agent.confirm({
        userId: req.user?.userId ?? 0,
        role: req.user?.role ?? '',
        status: req.user?.status ?? '',
        sessionId: dto.sessionId,
        proposalId: dto.proposalId,
        ...(req.correlationId ? {correlationId: req.correlationId} : {}),
      });
      // `revealMeetingUrl: false` — a just-booked consultation is never inside its session window,
      // and the manual booking path returns it the same way.
      sendSuccess(res, ConsultationDto.from(consultation, false), 201);
    } catch (err) {
      next(err);
    }
  };
}
