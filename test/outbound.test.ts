import { describe, expect, test } from "bun:test";
import {
  sendMessage,
  editMessage,
  deleteMessage,
  createThread,
  getGuild,
  getChannel,
  refusingSender,
  DISCORD_BOT_ROLE,
  type AuthenticatedSender,
  type SenderRequest,
  type SenderResponse,
} from "../src/outbound.ts";
import { ExtensionError } from "../src/error.ts";

type Call = { role: string; request: SenderRequest };

function fakeSender(res: Partial<SenderResponse> = {}): { sender: AuthenticatedSender; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    sender: {
      async send(role, request) {
        calls.push({ role, request });
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({ id: "msg_001", channel_id: "ch_001", content: "hi", timestamp: "t" }),
          ...res,
        };
      },
    },
  };
}

async function code(p: Promise<unknown>): Promise<ExtensionError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ExtensionError);
    return e as ExtensionError;
  }
  throw new Error("expected rejection");
}

describe("sendMessage request shape", () => {
  test("POST /channels/{id}/messages, content-type only, no credential", async () => {
    const { sender, calls } = fakeSender();
    const out = await sendMessage({ channelId: "ch_001", content: "Hello!" }, sender);
    expect(out.id).toBe("msg_001");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.role).toBe(DISCORD_BOT_ROLE);
    expect(DISCORD_BOT_ROLE).toBe("discord-bot");
    const r = calls[0]!.request;
    expect(r.method).toBe("POST");
    expect(r.url).toBe("/channels/ch_001/messages");
    expect(r.url.includes("://")).toBe(false);
    expect(r.headers).toEqual({ "Content-Type": "application/json" });
    const names = Object.keys(r.headers!).map((h) => h.toLowerCase());
    expect(names).not.toContain("authorization");
    expect(JSON.parse(r.body!)).toEqual({ content: "Hello!" });
  });

  test("tts, embeds and components pass through; channel id is path-encoded", async () => {
    const { sender, calls } = fakeSender();
    const embeds = [{ title: "T", color: 1 }];
    const components = [{ type: 1 }];
    await sendMessage({ channelId: "a/b", content: "x", tts: false, embeds, components }, sender);
    expect(calls[0]!.request.url).toBe("/channels/a%2Fb/messages");
    expect(JSON.parse(calls[0]!.request.body!)).toEqual({ content: "x", tts: false, embeds, components });
  });

  test("embed-only message is allowed", async () => {
    const { sender, calls } = fakeSender();
    await sendMessage({ channelId: "c", content: "", embeds: [{ title: "T" }] }, sender);
    expect(calls).toHaveLength(1);
  });
});

describe("sendMessage validation (no call made)", () => {
  test("rejects bad input with legacy messages and DISCORD_VALIDATION_ERROR", async () => {
    const { sender, calls } = fakeSender();
    const cases: Array<[Parameters<typeof sendMessage>[0], string]> = [
      [{ channelId: "", content: "x" }, "channelId"],
      [{ channelId: "c", content: "" }, "either content or at least one embed"],
      [{ channelId: "c", content: "", embeds: [] }, "either content or at least one embed"],
      [{ channelId: "c", content: "x".repeat(2001) }, "2000 characters"],
    ];
    for (const [opts, msg] of cases) {
      const e = await code(sendMessage(opts, sender));
      expect(e.code).toBe("DISCORD_VALIDATION_ERROR");
      expect(e.message).toContain(msg);
    }
    expect(calls).toHaveLength(0);
  });

  test("2000 characters exactly is accepted", async () => {
    const { sender, calls } = fakeSender();
    await sendMessage({ channelId: "c", content: "x".repeat(2000) }, sender);
    expect(calls).toHaveLength(1);
  });
});

describe("sendMessage response and error mapping", () => {
  const run = (res: Partial<SenderResponse>) =>
    sendMessage({ channelId: "c", content: "x" }, fakeSender(res).sender);

  test("401/403 -> DISCORD_AUTH_FAILED keeping the legacy message shape", async () => {
    for (const status of [401, 403]) {
      const e = await code(run({ status, body: "nope" }));
      expect(e.code).toBe("DISCORD_AUTH_FAILED");
      expect(e.message).toBe(`Discord API error ${status}: nope`);
      expect(e.details?.["status"]).toBe(status);
    }
  });

  test("429 -> DISCORD_RATE_LIMITED with retry-after (case-insensitive)", async () => {
    const e = await code(run({ status: 429, headers: { "Retry-After": "3" }, body: "slow" }));
    expect(e.code).toBe("DISCORD_RATE_LIMITED");
    expect(e.details?.["retryAfter"]).toBe("3");
  });

  test("other non-2xx -> DISCORD_API_ERROR", async () => {
    for (const status of [199, 300, 404, 500]) {
      const e = await code(run({ status, body: "bad" }));
      expect(e.code).toBe("DISCORD_API_ERROR");
      expect(e.message).toBe(`Discord API error ${status}: bad`);
    }
  });

  test("non-JSON 2xx -> DISCORD_API_ERROR", async () => {
    expect((await code(run({ status: 200, body: "<html>" }))).code).toBe("DISCORD_API_ERROR");
  });
});

describe("refusingSender (production default)", () => {
  test("rejects with DISCORD_CREDENTIAL_BROKER_UNAVAILABLE and makes no fetch", async () => {
    const realFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response("{}");
    }) as unknown as typeof fetch;
    try {
      const direct = await code(
        refusingSender.send(DISCORD_BOT_ROLE, { method: "POST", url: "/channels/c/messages" }),
      );
      expect(direct.code).toBe("DISCORD_CREDENTIAL_BROKER_UNAVAILABLE");
      expect(direct.message).toContain("authenticated-send");

      const opts = { channelId: "c", content: "x" };
      expect((await code(sendMessage(opts, refusingSender))).code).toBe(
        "DISCORD_CREDENTIAL_BROKER_UNAVAILABLE",
      );
      expect((await code(sendMessage(opts))).code).toBe("DISCORD_CREDENTIAL_BROKER_UNAVAILABLE");
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

// ---------------------------------------------------------------------------
// Operations ported from root B
// ---------------------------------------------------------------------------

const CH = "123456789012345678";
const MSG = "223456789012345678";
const GLD = "323456789012345678";
const noAuth = (r: SenderRequest) => {
  const names = Object.keys(r.headers ?? {}).map((h) => h.toLowerCase());
  expect(names).not.toContain("authorization");
  expect(r.url.includes("://")).toBe(false);
};
const bodyOf = (b: unknown) => ({ body: JSON.stringify(b) });

describe("sendMessage extended types", () => {
  test("allowed_mentions and full embed shape pass into the body", async () => {
    const { sender, calls } = fakeSender();
    const embeds = [
      {
        title: "T",
        timestamp: "2026-01-01T00:00:00Z",
        footer: { text: "f" },
        thumbnail: { url: "u" },
        image: { url: "i" },
        author: { name: "a" },
        fields: [{ name: "n", value: "v", inline: true }],
      },
    ];
    const allowed_mentions = { parse: ["users" as const], roles: [MSG] };
    await sendMessage({ channelId: CH, content: "x", embeds, allowed_mentions }, sender);
    expect(JSON.parse(calls[0]!.request.body!)).toEqual({ content: "x", embeds, allowed_mentions });
  });
});

describe("editMessage", () => {
  test("PATCH path, headers, body, mapping", async () => {
    const { sender, calls } = fakeSender(bodyOf({ id: MSG, channel_id: CH, content: "new", timestamp: "t" }));
    const out = await editMessage(
      { channelId: CH, messageId: MSG, content: "new", embeds: [{ title: "E" }], allowed_mentions: { parse: [] } },
      sender,
    );
    expect(calls[0]!.role).toBe(DISCORD_BOT_ROLE);
    const r = calls[0]!.request;
    expect(r.method).toBe("PATCH");
    expect(r.url).toBe(`/channels/${CH}/messages/${MSG}`);
    expect(r.headers).toEqual({ Accept: "application/json", "Content-Type": "application/json" });
    noAuth(r);
    expect(JSON.parse(r.body!)).toEqual({
      content: "new",
      embeds: [{ title: "E" }],
      allowed_mentions: { parse: [] },
    });
    expect(out.content).toBe("new");
  });

  test("validation rejections make no call", async () => {
    const { sender, calls } = fakeSender(bodyOf({}));
    const base = { channelId: CH, messageId: MSG };
    const bad: Array<Parameters<typeof editMessage>[0]> = [
      { ...base, channelId: "ch_001", content: "x" },
      { ...base, channelId: `${CH}/..`, content: "x" },
      { ...base, messageId: "", content: "x" },
      { ...base, messageId: "12a", content: "x" },
      { ...base },
      { ...base, content: "x".repeat(2001) },
      { ...base, content: 5 as never },
      { ...base, embeds: new Array(11).fill({}) },
      { ...base, embeds: ["x" as never] },
      { ...base, tts: "yes" as never },
      { ...base, allowed_mentions: { parse: ["everyone", "bots" as never] } },
      { ...base, allowed_mentions: { users: ["abc"] } },
      { ...base, allowed_mentions: { roles: new Array(101).fill(MSG) } },
      { ...base, allowed_mentions: "none" as never },
    ];
    for (const o of bad) {
      expect((await code(editMessage(o, sender))).code).toBe("DISCORD_VALIDATION_ERROR");
    }
    expect(calls).toHaveLength(0);
  });

  test("2000 characters accepted; 404 -> NOT_FOUND; 403 -> AUTH_FAILED; 429; 500; non-JSON", async () => {
    const ok = fakeSender(bodyOf({ id: MSG }));
    await editMessage({ channelId: CH, messageId: MSG, content: "x".repeat(2000) }, ok.sender);
    expect(ok.calls).toHaveLength(1);
    const o = { channelId: CH, messageId: MSG, content: "x" };
    expect((await code(editMessage(o, fakeSender({ status: 404, body: "gone" }).sender))).code).toBe("DISCORD_NOT_FOUND");
    expect((await code(editMessage(o, fakeSender({ status: 403 }).sender))).code).toBe("DISCORD_AUTH_FAILED");
    const rl = await code(editMessage(o, fakeSender({ status: 429, headers: { "Retry-After": "2" } }).sender));
    expect(rl.code).toBe("DISCORD_RATE_LIMITED");
    expect(rl.details?.["retryAfter"]).toBe("2");
    expect((await code(editMessage(o, fakeSender({ status: 500 }).sender))).code).toBe("DISCORD_API_ERROR");
    expect((await code(editMessage(o, fakeSender({ body: "<x>" }).sender))).code).toBe("DISCORD_API_ERROR");
  });
});

describe("deleteMessage", () => {
  test("DELETE with no body, 204 resolves undefined", async () => {
    const { sender, calls } = fakeSender({ status: 204, body: "" });
    const out = await deleteMessage({ channelId: CH, messageId: MSG }, sender);
    expect(out).toBeUndefined();
    const r = calls[0]!.request;
    expect(r.method).toBe("DELETE");
    expect(r.url).toBe(`/channels/${CH}/messages/${MSG}`);
    expect(r.body).toBeUndefined();
    expect(r.headers).toEqual({ Accept: "application/json" });
    noAuth(r);
  });

  test("validation, 200 is not success, 404, 429", async () => {
    const { sender, calls } = fakeSender({ status: 204, body: "" });
    for (const o of [
      { channelId: "x", messageId: MSG },
      { channelId: CH, messageId: "1/2" },
      { channelId: "", messageId: MSG },
    ]) {
      expect((await code(deleteMessage(o, sender))).code).toBe("DISCORD_VALIDATION_ERROR");
    }
    expect(calls).toHaveLength(0);
    const o = { channelId: CH, messageId: MSG };
    expect((await code(deleteMessage(o, fakeSender({ status: 200, body: "{}" }).sender))).code).toBe("DISCORD_API_ERROR");
    expect((await code(deleteMessage(o, fakeSender({ status: 404 }).sender))).code).toBe("DISCORD_NOT_FOUND");
    expect((await code(deleteMessage(o, fakeSender({ status: 429 }).sender))).code).toBe("DISCORD_RATE_LIMITED");
  });
});

describe("createThread", () => {
  const THREAD = { id: "9", parent_id: CH, name: "t", type: 11 };
  test("POST body defaults to 1440 and type 11", async () => {
    const { sender, calls } = fakeSender({ status: 201, ...bodyOf(THREAD) });
    const out = await createThread({ channelId: CH, name: "t" }, sender);
    const r = calls[0]!.request;
    expect(r.method).toBe("POST");
    expect(r.url).toBe(`/channels/${CH}/threads`);
    noAuth(r);
    expect(JSON.parse(r.body!)).toEqual({ name: "t", auto_archive_duration: 1440, type: 11 });
    expect(out).toEqual(THREAD);
    const b = fakeSender({ status: 201, ...bodyOf(THREAD) });
    await createThread({ channelId: CH, name: "t", autoArchiveDurationMinutes: 60 }, b.sender);
    expect(JSON.parse(b.calls[0]!.request.body!).auto_archive_duration).toBe(60);
  });

  test("validation rejections", async () => {
    const { sender, calls } = fakeSender({ status: 201, ...bodyOf(THREAD) });
    for (const o of [
      { channelId: "bad", name: "t" },
      { channelId: CH, name: "" },
      { channelId: CH, name: "   " },
      { channelId: CH, name: "n".repeat(101) },
      { channelId: CH, name: "t", autoArchiveDurationMinutes: 30 as never },
    ]) {
      expect((await code(createThread(o, sender))).code).toBe("DISCORD_VALIDATION_ERROR");
    }
    expect(calls).toHaveLength(0);
    await createThread({ channelId: CH, name: "n".repeat(100) }, sender);
    expect(calls).toHaveLength(1);
  });

  test("403 and 404 mapping", async () => {
    const o = { channelId: CH, name: "t" };
    expect((await code(createThread(o, fakeSender({ status: 403 }).sender))).code).toBe("DISCORD_AUTH_FAILED");
    expect((await code(createThread(o, fakeSender({ status: 404 }).sender))).code).toBe("DISCORD_NOT_FOUND");
  });
});

describe("getGuild", () => {
  test("GET with with_counts=true and mapping", async () => {
    const guild = { id: GLD, name: "G", icon: "i", member_count: 5 };
    const { sender, calls } = fakeSender(bodyOf(guild));
    const out = await getGuild(GLD, sender);
    const r = calls[0]!.request;
    expect(r.method).toBe("GET");
    expect(r.url).toBe(`/guilds/${GLD}?with_counts=true`);
    expect(r.body).toBeUndefined();
    noAuth(r);
    expect(out).toEqual(guild);
  });
  test("validation, 404, 401, array body", async () => {
    const { sender, calls } = fakeSender(bodyOf({}));
    for (const id of ["", "g1", `${GLD}?x=1`, "1".repeat(21)]) {
      expect((await code(getGuild(id, sender))).code).toBe("DISCORD_VALIDATION_ERROR");
    }
    expect(calls).toHaveLength(0);
    expect((await code(getGuild(GLD, fakeSender({ status: 404 }).sender))).code).toBe("DISCORD_NOT_FOUND");
    expect((await code(getGuild(GLD, fakeSender({ status: 401 }).sender))).code).toBe("DISCORD_AUTH_FAILED");
    expect((await code(getGuild(GLD, fakeSender({ body: "[]" }).sender))).code).toBe("DISCORD_API_ERROR");
  });
});

describe("getChannel", () => {
  test("GET /channels/{id} and mapping", async () => {
    const ch = { id: CH, type: 0, guild_id: GLD, name: "general" };
    const { sender, calls } = fakeSender(bodyOf(ch));
    const out = await getChannel(CH, sender);
    const r = calls[0]!.request;
    expect(r.method).toBe("GET");
    expect(r.url).toBe(`/channels/${CH}`);
    expect(r.headers).toEqual({ Accept: "application/json" });
    noAuth(r);
    expect(out).toEqual(ch);
  });
  test("validation and statuses", async () => {
    const { sender, calls } = fakeSender(bodyOf({}));
    for (const id of ["", "../x", "ch_001"]) {
      expect((await code(getChannel(id, sender))).code).toBe("DISCORD_VALIDATION_ERROR");
    }
    expect(calls).toHaveLength(0);
    expect((await code(getChannel(CH, fakeSender({ status: 404 }).sender))).code).toBe("DISCORD_NOT_FOUND");
    expect((await code(getChannel(CH, fakeSender({ status: 429 }).sender))).code).toBe("DISCORD_RATE_LIMITED");
    expect((await code(getChannel(CH, fakeSender({ status: 502, body: "bg" }).sender))).code).toBe("DISCORD_API_ERROR");
    for (const status of [199, 300, 399]) {
      const e = await code(getChannel(CH, fakeSender({ status, body: "{}" }).sender));
      expect(e.code).toBe("DISCORD_API_ERROR");
      expect(e.details?.["status"]).toBe(status);
    }
  });
});

describe("ported operations: refusing default", () => {
  test("each rejects with the broker error, no fetch", async () => {
    const realFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response("{}");
    }) as unknown as typeof fetch;
    try {
      const all = [
        editMessage({ channelId: CH, messageId: MSG, content: "x" }),
        deleteMessage({ channelId: CH, messageId: MSG }),
        createThread({ channelId: CH, name: "t" }),
        getGuild(GLD),
        getChannel(CH),
        editMessage({ channelId: CH, messageId: MSG, content: "x" }, refusingSender),
      ];
      for (const p of all) {
        expect((await code(p)).code).toBe("DISCORD_CREDENTIAL_BROKER_UNAVAILABLE");
      }
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
