/**
 * k9o-discord — Discord bot connector.
 *
 * Pattern B sub-variant. REST operations (src/outbound.ts): sendMessage,
 * editMessage, deleteMessage, createThread, getGuild, getChannel.
 * Gateway protocol logic (src/gateway.ts): frame builders, inbound decision
 * function, sequence/resume state, zombie detection (all credential-free).
 *
 * This package holds NO vendor credential. Every REST call builds a canonical request without the bot
 * token and hands it to an AuthenticatedSender; in the deployed functions (src/background.ts) that is the route sender
 * (src/route-sender.ts), which asks the platform to send it with the credential bound to the role `discord-bot`. Install handling
 * is retired.
 *
 * CREDENTIAL: `requires` declares `discord-bot` (issuer `discord-bot`, shape `bearer`, host `discord.com`, path prefix `/api/v10`).
 * The issuer registry places `Authorization: Bot <token>` itself, so the extension never names that header. The webhook-URL token is
 * not used (Discord offers the Bot header), so no operation puts a token in a path, query or body.
 *
 * The Gateway WebSocket is NOT supported in-boundary: IDENTIFY/RESUME frames carry the token in the frame body and a streaming
 * transport is outside the platform sender's set, so the entry point (processGatewayEvent) refuses with
 * DISCORD_GATEWAY_UNSUPPORTED_CREDENTIAL_SHAPE. The Gateway belongs to a tenant-operated adapter or a remote proxy. The
 * `webhooks subscribe` grant (discord.* qualifiers) is removed: nothing served those events, so the only
 * permission is the `discord-bot` authenticated send.
 *
 * Sandbox functions (src/handlers.ts), one bundle (src/background.ts): send_message, edit_message, delete_message, create_thread,
 * get_guild, get_channel.
 *
 * Ported from root B (src/discord.ts): editMessage (PATCH
 * /channels/{id}/messages/{mid}), deleteMessage (DELETE the same path),
 * createThread (POST /channels/{id}/threads), getGuild (GET
 * /guilds/{id}?with_counts=true), getChannel (GET /channels/{id}), and the
 * full embed and allowed_mentions shapes on sendMessage. Root B names a
 * sendEmbed operation in its header but has no such code; none was ported.
 *
 * No `hooks` declared: the validator refuses hooks without
 * surfaces.runtime_api.function, which this package does not have. The
 * enable/purge handlers it used to name had no implementation in src/.
 *
 * No schema and no tables: nothing is persisted. The raw event ledger and the gateway
 * sync-state tables were declared but never written, so they are removed.
 */

import type { Manifest } from "@k9o/extension-manifest";
import { MANIFEST_VERSION_V2_LAUNCH } from "@k9o/extension-manifest";

export const manifest: Manifest = {
  manifest_version: MANIFEST_VERSION_V2_LAUNCH,
  slug: "discord",
  name: "Discord",
  version: "1.0.0",
  publisher: {
    name: "Kilimanjaro",
    url: "https://kilimanjaro.dev"
  },
  description:
    "Discord bot integration over the REST API: send, edit and delete messages, create threads, and read guilds and channels, using the tenant's bot token, which the platform places on each request.",
  permissions: [
    { domain: "egress", action: "authenticated_send", qualifier: ["discord-bot"] },
  ],
  requires: [
    {
      role: "discord-bot",
      issuer: "discord-bot",
      shape: "bearer",
      destination_hosts: ["discord.com"],
      // The REST API only: the binding is held to the versioned API path.
      destination_path_prefix: "/api/v10",
    },
  ],
  surfaces: {
    console: null,
    runtime_api: { spec: "./openapi.yaml" },
    background_logic: {
      runtime_tier: "wasm",
      functions: [
        { name: "send_message", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Sends a message to a channel (POST /channels/{id}/messages) as the bot." },
        { name: "edit_message", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Edits one of the bot's messages (PATCH /channels/{id}/messages/{id})." },
        { name: "delete_message", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Deletes a message (DELETE /channels/{id}/messages/{id})." },
        { name: "create_thread", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Creates a public thread in a channel (POST /channels/{id}/threads)." },
        { name: "get_guild", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Reads a server (guild) with member counts (GET /guilds/{id})." },
        { name: "get_channel", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Reads a channel (GET /channels/{id})." },
      ],
    },
  },
  attribution: {
    built_by: "Kilimanjaro",
    function_category: "notification-messaging",
  },
};
