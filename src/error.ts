/**
 * ExtensionError — typed error envelope per broadcast-011 Rule 2 cement.
 *
 * Extension-emitted errors carry a typed `<SLUG_SCREAMING>_*` code. Tests using
 * `.rejects.toThrow("<message>")` keep passing because ExtensionError extends
 * Error and preserves the original message.
 *
 *  - Extension errors use `<SLUG_SCREAMING_CASE>_*` prefix in code field
 *  - Gateway-substrate errors use `K9O_*` prefix (extension correctly doesn't emit those)
 */

export class ExtensionError extends Error {
  constructor(
    public readonly code: string,
    message?: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message ?? code);
    this.name = "ExtensionError";
  }
}

/** DISCORD_* codes emitted by src/. */
export const DiscordErrorCode = {
  VALIDATION_ERROR: "DISCORD_VALIDATION_ERROR",
  AUTH_FAILED: "DISCORD_AUTH_FAILED",
  NOT_FOUND: "DISCORD_NOT_FOUND",
  RATE_LIMITED: "DISCORD_RATE_LIMITED",
  API_ERROR: "DISCORD_API_ERROR",
  CREDENTIAL_BROKER_UNAVAILABLE: "DISCORD_CREDENTIAL_BROKER_UNAVAILABLE",
  /**
   * The Gateway is a persistent WebSocket whose IDENTIFY/RESUME frames carry
   * the bot token in the frame body. A streaming transport is outside the set
   * the platform's in-boundary sender covers, so this package refuses.
   */
  GATEWAY_UNSUPPORTED_CREDENTIAL_SHAPE: "DISCORD_GATEWAY_UNSUPPORTED_CREDENTIAL_SHAPE",
} as const;
