/**
 * Discord Gateway protocol — WebSocket connection state machine.
 *
 * This file ships the PROTOCOL LOGIC (heartbeat scheduling, opcode dispatching,
 * resume-vs-identify decision, sequence-number tracking). The actual
 * WebSocket I/O is abstracted via an injected `WebSocketTransport` so the
 * logic is fully testable without real network connections.
 *
 * Reference: discord.com/developers/docs/topics/gateway
 *
 * CREDENTIAL BOUNDARY: this file holds NO bot
 * token. The IDENTIFY and RESUME frames the Gateway requires carry the token
 * in their body, and a persistent WebSocket is outside the set of transports
 * the platform's in-boundary sender covers. So the builders and the decision
 * function here take no token and emit frames WITHOUT it; a frame that still
 * needs a credential is reported as `needs-credential`, and a customer-
 * operated adapter (or a remote proxy) that owns the connection and the token
 * adds `d.token` itself before sending. The package entry point that used to
 * decrypt the token (`processGatewayEvent` in main.ts) refuses with
 * DISCORD_GATEWAY_UNSUPPORTED_CREDENTIAL_SHAPE.
 *
 * Lifecycle:
 *   1. Open WS → receive HELLO (opcode 10) with `heartbeat_interval`
 *   2. Start heartbeat scheduler at interval
 *   3. Send IDENTIFY (opcode 2) with intents (the adapter adds the credential)
 *   4. Receive READY (opcode 0 dispatch) with session_id + initial state
 *   5. Receive DISPATCH (opcode 0) for ongoing events; track `s` (sequence)
 *   6. On HEARTBEAT_ACK (opcode 11): note last-ack time; if next interval
 *      elapses without ack → ZOMBIE connection, close + reconnect
 *   7. On RECONNECT (opcode 7): close current + reconnect with RESUME
 *   8. On INVALID_SESSION (opcode 9): wait + reconnect with IDENTIFY (fresh)
 *
 * Resume vs Identify:
 *   - First connection: IDENTIFY
 *   - Reconnect within ~3 min with valid session_id: RESUME (replays missed events from `s`)
 *   - Reconnect after long disconnect OR INVALID_SESSION: IDENTIFY fresh
 */

// ---------------------------------------------------------------------------
// Opcodes (Discord Gateway v10)
// ---------------------------------------------------------------------------

export const OP = {
  DISPATCH: 0,
  HEARTBEAT: 1,
  IDENTIFY: 2,
  PRESENCE_UPDATE: 3,
  VOICE_STATE_UPDATE: 4,
  RESUME: 6,
  RECONNECT: 7,
  REQUEST_GUILD_MEMBERS: 8,
  INVALID_SESSION: 9,
  HELLO: 10,
  HEARTBEAT_ACK: 11,
} as const;

export type Opcode = (typeof OP)[keyof typeof OP];

// ---------------------------------------------------------------------------
// Payloads
// ---------------------------------------------------------------------------

export type GatewayPayload<T = unknown> = {
  op: number;
  d: T;          // data
  s: number | null;  // sequence number (DISPATCH only; null otherwise)
  t: string | null;  // event type (DISPATCH only)
};

export type HelloPayload = { heartbeat_interval: number };
export type ReadyPayload = { session_id: string; resume_gateway_url: string; user: { id: string; username: string } };

// Discord intent bitmask (subset; matches docs)
export const INTENTS = {
  GUILDS: 1 << 0,
  GUILD_MESSAGES: 1 << 9,
  MESSAGE_CONTENT: 1 << 15,
  DIRECT_MESSAGES: 1 << 12,
} as const;

// ---------------------------------------------------------------------------
// Transport abstraction (injected for testability)
// ---------------------------------------------------------------------------

export type WebSocketTransport = {
  send(payload: string): void;
  close(code?: number, reason?: string): void;
};

// ---------------------------------------------------------------------------
// Gateway connection state
// ---------------------------------------------------------------------------

export type GatewayState = {
  sessionId: string | null;
  lastSequence: number | null;
  lastHeartbeatAckAt: number | null;
  heartbeatIntervalMs: number | null;
  resumeGatewayUrl: string | null;
  status: "connecting" | "identified" | "resumed" | "ready" | "zombie" | "closed";
};

export function createInitialState(): GatewayState {
  return {
    sessionId: null,
    lastSequence: null,
    lastHeartbeatAckAt: null,
    heartbeatIntervalMs: null,
    resumeGatewayUrl: null,
    status: "connecting",
  };
}

// ---------------------------------------------------------------------------
// Outbound payload builders
// ---------------------------------------------------------------------------

/**
 * IDENTIFY frame WITHOUT the credential field. The adapter that owns the
 * connection adds `d.token` before sending.
 */
export function buildIdentify(intents: number, shard: [number, number] = [0, 1]): GatewayPayload {
  return {
    op: OP.IDENTIFY,
    d: {
      intents,
      properties: { os: "wasm-k9o-sandbox", browser: "k9o-discord", device: "k9o-discord" },
      compress: false,
      large_threshold: 50,
      shard,
    },
    s: null,
    t: null,
  };
}

/**
 * RESUME frame WITHOUT the credential field. The adapter that owns the
 * connection adds `d.token` before sending.
 */
export function buildResume(sessionId: string, lastSequence: number): GatewayPayload {
  return {
    op: OP.RESUME,
    d: { session_id: sessionId, seq: lastSequence },
    s: null,
    t: null,
  };
}

export function buildHeartbeat(lastSequence: number | null): GatewayPayload {
  return {
    op: OP.HEARTBEAT,
    d: lastSequence,
    s: null,
    t: null,
  };
}

// ---------------------------------------------------------------------------
// Inbound dispatcher
// ---------------------------------------------------------------------------

export type HandleResult =
  | { action: "noop" }                                                          // already handled (heartbeat ack, etc.)
  | { action: "send"; payload: GatewayPayload }                                 // send a response payload
  | { action: "needs-credential"; payload: GatewayPayload }                     // IDENTIFY/RESUME frame lacking d.token: the credential holder adds it, then sends
  | { action: "dispatch-event"; eventType: string; data: Record<string, unknown> } // platform-facing event
  | { action: "reconnect"; reason: string; useResume: boolean }                 // close + reconnect
  | { action: "close"; reason: string };                                        // terminal close

/**
 * handleInbound — pure function: given current state + inbound payload,
 * return the action to take. State mutation happens in caller (see
 * applyResultToState below).
 */
export function handleInbound(
  state: GatewayState,
  payload: GatewayPayload,
  intents: number,
): HandleResult {
  // Track sequence number for DISPATCH events (used by RESUME on reconnect)
  // State mutation deferred to applyResultToState; here we just decide.

  switch (payload.op) {
    case OP.HELLO: {
      const hello = payload.d as HelloPayload;
      // Decide: RESUME if we have session_id + lastSequence (recent reconnect); IDENTIFY otherwise
      if (state.sessionId && state.lastSequence !== null) {
        return { action: "needs-credential", payload: buildResume(state.sessionId, state.lastSequence) };
      }
      return { action: "needs-credential", payload: buildIdentify(intents) };
    }

    case OP.HEARTBEAT: {
      // Discord-initiated heartbeat (rare; usually we initiate). Respond immediately.
      return { action: "send", payload: buildHeartbeat(state.lastSequence) };
    }

    case OP.HEARTBEAT_ACK: {
      return { action: "noop" }; // caller updates lastHeartbeatAckAt via applyResultToState
    }

    case OP.RECONNECT: {
      return { action: "reconnect", reason: "Discord requested reconnect (opcode 7)", useResume: true };
    }

    case OP.INVALID_SESSION: {
      // payload.d is a boolean: true = session resumable, false = need fresh IDENTIFY
      const resumable = payload.d === true;
      return { action: "reconnect", reason: "INVALID_SESSION (opcode 9)", useResume: resumable };
    }

    case OP.DISPATCH: {
      // Forward event to platform
      const eventType = payload.t ?? "UNKNOWN";
      return {
        action: "dispatch-event",
        eventType,
        data: (payload.d as Record<string, unknown>) ?? {},
      };
    }

    default:
      return { action: "noop" };
  }
}

/**
 * applyResultToState — mutate state based on payload + handle result.
 *
 * Side-effectful but isolated from the decision logic in handleInbound.
 * Caller invokes this immediately after handleInbound returns.
 */
export function applyResultToState(
  state: GatewayState,
  payload: GatewayPayload,
  result: HandleResult,
  now = Date.now(),
): GatewayState {
  const next: GatewayState = { ...state };

  // Sequence-number tracking on DISPATCH
  if (payload.op === OP.DISPATCH && payload.s !== null) {
    next.lastSequence = payload.s;
  }

  // HELLO → store heartbeat interval
  if (payload.op === OP.HELLO) {
    next.heartbeatIntervalMs = (payload.d as HelloPayload).heartbeat_interval;
  }

  // HEARTBEAT_ACK → update lastHeartbeatAckAt
  if (payload.op === OP.HEARTBEAT_ACK) {
    next.lastHeartbeatAckAt = now;
  }

  // READY (DISPATCH with t=READY) → capture session_id + resume URL
  if (payload.op === OP.DISPATCH && payload.t === "READY") {
    const ready = payload.d as ReadyPayload;
    next.sessionId = ready.session_id;
    next.resumeGatewayUrl = ready.resume_gateway_url;
    next.status = "ready";
  }

  // RESUMED dispatch → status update
  if (payload.op === OP.DISPATCH && payload.t === "RESUMED") {
    next.status = "ready";
  }

  // Reconnect actions reset status
  if (result.action === "reconnect") {
    next.status = "connecting";
    if (!result.useResume) {
      // Fresh identify needed; drop session
      next.sessionId = null;
      next.lastSequence = null;
    }
  }

  if (result.action === "close") {
    next.status = "closed";
  }

  return next;
}

// ---------------------------------------------------------------------------
// Zombie detection
// ---------------------------------------------------------------------------

/**
 * isZombieConnection — caller invokes periodically (e.g. on each heartbeat
 * tick). If last heartbeat ack is older than 2× heartbeat interval, the
 * connection is dead from Discord's side; client must reconnect.
 */
export function isZombieConnection(state: GatewayState, now = Date.now()): boolean {
  if (state.heartbeatIntervalMs === null || state.lastHeartbeatAckAt === null) return false;
  return now - state.lastHeartbeatAckAt > 2 * state.heartbeatIntervalMs;
}
