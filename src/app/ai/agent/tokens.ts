// agent sub-module DI tokens (CLAUDE.md §8), bound by `registerBookingAgent(container)`.
//
// BINDING CONSTRAINT (ADR 0010, carried forward by ADR 0013 and again here): the edge is one-way.
// Nothing outside `src/app/ai/agent/**` may inject these. In particular `consultations` must never
// inject the agent — the agent calls booking, booking never calls the agent — so a provider outage
// can never affect the manual booking path that every patient still depends on.
export const BOOKING_AGENT_SERVICE = Symbol.for('BookingAgentService');
export const BOOKING_AGENT_CONTROLLER = Symbol.for('BookingAgentController');
export const BOOKING_AGENT_TOOLS = Symbol.for('AgentToolsService');
