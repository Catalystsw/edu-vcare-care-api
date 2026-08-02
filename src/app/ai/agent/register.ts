import type {DependencyContainer} from 'tsyringe';
import {BookingAgentController} from './controller/booking-agent.controller';
import {AgentToolsService} from './service/agent-tools.service';
import {BookingAgentService} from './service/booking-agent.service';
import {BOOKING_AGENT_CONTROLLER, BOOKING_AGENT_SERVICE, BOOKING_AGENT_TOOLS} from './tokens';

// Deferred-wiring registration (CLAUDE.md §5.5/§5.6), called once at boot by the central container.
//
// PRECONDITIONS (boot order) — this is the most-connected AI sub-module, so its edges are the ones
// worth stating explicitly:
//   • TOKENS.Logger, TOKENS.LlmClient — lib infrastructure;
//   • TOKENS.AuditService — every proposal and every confirmation is attested;
//   • registerAi — the agent reuses the AI module's AI_SPEND_GUARD rather than owning a third one;
//   • registerSchedules — the batched consultation-types read behind `search_doctors`;
//   • registerConsultations — `confirm()` books through ConsultationsService, unchanged;
//   • registerDoctorsDiscovery — `search_doctors` and `find_available_slots` are that service.
// It therefore MUST run after all of them, which is why it is registered last.
//
// THE EDGE IS ONE-WAY, and here it matters more than anywhere else in `ai`: the agent calls
// booking, and booking NEVER calls the agent. Nothing outside src/app/ai/agent/** may inject these
// tokens. A patient booking manually must be completely unaffected by an OpenAI outage — which is
// only true while no core path holds a reference to this module. The architectural test enforces it.
//
// Registering constructs nothing: the OpenAI SDK client is still built lazily on first use, so a
// deployment with BOOKING_AGENT_ENABLED=false never needs a key.
export function registerBookingAgent(container: DependencyContainer): void {
  container.registerSingleton<AgentToolsService>(BOOKING_AGENT_TOOLS, AgentToolsService);
  // MUST follow the tools: the orchestrator composes them, plus the EXISTING AI_SPEND_GUARD that
  // registerAi already bound (so this must also run after registerAi).
  container.registerSingleton<BookingAgentService>(BOOKING_AGENT_SERVICE, BookingAgentService);
  container.registerSingleton<BookingAgentController>(BOOKING_AGENT_CONTROLLER, BookingAgentController);
}
