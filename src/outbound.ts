/**
 * k9o-discord: outbound Discord REST operations behind the credential seam.
 *
 * No code in this file reads, stores, decrypts or forwards the bot token.
 * Every request is handed to an injected `AuthenticatedSender` which mirrors
 * the platform oracle verb `authenticated_send(role, request)`: the extension
 * builds the canonical request (method, path-relative url, non-secret
 * headers, body); the platform attaches the credential inside its own
 * boundary, sends the request to the destination the install's descriptor
 * binds (never one the extension names), and returns only the downstream
 * response.
 *
 * That verb is not extension-callable yet, so the production default
 * (`refusingSender`) refuses every call with
 * DISCORD_CREDENTIAL_BROKER_UNAVAILABLE. It performs no network I/O.
 *
 * Operations: sendMessage (POST /channels/{channelId}/messages).
 *
 * Ported from root B (src/discord.ts): editMessage, deleteMessage,
 * createThread, getGuild, getChannel, plus the full DiscordEmbed type and the
 * allowed_mentions payload on sendMessage. Root B's header names a sendEmbed
 * operation, but the code has none, so none is ported.
 */

import { DiscordErrorCode, ExtensionError } from "./error.ts";

// ---------------------------------------------------------------------------
// Seam
// ---------------------------------------------------------------------------

/** Credential role name the install descriptor binds for Discord bot calls. */
export const DISCORD_BOT_ROLE = "discord-bot";

export type SenderRequest = {
  method: string;
  /**
   * Path-relative request target (e.g. `/channels/123/messages`). The
   * destination host (and API version prefix) is bound by the install; a
   * sender must ignore any host.
   */
  url: string;
  headers?: Record<string, string>;
  body?: string;
};

export type SenderResponse = {
  status: number;
  headers: Record<string, string>;
  body: string;
};

/** Mirrors the oracle verb `authenticated_send(role, request)`. */
export interface AuthenticatedSender {
  send(role: string, request: SenderRequest): Promise<SenderResponse>;
}

/** Production default: refuses until the platform verb exists. */
export const refusingSender: AuthenticatedSender = {
  async send(): Promise<SenderResponse> {
    throw new ExtensionError(
      DiscordErrorCode.CREDENTIAL_BROKER_UNAVAILABLE,
      "Discord calls require the platform's authenticated-send verb, which is not available yet. " +
        "No request was made.",
    );
  },
};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type SendMessageOptions = {
  channelId: string;
  content: string;
  tts?: boolean;
  embeds?: DiscordEmbed[];
  components?: Array<Record<string, unknown>>;
  allowed_mentions?: AllowedMentions;
};

export type DiscordEmbed = {
  title?: string;
  description?: string;
  url?: string;
  color?: number;
  timestamp?: string; // ISO8601
  footer?: { text: string; icon_url?: string };
  thumbnail?: { url: string };
  image?: { url: string };
  author?: { name: string; url?: string; icon_url?: string };
  fields?: readonly { name: string; value: string; inline?: boolean }[];
};

/** Allowed mentions control object per Discord docs. */
export type AllowedMentions = {
  parse?: readonly ("roles" | "users" | "everyone")[];
  roles?: readonly string[];
  users?: readonly string[];
};

export type DiscordThread = {
  id: string;
  guild_id?: string;
  parent_id: string;
  name: string;
  type: number;
};

export type DiscordGuild = {
  id: string;
  name: string;
  icon?: string;
  member_count?: number;
};

export type DiscordChannel = {
  id: string;
  type: number;
  guild_id?: string;
  name?: string;
  topic?: string;
};

export type Message = {
  id: string;
  channel_id: string;
  content: string;
  timestamp: string;
  author?: { id: string; username: string };
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function invalid(message: string): ExtensionError {
  return new ExtensionError(DiscordErrorCode.VALIDATION_ERROR, message);
}

function header(headers: Record<string, string> | undefined, name: string): string | undefined {
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(headers ?? {})) {
    if (k.toLowerCase() === want) return v;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// sendMessage
// ---------------------------------------------------------------------------

/**
 * sendMessage — POST /channels/{channelId}/messages.
 *
 * Validates the input, builds the request, and hands it to the sender. The
 * default sender refuses; no credential is held here.
 */
export async function sendMessage(
  opts: SendMessageOptions,
  sender: AuthenticatedSender = refusingSender,
): Promise<Message> {
  if (!opts.channelId) throw invalid("sendMessage requires channelId.");
  if (!opts.content && (!opts.embeds || opts.embeds.length === 0)) {
    throw invalid("sendMessage requires either content or at least one embed.");
  }
  if ((opts.content ?? "").length > 2000) {
    throw invalid("Discord message content limit is 2000 characters.");
  }

  const path = `/channels/${encodeURIComponent(opts.channelId)}/messages`;
  const res = await sender.send(DISCORD_BOT_ROLE, {
    method: "POST",
    url: path,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: opts.content,
      ...(opts.tts !== undefined ? { tts: opts.tts } : {}),
      ...(opts.embeds ? { embeds: opts.embeds } : {}),
      ...(opts.components ? { components: opts.components } : {}),
      ...(opts.allowed_mentions ? { allowed_mentions: opts.allowed_mentions } : {}),
    }),
  });

  if (res.status < 200 || res.status >= 300) {
    const text = res.body ?? "(unreadable)";
    const message = `Discord API error ${res.status}: ${text}`;
    if (res.status === 401 || res.status === 403) {
      throw new ExtensionError(DiscordErrorCode.AUTH_FAILED, message, { status: res.status, path });
    }
    if (res.status === 429) {
      throw new ExtensionError(DiscordErrorCode.RATE_LIMITED, message, {
        status: res.status,
        path,
        retryAfter: header(res.headers, "retry-after") ?? null,
      });
    }
    throw new ExtensionError(DiscordErrorCode.API_ERROR, message, { status: res.status, path });
  }

  try {
    return JSON.parse(res.body) as Message;
  } catch {
    throw new ExtensionError(
      DiscordErrorCode.API_ERROR,
      `Discord returned a non-JSON response at POST ${path}`,
      { status: res.status, path },
    );
  }
}

// ---------------------------------------------------------------------------
// Ported from root B: editMessage, deleteMessage, createThread, getGuild,
// getChannel
// ---------------------------------------------------------------------------

/** Discord snowflake ids are decimal digit strings (at most 20 digits). */
const SNOWFLAKE = /^[0-9]{1,20}$/;

function snowflake(value: unknown, name: string): string {
  if (typeof value !== "string" || !SNOWFLAKE.test(value)) {
    throw invalid(`${name} must be a Discord snowflake (digits only).`);
  }
  return value;
}

const MENTION_PARSE = new Set(["roles", "users", "everyone"]);

function allowedMentions(value: unknown): AllowedMentions {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw invalid("allowed_mentions must be an object.");
  }
  const m = value as Record<string, unknown>;
  const out: { parse?: ("roles" | "users" | "everyone")[]; roles?: string[]; users?: string[] } = {};
  if (m["parse"] !== undefined) {
    if (!Array.isArray(m["parse"]) || m["parse"].some((p) => typeof p !== "string" || !MENTION_PARSE.has(p))) {
      throw invalid("allowed_mentions.parse must contain only roles, users or everyone.");
    }
    out.parse = m["parse"] as ("roles" | "users" | "everyone")[];
  }
  for (const k of ["roles", "users"] as const) {
    if (m[k] !== undefined) {
      const list = m[k];
      if (!Array.isArray(list) || list.length > 100) {
        throw invalid(`allowed_mentions.${k} must be an array of at most 100 snowflakes.`);
      }
      out[k] = list.map((id) => snowflake(id, `allowed_mentions.${k}`));
    }
  }
  return out;
}

type Fail = { status: number; path: string; text: string; headers: Record<string, string> };

function failure(f: Fail): ExtensionError {
  const message = `Discord API error ${f.status}: ${f.text}`;
  const details = { status: f.status, path: f.path };
  if (f.status === 401 || f.status === 403) {
    return new ExtensionError(DiscordErrorCode.AUTH_FAILED, message, details);
  }
  if (f.status === 404) return new ExtensionError(DiscordErrorCode.NOT_FOUND, message, details);
  if (f.status === 429) {
    return new ExtensionError(DiscordErrorCode.RATE_LIMITED, message, {
      ...details,
      retryAfter: header(f.headers, "retry-after") ?? null,
    });
  }
  return new ExtensionError(DiscordErrorCode.API_ERROR, message, details);
}

/** Sends one request; throws a typed error for any non-2xx status. */
async function callDiscord(
  sender: AuthenticatedSender,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<SenderResponse> {
  const headers: Record<string, string> = { Accept: "application/json" };
  const request: SenderRequest = { method, url: path, headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    request.body = JSON.stringify(body);
  }
  const res = await sender.send(DISCORD_BOT_ROLE, request);
  if (res.status < 200 || res.status >= 300) {
    throw failure({
      status: res.status,
      path,
      text: (res.body ?? "(unreadable)").slice(0, 500),
      headers: res.headers,
    });
  }
  return res;
}

function jsonObject(res: SenderResponse, method: string, path: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    throw new ExtensionError(
      DiscordErrorCode.API_ERROR,
      `Discord returned a non-JSON response at ${method} ${path}`,
      { status: res.status, path },
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ExtensionError(DiscordErrorCode.API_ERROR, `Discord returned an unexpected body at ${method} ${path}`, {
      status: res.status,
      path,
    });
  }
  return parsed as Record<string, unknown>;
}

// ---- editMessage ----------------------------------------------------------

export type EditMessageOptions = {
  channelId: string;
  messageId: string;
  content?: string;
  embeds?: DiscordEmbed[];
  tts?: boolean;
  allowed_mentions?: AllowedMentions;
};

/** editMessage: PATCH /channels/{channelId}/messages/{messageId}. */
export async function editMessage(
  opts: EditMessageOptions,
  sender: AuthenticatedSender = refusingSender,
): Promise<Message> {
  const channelId = snowflake(opts.channelId, "channelId");
  const messageId = snowflake(opts.messageId, "messageId");
  const wire: Record<string, unknown> = {};
  if (opts.content !== undefined) {
    if (typeof opts.content !== "string") throw invalid("content must be a string.");
    if (opts.content.length > 2000) throw invalid("Discord message content limit is 2000 characters.");
    wire["content"] = opts.content;
  }
  if (opts.embeds !== undefined) {
    if (!Array.isArray(opts.embeds) || opts.embeds.length > 10) {
      throw invalid("embeds must be an array of at most 10 embeds.");
    }
    if (opts.embeds.some((e) => e === null || typeof e !== "object" || Array.isArray(e))) {
      throw invalid("Every embed must be an object.");
    }
    wire["embeds"] = opts.embeds;
  }
  if (opts.tts !== undefined) {
    if (typeof opts.tts !== "boolean") throw invalid("tts must be a boolean.");
    wire["tts"] = opts.tts;
  }
  if (opts.allowed_mentions !== undefined) wire["allowed_mentions"] = allowedMentions(opts.allowed_mentions);
  if (Object.keys(wire).length === 0) throw invalid("editMessage requires at least one field to change.");

  const path = `/channels/${channelId}/messages/${messageId}`;
  const res = await callDiscord(sender, "PATCH", path, wire);
  return jsonObject(res, "PATCH", path) as unknown as Message;
}

// ---- deleteMessage --------------------------------------------------------

export type DeleteMessageOptions = { channelId: string; messageId: string };

/** deleteMessage: DELETE /channels/{channelId}/messages/{messageId}. Success is 204. */
export async function deleteMessage(
  opts: DeleteMessageOptions,
  sender: AuthenticatedSender = refusingSender,
): Promise<void> {
  const channelId = snowflake(opts.channelId, "channelId");
  const messageId = snowflake(opts.messageId, "messageId");
  const path = `/channels/${channelId}/messages/${messageId}`;
  const res = await callDiscord(sender, "DELETE", path);
  if (res.status !== 204) {
    throw new ExtensionError(
      DiscordErrorCode.API_ERROR,
      `Discord returned ${res.status} instead of 204 at DELETE ${path}`,
      { status: res.status, path },
    );
  }
}

// ---- createThread ---------------------------------------------------------

export type AutoArchiveMinutes = 60 | 1440 | 4320 | 10080;

export type CreateThreadOptions = {
  channelId: string;
  name: string;
  autoArchiveDurationMinutes?: AutoArchiveMinutes;
};

const ARCHIVE_MINUTES = new Set([60, 1440, 4320, 10080]);

/** createThread: POST /channels/{channelId}/threads (public thread, type 11). */
export async function createThread(
  opts: CreateThreadOptions,
  sender: AuthenticatedSender = refusingSender,
): Promise<DiscordThread> {
  const channelId = snowflake(opts.channelId, "channelId");
  if (typeof opts.name !== "string" || opts.name.trim().length === 0 || opts.name.length > 100) {
    throw invalid("Thread name must be 1 to 100 characters.");
  }
  const minutes = opts.autoArchiveDurationMinutes ?? 1440;
  if (!ARCHIVE_MINUTES.has(minutes)) {
    throw invalid("autoArchiveDurationMinutes must be 60, 1440, 4320 or 10080.");
  }
  const path = `/channels/${channelId}/threads`;
  const res = await callDiscord(sender, "POST", path, {
    name: opts.name,
    auto_archive_duration: minutes,
    type: 11, // GUILD_PUBLIC_THREAD
  });
  return jsonObject(res, "POST", path) as unknown as DiscordThread;
}

// ---- getGuild -------------------------------------------------------------

/** getGuild: GET /guilds/{guildId}?with_counts=true. */
export async function getGuild(
  guildId: string,
  sender: AuthenticatedSender = refusingSender,
): Promise<DiscordGuild> {
  const id = snowflake(guildId, "guildId");
  const path = `/guilds/${id}?with_counts=true`;
  const res = await callDiscord(sender, "GET", path);
  return jsonObject(res, "GET", path) as unknown as DiscordGuild;
}

// ---- getChannel -----------------------------------------------------------

/** getChannel: GET /channels/{channelId}. */
export async function getChannel(
  channelId: string,
  sender: AuthenticatedSender = refusingSender,
): Promise<DiscordChannel> {
  const id = snowflake(channelId, "channelId");
  const path = `/channels/${id}`;
  const res = await callDiscord(sender, "GET", path);
  return jsonObject(res, "GET", path) as unknown as DiscordChannel;
}
