/**
 * k9o-discord: there are no install or Gateway entry points.
 *
 * No extension holds a vendor credential, at install, at rest or at use. The
 * bot token is bound by the platform and attached to outbound REST calls inside
 * the platform boundary; that authenticated-send verb is not extension-callable
 * yet. Until it is, install refuses rather than store a secret, and the REST
 * operation in outbound.ts refuses for the same reason.
 *
 * The Gateway is a different problem: its IDENTIFY/RESUME frames carry the bot
 * token inside a WebSocket frame body, and a streaming transport is outside the
 * platform sender's set. `processGatewayEvent` therefore refuses with
 * DISCORD_GATEWAY_UNSUPPORTED_CREDENTIAL_SHAPE. The Gateway belongs to a
 * tenant-operated adapter or a remote proxy that owns the connection and the
 * token. The credential-free protocol logic (gateway.ts: frame builders,
 * inbound decision function, state updates, zombie detection) stays and is
 * re-exported for that adapter to use.
 */

import { DiscordErrorCode, ExtensionError } from "./error.ts";

// Gateway primitives (pure, hold no token), for tests and the adapter.
export {
  handleInbound,
  applyResultToState,
  isZombieConnection,
  createInitialState,
  INTENTS,
  OP,
  buildIdentify,
  buildResume,
  buildHeartbeat,
  type GatewayState,
  type GatewayPayload,
  type HandleResult,
  type WebSocketTransport,
} from "./gateway.ts";

// Outbound REST operation (behind the authenticated-send seam; refuses by default).
export {
  sendMessage,
  editMessage,
  deleteMessage,
  createThread,
  getGuild,
  getChannel,
  refusingSender,
  DISCORD_BOT_ROLE,
  type SendMessageOptions,
  type EditMessageOptions,
  type DeleteMessageOptions,
  type CreateThreadOptions,
  type DiscordEmbed,
  type AllowedMentions,
  type DiscordThread,
  type DiscordGuild,
  type DiscordChannel,
  type Message,
  type AuthenticatedSender,
  type SenderRequest,
  type SenderResponse,
} from "./outbound.ts";

import type { GatewayPayload, GatewayState, HandleResult } from "./gateway.ts";

/** Why every credential-handling entry point refuses. */
export const RETIRED_MESSAGE =
  "Discord install is retired until the platform's credential service is available. An extension may not hold a bot token, so the token is bound and attached by the platform, which does not offer authenticated send to extensions yet (ruling 2026-10-10).";

/** Why the Gateway entry points refuse. */
export const GATEWAY_UNSUPPORTED_MESSAGE =
  "The Discord Gateway needs the bot token inside its WebSocket IDENTIFY/RESUME frames, and a streaming transport is outside the platform's authenticated-send set. Run the Gateway in a tenant-operated adapter or a remote proxy that holds the token; this extension keeps only the credential-free frame builders and parsers.";

export type ProcessGatewayEventInput = {
  payload: GatewayPayload;
  state: GatewayState;
};

export type ProcessGatewayEventResult = {
  nextState: GatewayState;
  action: HandleResult;
};

/** Retired: refuses. See RETIRED_MESSAGE. */
export async function install(..._args: unknown[]): Promise<never> {
  throw new ExtensionError(DiscordErrorCode.CREDENTIAL_BROKER_UNAVAILABLE, RETIRED_MESSAGE);
}

/** Retired: nothing is held, so there is nothing to clear. */
export function uninstall(): void {}

/**
 * Retired: refuses with DISCORD_GATEWAY_UNSUPPORTED_CREDENTIAL_SHAPE. It used
 * to decrypt the bot token and place it in IDENTIFY/RESUME frames. Use
 * handleInbound / applyResultToState (pure) from the adapter that owns the
 * connection instead.
 */
export async function processGatewayEvent(..._args: unknown[]): Promise<never> {
  throw new ExtensionError(
    DiscordErrorCode.GATEWAY_UNSUPPORTED_CREDENTIAL_SHAPE,
    GATEWAY_UNSUPPORTED_MESSAGE,
  );
}
