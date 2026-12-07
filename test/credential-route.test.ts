import { describe, expect, test } from "bun:test";
import { manifest } from "../manifest.ts";
import { handlers } from "../src/handlers.ts";
import { createRouteSender } from "../src/route-sender.ts";
import type { AuthenticatedSender, SenderRequest } from "../src/outbound.ts";

const CRED = /authorization|api[-_]?key|token|secret|bearer|\bbot\s/i;

function fake(reply: { status: number; body: string }) {
  const seen: { role: string; request: SenderRequest }[] = [];
  const sender: AuthenticatedSender = {
    async send(role, request) {
      seen.push({ role, request });
      return { status: reply.status, headers: {}, body: reply.body };
    },
  };
  return { sender, seen };
}

describe("discord credential route", () => {
  test("requires pins the discord-bot role on the discord-bot issuer, exactly", () => {
    expect(manifest.requires).toEqual([
      { role: "discord-bot", issuer: "discord-bot", shape: "bearer", destination_hosts: ["discord.com"], destination_path_prefix: "/api/v10" },
    ]);
    expect(JSON.stringify(manifest.requires)).not.toContain("purpose");
  });

  test("the egress grant list is exactly one authenticated_send for discord-bot", () => {
    const egress = manifest.permissions.filter((p) => p.domain === "egress");
    expect(egress).toEqual([{ domain: "egress", action: "authenticated_send", qualifier: ["discord-bot"] }]);
  });

  test("the full permission list is exactly the one authenticated_send for discord-bot (no webhooks subscribe)", () => {
    expect(manifest.permissions).toEqual([{ domain: "egress", action: "authenticated_send", qualifier: ["discord-bot"] }]);
  });

  test("six sandbox functions, all on one entry point, one per handler", () => {
    const fns = manifest.surfaces.background_logic!.functions!;
    expect(fns.map((f) => f.name).sort()).toEqual(Object.keys(handlers).sort());
    expect(fns.every((f) => f.tier === "sandbox" && f.runtime === "bun" && f.entry_point === "src/background.ts")).toBe(true);
  });

  test("no request any handler makes carries a key in URL, header or body", async () => {
    const message = JSON.stringify({ id: "1", channel_id: "2", content: "hi", timestamp: "t" });
    const calls: [keyof typeof handlers, unknown, number, string][] = [
      ["send_message", { channelId: "123", content: "hello" }, 200, message],
      ["edit_message", { channelId: "123", messageId: "456", content: "edit" }, 200, message],
      ["delete_message", { channelId: "123", messageId: "456" }, 204, ""],
      ["create_thread", { channelId: "123", name: "t" }, 200, JSON.stringify({ id: "9", parent_id: "123", name: "t", type: 11 })],
      ["get_guild", { guildId: "77" }, 200, JSON.stringify({ id: "77", name: "g" })],
      ["get_channel", { channelId: "123" }, 200, JSON.stringify({ id: "123", type: 0 })],
    ];
    for (const [name, payload, status, body] of calls) {
      const { sender, seen } = fake({ status, body });
      await handlers[name](payload, { sender });
      expect(seen).toHaveLength(1);
      const { role, request } = seen[0]!;
      expect(role).toBe("discord-bot");
      expect(request.url.startsWith("/")).toBe(true);
      expect(request.url).not.toMatch(CRED);
      expect(request.url).not.toContain("://");
      for (const h of Object.keys(request.headers ?? {})) expect(h).not.toMatch(CRED);
      expect(Object.keys(request.headers ?? {}).map((h) => h.toLowerCase()).sort()).toEqual(
        request.body === undefined ? ["accept"] : ["accept", "content-type"].filter((h) => h !== "accept" || name !== "send_message"),
      );
      expect(request.body ?? "").not.toMatch(CRED);
    }
  });

  test("the route sender posts only method, url, headers, body to the platform route; the origin and version prefix are fixed", async () => {
    const posts: { url: string; init: { method: string; headers: Record<string, string>; body: string } }[] = [];
    const sender = createRouteSender(
      { baseUrl: "https://api.example.test", projectSlug: "p", extensionSlug: "discord", pluginToken: "plugin-token" },
      "https://discord.com",
      "/api/v10",
      async (url, init) => {
        posts.push({ url, init });
        return { ok: true, status: 200, text: async () => JSON.stringify({ data: { status: 200, headers: {}, body: "{}", bodyEncoding: "utf8" } }) };
      },
    );
    await handlers.get_channel({ channelId: "123" }, { sender });
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toBe("https://api.example.test/@p/extensions/discord/credentials/discord-bot/send");
    const sent = JSON.parse(posts[0]!.init.body);
    expect(Object.keys(sent).sort()).toEqual(["headers", "method", "url"]);
    expect(sent.url).toBe("https://discord.com/api/v10/channels/123");
    expect(JSON.stringify(sent)).not.toMatch(CRED);
  });

  test("the route sender refuses a target naming a host before any call", async () => {
    let called = false;
    const sender = createRouteSender({ baseUrl: "https://x.test", projectSlug: "p", extensionSlug: "discord", pluginToken: "t" }, "https://discord.com", "/api/v10", async () => {
      called = true;
      return { ok: true, status: 200, text: async () => "{}" };
    });
    await expect(sender.send("discord-bot", { method: "GET", url: "//evil.test/x" })).rejects.toThrow();
    await expect(sender.send("discord-bot", { method: "GET", url: "https://evil.test/x" })).rejects.toThrow();
    expect(called).toBe(false);
  });
});
