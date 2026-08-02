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

// Booking-agent controller (spec §3). validate → service → DTO → sendSuccess, `catch → next`.
//
// Auth and the patient-only guard are route middleware. The acting user — id, role AND status —
// comes from the VERIFIED JWT and nowhere else (CLAUDE.md §14–15); `status` matters because
// booking's rule 3 requires an active account and the confirm path runs it unchanged.
@injectable()
export class BookingAgentController {
  constructor(@inject(BOOKING_AGENT_SERVICE) private readonly agent: BookingAgentService) {}

  // POST /api/ai/booking-agent/messages → 200 with the assistant's reply and, at most, one offer.
  //
  // NOT idempotency-keyed: no domain row is written, and replaying a cached turn would hide a new
  // message from the conversation.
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
      // Retry-After to the next UTC midnight, where budgets reset. Set here because the guard that
      // raises it lives in the service, not in middleware.
      if (err === AiDailyTokenBudgetExceededError && !res.headersSent) {
        res.setHeader('Retry-After', String(secondsUntilUtcMidnight()));
      }
      next(err);
    }
  };

  // POST /api/ai/booking-agent/bookings → 201 with the created consultation.
  //
  // Returns the SAME ConsultationDto as POST /consultations — it created the same thing, through
  // the same service. There is no agent-flavoured consultation.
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
      // `revealMeetingUrl: false` — a just-booked consultation is never in its session window.
      sendSuccess(res, ConsultationDto.from(consultation, false), 201);
    } catch (err) {
      next(err);
    }
  };
}
