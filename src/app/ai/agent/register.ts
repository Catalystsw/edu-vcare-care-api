import type {DependencyContainer} from 'tsyringe';
import {BookingAgentController} from './controller/booking-agent.controller';
import {AgentToolsService} from './service/agent-tools.service';
import {BookingAgentService} from './service/booking-agent.service';
import {BOOKING_AGENT_CONTROLLER, BOOKING_AGENT_SERVICE, BOOKING_AGENT_TOOLS} from './tokens';

// Deferred-wiring registration (CLAUDE.md §5.5/§5.6). Registered LAST: it injects Logger,
// LlmClient, AuditService, AI_SPEND_GUARD, SCHEDULES, CONSULTATIONS and DOCTORS_DISCOVERY, so every
// one of those must already be bound.
//
// THE EDGE IS ONE-WAY: the agent calls booking, booking never calls the agent. Nothing outside
// src/app/ai/agent/** may inject these tokens — that is what keeps a manual booking unaffected by
// an OpenAI outage, and an architectural test enforces it. Registering constructs nothing (the SDK
// client is built lazily), so BOOKING_AGENT_ENABLED=false never needs a key.
export function registerBookingAgent(container: DependencyContainer): void {
  container.registerSingleton<AgentToolsService>(BOOKING_AGENT_TOOLS, AgentToolsService);
  // MUST follow the tools — the orchestrator composes them.
  container.registerSingleton<BookingAgentService>(BOOKING_AGENT_SERVICE, BookingAgentService);
  container.registerSingleton<BookingAgentController>(BOOKING_AGENT_CONTROLLER, BookingAgentController);
}
