/**
 * The sandbox functions for discord: the six REST operations of src/outbound.ts, each taking its payload and the route sender
 * built for the call (src/background.ts). The bot token is placed by the platform from the `discord-bot` issuer; no handler
 * receives, reads or forwards it.
 *
 * The Gateway (WebSocket) is not served here: its IDENTIFY/RESUME frames carry the token in the frame body.
 */
import {
  createThread,
  deleteMessage,
  editMessage,
  getChannel,
  getGuild,
  sendMessage,
  type AuthenticatedSender,
  type CreateThreadOptions,
  type DeleteMessageOptions,
  type EditMessageOptions,
  type SendMessageOptions,
} from "./outbound.ts";
import { DiscordErrorCode, ExtensionError } from "./error.ts";

export type HandlerContext = { sender: AuthenticatedSender };

function object(payload: unknown): Record<string, unknown> {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new ExtensionError(DiscordErrorCode.VALIDATION_ERROR, "The payload must be a JSON object.");
  }
  return payload as Record<string, unknown>;
}

export const handlers = {
  send_message: (payload: unknown, ctx: HandlerContext) => sendMessage(object(payload) as unknown as SendMessageOptions, ctx.sender),
  edit_message: (payload: unknown, ctx: HandlerContext) => editMessage(object(payload) as unknown as EditMessageOptions, ctx.sender),
  delete_message: async (payload: unknown, ctx: HandlerContext) => {
    await deleteMessage(object(payload) as unknown as DeleteMessageOptions, ctx.sender);
    return { deleted: true };
  },
  create_thread: (payload: unknown, ctx: HandlerContext) => createThread(object(payload) as unknown as CreateThreadOptions, ctx.sender),
  get_guild: (payload: unknown, ctx: HandlerContext) => getGuild(object(payload)["guildId"] as string, ctx.sender),
  get_channel: (payload: unknown, ctx: HandlerContext) => getChannel(object(payload)["channelId"] as string, ctx.sender),
} as const;

export type HandlerName = keyof typeof handlers;

/** The API's fixed origin and version prefix. The binding is held to this host (manifest `destination_hosts`, `destination_path_prefix`). */
export const DISCORD_API_ORIGIN = "https://discord.com";
export const DISCORD_API_PATH_PREFIX = "/api/v10";
