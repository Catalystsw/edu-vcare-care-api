import http from 'node:http';
import type {AddressInfo} from 'node:net';

// The ONE thing this suite is allowed to fake: OpenAI's HTTP API. It is genuinely external to the
// system, which CLAUDE.md §12 explicitly permits (and ai spec §16.2 requires — no test may spend a
// token). Everything else in the integration suite is REAL: real services, real repositories, real
// Postgres, real Redis.
//
// Implemented with `http.createServer` so no new dependency is needed, and bound to 127.0.0.1 so the
// suite structurally cannot reach api.openai.com.

export interface StubReply {
  status: number;
  // An object is JSON-serialized; a string is written verbatim (for a malformed-body case).
  body: unknown;
  // Optional response headers (e.g. retry-after).
  headers?: Record<string, string>;
}

export interface CapturedRequest {
  url: string;
  method: string;
  authorization?: string;
  body: Record<string, unknown>;
}

export interface StubUsage {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
}

const DEFAULT_MODEL = 'gpt-stub-2026-01-01';

export const DEFAULT_USAGE: StubUsage = {input_tokens: 300, output_tokens: 40, total_tokens: 331};

// A Responses-API success carrying the model's JSON as an `output_text` part.
export function okPayload(
  output: Record<string, unknown>,
  usage: StubUsage = DEFAULT_USAGE,
  model = DEFAULT_MODEL,
): StubReply {
  return {
    status: 200,
    body: {
      id: `resp_${Math.random().toString(36).slice(2)}`,
      model,
      status: 'completed',
      output: [{type: 'message', content: [{type: 'output_text', text: JSON.stringify(output)}]}],
      usage,
    },
  };
}

// A success whose text is NOT valid JSON — the untrusted-output path.
export function rawTextPayload(text: string, usage: StubUsage = DEFAULT_USAGE): StubReply {
  return {
    status: 200,
    body: {
      id: 'resp_raw',
      model: DEFAULT_MODEL,
      status: 'completed',
      output: [{type: 'message', content: [{type: 'output_text', text}]}],
      usage,
    },
  };
}

// A Responses-API success carrying one or more FUNCTION CALLS — the tool-calling turn
// (docs/booking-agent/spec.md §4). Same wire shape the real provider emits: a `function_call`
// output item per call, each with its own `call_id` the caller must echo back.
export function toolCallsPayload(
  calls: Array<{callId?: string; name: string; args: Record<string, unknown>}>,
  usage: StubUsage = DEFAULT_USAGE,
): StubReply {
  return {
    status: 200,
    body: {
      id: `resp_tools_${Math.random().toString(36).slice(2)}`,
      model: DEFAULT_MODEL,
      status: 'completed',
      output: calls.map((call, i) => ({
        type: 'function_call',
        call_id: call.callId ?? `call_${i}_${Math.random().toString(36).slice(2, 8)}`,
        name: call.name,
        arguments: JSON.stringify(call.args),
      })),
      usage,
    },
  };
}

export function refusalPayload(usage: StubUsage = {input_tokens: 120, output_tokens: 0, total_tokens: 120}): StubReply {
  return {
    status: 200,
    body: {
      id: 'resp_refusal',
      model: DEFAULT_MODEL,
      status: 'completed',
      // The refusal message echoes user content — the seam must discard it.
      output: [{type: 'message', content: [{type: 'refusal', refusal: 'I cannot help with that'}]}],
      usage,
    },
  };
}

export function incompletePayload(
  reason = 'max_output_tokens',
  usage: StubUsage = {input_tokens: 300, output_tokens: 600, total_tokens: 900},
): StubReply {
  return {
    status: 200,
    body: {
      id: 'resp_incomplete',
      model: DEFAULT_MODEL,
      status: 'incomplete',
      incomplete_details: {reason},
      output: [{type: 'message', content: [{type: 'output_text', text: '{"symptoms":["ches'}]}],
      usage,
    },
  };
}

export function serverErrorPayload(): StubReply {
  return {status: 500, body: {error: {message: 'stub upstream failure', type: 'server_error'}}};
}

export class StubProvider {
  private server: http.Server | null = null;
  private queue: StubReply[] = [];
  private fallback: StubReply = okPayload({
    symptoms: ['chest tightness'],
    durationDays: 2,
    urgency: 'soon',
    suggestedSpecialtySlug: null,
    redFlag: false,
  });

  readonly requests: CapturedRequest[] = [];

  async start(port: number): Promise<void> {
    this.server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += String(chunk);
      });
      req.on('end', () => {
        let body: Record<string, unknown> = {};
        try {
          body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        } catch {
          body = {};
        }
        this.requests.push({
          url: req.url ?? '',
          method: req.method ?? '',
          authorization: req.headers.authorization,
          body,
        });

        const reply = this.queue.shift() ?? this.fallback;
        res.writeHead(reply.status, {'content-type': 'application/json', ...(reply.headers ?? {})});
        res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body));
      });
    });

    await new Promise<void>((resolve, reject) => {
      this.server?.once('error', reject);
      this.server?.listen(port, '127.0.0.1', () => resolve());
    });
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
    this.server = null;
  }

  port(): number {
    return (this.server?.address() as AddressInfo).port;
  }

  // The next N calls answer from the queue; anything beyond falls back to `always`.
  enqueue(...replies: StubReply[]): void {
    this.queue.push(...replies);
  }

  // The reply every call gets until changed.
  always(reply: StubReply): void {
    this.fallback = reply;
  }

  reset(): void {
    this.requests.length = 0;
    this.queue.length = 0;
    this.fallback = okPayload({
      symptoms: ['chest tightness'],
      durationDays: 2,
      urgency: 'soon',
      suggestedSpecialtySlug: null,
      redFlag: false,
    });
  }
}
