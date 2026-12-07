import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { manifest } from "../manifest.ts";

const PKG = join(import.meta.dir, "..");
const openapi = readFileSync(join(PKG, "openapi.yaml"), "utf8");

describe("the spec states only what the package does", () => {
  test("openapi.yaml has no /webhook path, no webhook tag or webhook_receive operation, no webhook signature error", () => {
    expect(openapi).not.toMatch(/^\s*\/webhook\b/m);
    expect(openapi).not.toMatch(/webhook_receive|name: webhook|K9O_WEBHOOK_SIGNATURE_INVALID/);
  });

  test("the manifest description names no Gateway or WebSocket (and no slash commands or components it does not serve)", () => {
    expect(manifest.description).not.toMatch(/gateway|websocket|web socket|slash command|interactive component/i);
  });

  test("the openapi info and package.json descriptions name no Gateway or WebSocket", () => {
    const info = /^info:[\s\S]*?^servers:/m.exec(openapi)![0];
    expect(info).not.toMatch(/gateway|websocket/i);
    const pkg = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8")) as { description: string };
    expect(pkg.description).not.toMatch(/gateway|websocket/i);
  });

  test("the manifest functions are exactly the six REST operations", () => {
    const fns = (manifest.surfaces as { background_logic: { functions: { name: string }[] } }).background_logic.functions.map((f) => f.name);
    expect(fns).toEqual(["send_message", "edit_message", "delete_message", "create_thread", "get_guild", "get_channel"]);
  });

  test("openapi paths and methods map one-to-one onto the six manifest functions, with no extra path", () => {
    const fns = (manifest.surfaces as { background_logic: { functions: { name: string }[] } }).background_logic.functions.map((f) => f.name);
    const body = /^paths:\n([\s\S]*?)^components:/m.exec(openapi)![1]!;
    const entries: string[] = [];
    let path = "";
    for (const line of body.split("\n")) {
      const p = /^  (\/\S+):\s*$/.exec(line);
      if (p) path = p[1]!;
      const m = /^    (get|put|post|patch|delete|head|options):\s*$/.exec(line);
      if (m) entries.push(`${m[1]!.toUpperCase()} ${path}`);
    }
    expect(entries.sort()).toEqual(fns.map((f) => `POST /${f}`).sort());
    const ids = [...body.matchAll(/operationId: (\w+)/g)].map((m) => m[1]);
    expect(ids.sort()).toEqual([...fns].sort());
  });

  test("every operation's request fields are ones its handler reads, and every required field is one it needs", () => {
    const outbound = readFileSync(join(PKG, "src", "outbound.ts"), "utf8");
    const handlerSrc = readFileSync(join(PKG, "src", "handlers.ts"), "utf8");
    const typeFields = (t: string): string[] => {
      const b = new RegExp(`export type ${t} = \\{([\\s\\S]*?)\\};`).exec(outbound)![1]!;
      return [...b.matchAll(/(?:^|[{;\s])(\w+)\??:\s*[\w<>\[\]]/g)].map((m) => m[1]!);
    };
    const schemaProps = (name: string): string[] => {
      const blk = new RegExp(`^    ${name}:\\n([\\s\\S]*?)(?=^    \\w+:\\n|(?![\\s\\S]))`, "m").exec(openapi)![1]!;
      const props = /^      properties:\n([\s\S]*)/m.exec(blk)![1]!;
      return [...props.matchAll(/^        (\w+):/gm)].map((m) => m[1]!);
    };
    expect(schemaProps("SendMessageRequest").sort()).toEqual(typeFields("SendMessageOptions").sort());
    expect(schemaProps("EditMessageRequest").sort()).toEqual(typeFields("EditMessageOptions").sort());
    expect(schemaProps("DeleteMessageRequest").sort()).toEqual(typeFields("DeleteMessageOptions").sort());
    expect(schemaProps("CreateThreadRequest").sort()).toEqual(typeFields("CreateThreadOptions").sort());
    // get_guild and get_channel read one key each from the payload.
    expect(schemaProps("GetGuildRequest")).toEqual(["guildId"]);
    expect(schemaProps("GetChannelRequest")).toEqual(["channelId"]);
    expect(handlerSrc).toContain('["guildId"]');
    expect(handlerSrc).toContain('["channelId"]');
  });

  test("the manifest runtime_api still points at ./openapi.yaml", () => {
    expect((manifest.surfaces as { runtime_api: { spec: string } }).runtime_api.spec).toBe("./openapi.yaml");
  });
});
