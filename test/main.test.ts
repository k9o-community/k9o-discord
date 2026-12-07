import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { manifest } from "../manifest.ts";
import * as main from "../src/main.ts";
import {
  install,
  uninstall,
  processGatewayEvent,
  handleInbound,
  applyResultToState,
  isZombieConnection,
  createInitialState,
  INTENTS,
  buildIdentify,
  buildResume,
  buildHeartbeat,
  RETIRED_MESSAGE,
  GATEWAY_UNSUPPORTED_MESSAGE,
  type GatewayPayload,
} from "../src/main.ts";
import { DiscordErrorCode } from "../src/error.ts";

async function rejection(p: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await p;
  } catch (e) {
    return e as { code?: string; message: string };
  }
  throw new Error("expected rejection");
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

describe("discord manifest", () => {
  test("slug is 'discord'", () => {
    expect(manifest.slug).toBe("discord");
  });

  test("attribution.trailblazer + built_by capital K", () => {
    expect(manifest.attribution?.trailblazer).toBeUndefined();
    expect(manifest.attribution?.built_by).toBe("Kilimanjaro");
  });

  test("declares no webhooks subscribe grant (nothing serves those events)", () => {
    expect(manifest.permissions.some((p) => p.domain === "webhooks")).toBe(false);
  });

  test("declares no schema and no tables permission (nothing is persisted)", () => {
    expect(manifest.schema).toBeUndefined();
    expect(manifest.permissions.some((p) => p.domain === "tables")).toBe(false);
  });

  test("declares no hooks and no webhookIngress", () => {
    expect(manifest.hooks).toBeUndefined();
    expect((manifest as { webhookIngress?: unknown }).webhookIngress).toBeUndefined();
  });

  test("declares the discord-bot role; the Gateway stays unsupported and documented", () => {
    expect(manifest.requires?.map((r) => r.role)).toEqual(["discord-bot"]);
    const text = readFileSync(join(import.meta.dir, "..", "manifest.ts"), "utf8");
    expect(text).not.toContain("PENDING platform support");
    expect(text).toContain("`discord-bot`");
    expect(text).toContain("`Authorization: Bot <token>`");
    expect(text).toContain("DISCORD_GATEWAY_UNSUPPORTED_CREDENTIAL_SHAPE");
  });
});

// ---------------------------------------------------------------------------
// Retired entry points
// ---------------------------------------------------------------------------

describe("install and gateway entry points (retired)", () => {
  test("install refuses with DISCORD_CREDENTIAL_BROKER_UNAVAILABLE whatever it is given", async () => {
    const args: unknown[][] = [[], [{ config: { DISCORD_BOT_TOKEN: "x".repeat(40) } }], [{}, {}]];
    for (const a of args) {
      const e = await rejection(install(...a));
      expect(e.code).toBe(DiscordErrorCode.CREDENTIAL_BROKER_UNAVAILABLE);
      expect(e.message).toBe(RETIRED_MESSAGE);
    }
  });

  test("processGatewayEvent refuses with DISCORD_GATEWAY_UNSUPPORTED_CREDENTIAL_SHAPE for every opcode", async () => {
    expect(DiscordErrorCode.GATEWAY_UNSUPPORTED_CREDENTIAL_SHAPE).toBe(
      "DISCORD_GATEWAY_UNSUPPORTED_CREDENTIAL_SHAPE",
    );
    for (const op of [10, 7, 9, 0, 11, 1]) {
      const e = await rejection(
        processGatewayEvent({
          payload: { op, d: {}, s: null, t: null },
          state: createInitialState(),
        }),
      );
      expect(e.code).toBe("DISCORD_GATEWAY_UNSUPPORTED_CREDENTIAL_SHAPE");
      expect(e.message).toBe(GATEWAY_UNSUPPORTED_MESSAGE);
    }
    expect((await rejection(processGatewayEvent())).code).toBe(
      "DISCORD_GATEWAY_UNSUPPORTED_CREDENTIAL_SHAPE",
    );
  });

  test("uninstall is a harmless no-op", () => {
    expect(uninstall()).toBeUndefined();
  });

  test("main.ts re-exports the outbound seam and the pure gateway primitives", () => {
    for (const k of ["sendMessage", "editMessage", "deleteMessage", "createThread", "getGuild", "getChannel", "refusingSender", "DISCORD_BOT_ROLE", "handleInbound", "buildIdentify"]) {
      expect((main as Record<string, unknown>)[k]).toBeDefined();
    }
  });
});

// ---------------------------------------------------------------------------
// Gateway pure-function tests
// ---------------------------------------------------------------------------

describe("Gateway handleInbound — HELLO branch", () => {
  test("first connection: emits IDENTIFY when no prior session", () => {
    const state = createInitialState();
    const hello: GatewayPayload = { op: 10, d: { heartbeat_interval: 41250 }, s: null, t: null };
    const result = handleInbound(state, hello, INTENTS.GUILDS);
    expect(result.action).toBe("needs-credential");
    if (result.action === "needs-credential") {
      expect(result.payload.op).toBe(2); // IDENTIFY
      expect("token" in (result.payload.d as object)).toBe(false);
    }
  });

  test("reconnection: emits RESUME when session_id + lastSequence present", () => {
    const state = { ...createInitialState(), sessionId: "sess_001", lastSequence: 42 };
    const hello: GatewayPayload = { op: 10, d: { heartbeat_interval: 41250 }, s: null, t: null };
    const result = handleInbound(state, hello, INTENTS.GUILDS);
    expect(result.action).toBe("needs-credential");
    if (result.action === "needs-credential") {
      expect(result.payload.op).toBe(6); // RESUME
      expect("token" in (result.payload.d as object)).toBe(false);
    }
  });
});

describe("Gateway handleInbound — edge decisions", () => {
  test("session_id without a sequence number falls back to IDENTIFY", () => {
    const state = { ...createInitialState(), sessionId: "sess_001", lastSequence: null };
    const hello: GatewayPayload = { op: 10, d: { heartbeat_interval: 41250 }, s: null, t: null };
    const result = handleInbound(state, hello, INTENTS.GUILDS);
    expect(result.action).toBe("needs-credential");
    if (result.action === "needs-credential") expect(result.payload.op).toBe(2);
  });

  test("INVALID_SESSION is resumable only when d is exactly true", () => {
    for (const d of [null, "true", 1, undefined]) {
      const result = handleInbound(createInitialState(), { op: 9, d, s: null, t: null }, INTENTS.GUILDS);
      expect(result.action).toBe("reconnect");
      if (result.action === "reconnect") expect(result.useResume).toBe(false);
    }
  });
});

describe("Gateway handleInbound — DISPATCH branch", () => {
  test("emits dispatch-event for MESSAGE_CREATE", () => {
    const state = createInitialState();
    const msg: GatewayPayload = {
      op: 0,
      d: { id: "msg_001", channel_id: "ch_001", content: "hi" },
      s: 5,
      t: "MESSAGE_CREATE",
    };
    const result = handleInbound(state, msg, INTENTS.GUILDS);
    expect(result.action).toBe("dispatch-event");
    if (result.action === "dispatch-event") {
      expect(result.eventType).toBe("MESSAGE_CREATE");
    }
  });
});

describe("Gateway handleInbound — RECONNECT + INVALID_SESSION branches", () => {
  test("RECONNECT (opcode 7): emits reconnect with useResume=true", () => {
    const state = createInitialState();
    const reconnect: GatewayPayload = { op: 7, d: null, s: null, t: null };
    const result = handleInbound(state, reconnect, INTENTS.GUILDS);
    expect(result.action).toBe("reconnect");
    if (result.action === "reconnect") expect(result.useResume).toBe(true);
  });

  test("INVALID_SESSION (opcode 9) with d=true: useResume=true", () => {
    const state = createInitialState();
    const invalid: GatewayPayload = { op: 9, d: true, s: null, t: null };
    const result = handleInbound(state, invalid, INTENTS.GUILDS);
    expect(result.action).toBe("reconnect");
    if (result.action === "reconnect") expect(result.useResume).toBe(true);
  });

  test("INVALID_SESSION with d=false: useResume=false (fresh IDENTIFY)", () => {
    const state = createInitialState();
    const invalid: GatewayPayload = { op: 9, d: false, s: null, t: null };
    const result = handleInbound(state, invalid, INTENTS.GUILDS);
    expect(result.action).toBe("reconnect");
    if (result.action === "reconnect") expect(result.useResume).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// applyResultToState — state mutation
// ---------------------------------------------------------------------------

describe("Gateway applyResultToState", () => {
  test("DISPATCH event updates lastSequence", () => {
    const state = createInitialState();
    const dispatch: GatewayPayload = { op: 0, d: {}, s: 42, t: "MESSAGE_CREATE" };
    const result = handleInbound(state, dispatch, INTENTS.GUILDS);
    const next = applyResultToState(state, dispatch, result);
    expect(next.lastSequence).toBe(42);
  });

  test("READY dispatch captures session_id + resume_gateway_url + status='ready'", () => {
    const state = createInitialState();
    const ready: GatewayPayload = {
      op: 0,
      d: {
        session_id: "sess_xyz",
        resume_gateway_url: "wss://gateway.discord.gg/?v=10",
        user: { id: "bot_1", username: "K9O Bot" },
      },
      s: 1,
      t: "READY",
    };
    const result = handleInbound(state, ready, INTENTS.GUILDS);
    const next = applyResultToState(state, ready, result);
    expect(next.sessionId).toBe("sess_xyz");
    expect(next.resumeGatewayUrl).toBe("wss://gateway.discord.gg/?v=10");
    expect(next.status).toBe("ready");
  });

  test("HELLO captures heartbeat interval", () => {
    const state = createInitialState();
    const hello: GatewayPayload = { op: 10, d: { heartbeat_interval: 41250 }, s: null, t: null };
    const result = handleInbound(state, hello, INTENTS.GUILDS);
    const next = applyResultToState(state, hello, result);
    expect(next.heartbeatIntervalMs).toBe(41250);
  });

  test("HEARTBEAT_ACK updates lastHeartbeatAckAt", () => {
    const state = createInitialState();
    const ack: GatewayPayload = { op: 11, d: null, s: null, t: null };
    const result = handleInbound(state, ack, INTENTS.GUILDS);
    const fixedNow = 1715000000000;
    const next = applyResultToState(state, ack, result, fixedNow);
    expect(next.lastHeartbeatAckAt).toBe(fixedNow);
  });

  test("reconnect with useResume=false clears sessionId + lastSequence", () => {
    const state = { ...createInitialState(), sessionId: "sess_old", lastSequence: 99 };
    const invalid: GatewayPayload = { op: 9, d: false, s: null, t: null };
    const result = handleInbound(state, invalid, INTENTS.GUILDS);
    const next = applyResultToState(state, invalid, result);
    expect(next.sessionId).toBeNull();
    expect(next.lastSequence).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Zombie detection
// ---------------------------------------------------------------------------

describe("Gateway isZombieConnection", () => {
  test("returns false when never received ack (state has no interval yet)", () => {
    expect(isZombieConnection(createInitialState())).toBe(false);
  });

  test("returns false when last ack is recent", () => {
    const now = 1715000000000;
    const state = { ...createInitialState(), heartbeatIntervalMs: 41250, lastHeartbeatAckAt: now - 30_000 };
    expect(isZombieConnection(state, now)).toBe(false);
  });

  test("returns true when last ack older than 2× interval", () => {
    const now = 1715000000000;
    const state = { ...createInitialState(), heartbeatIntervalMs: 41250, lastHeartbeatAckAt: now - 100_000 };
    expect(isZombieConnection(state, now)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Payload builders (take no token)
// ---------------------------------------------------------------------------

describe("Gateway payload builders", () => {
  test("buildIdentify carries intents + os identifier and NO token field", () => {
    const p = buildIdentify(INTENTS.GUILDS);
    expect(p.op).toBe(2);
    const d = p.d as { intents: number; properties: { os: string }; shard: number[] };
    expect(d.intents).toBe(INTENTS.GUILDS);
    expect(d.properties.os).toBe("wasm-k9o-sandbox");
    expect(d.shard).toEqual([0, 1]);
    expect(Object.keys(d).sort()).toEqual(["compress", "intents", "large_threshold", "properties", "shard"]);
    expect(buildIdentify.length).toBeLessThanOrEqual(2);
  });

  test("buildResume carries session_id + last sequence and NO token field", () => {
    const p = buildResume("sess_001", 42);
    expect(p.op).toBe(6);
    expect(p.d).toEqual({ session_id: "sess_001", seq: 42 });
  });

  test("buildHeartbeat with null sequence (first heartbeat)", () => {
    const p = buildHeartbeat(null);
    expect(p.op).toBe(1);
    expect(p.d).toBeNull();
  });

  test("buildHeartbeat with sequence", () => {
    const p = buildHeartbeat(99);
    expect(p.d).toBe(99);
  });
});

// ---------------------------------------------------------------------------
// Source text
// ---------------------------------------------------------------------------

describe("no vendor-credential custody in src", () => {
  const srcDir = join(import.meta.dir, "..", "src");
  const files = readdirSync(srcDir).filter((f) => f.endsWith(".ts"));

  test("src has files to check", () => {
    expect(files).toContain("outbound.ts");
    expect(files).toContain("gateway.ts");
  });

  test("no src file mentions kibo, client_secret, refresh_token, Authorization or process.env", () => {
    const offenders: string[] = [];
    for (const f of files) {
      const text = readFileSync(join(srcDir, f), "utf8");
      const needles = f === "route-sender.ts" ? [/kibo/i, /client_secret/i, /refresh_token/i, /process\.env/] : [/kibo/i, /client_secret/i, /refresh_token/i, /authorization/i, /process\.env/];
      for (const needle of needles) {
        if (needle.test(text)) offenders.push(`${f}: ${needle}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("no src file builds a scheme://host url or imports the extension client", () => {
    for (const f of files) {
      const text = readFileSync(join(srcDir, f), "utf8");
      // The route sender's origin check and the API origin constant are the only places a scheme appears.
      if (f === "route-sender.ts") continue;
      if (f === "background.ts") {
        // The sandbox entry builds the SDK client from an inert boot context and does no I/O; that loopback URL is its only scheme.
        expect(text.match(/(https?|wss?):\/\/[^"\s]*/g)).toEqual(["http://127.0.0.1:0"]);
        continue;
      }
      if (f === "handlers.ts") {
        expect(text.match(/(https?|wss?):\/\/[^"\s]*/g)).toEqual(["https://discord.com"]);
        continue;
      }
      expect(/(https?|wss?):\/\//.test(text)).toBe(false);
      expect(text).not.toContain("@k9o/extension-runtime");
    }
  });

  test("gateway.ts frame builders and decision function take no token parameter", () => {
    const text = readFileSync(join(srcDir, "gateway.ts"), "utf8");
    expect(/function build(Identify|Resume)\([^)]*token/.test(text)).toBe(false);
    expect(/function handleInbound\([^)]*token/s.test(text)).toBe(false);
    expect(/\bd:\s*\{[^}]*\btoken\b/.test(text)).toBe(false);
  });

  test("outbound.ts does not call fetch", () => {
    const text = readFileSync(join(srcDir, "outbound.ts"), "utf8");
    expect(/\bfetch\s*\(/.test(text)).toBe(false);
  });
});
