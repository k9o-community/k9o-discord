# Discord

Posts to Discord and reads servers and channels over the Discord REST API, acting as your bot.

## Contents

1. [Quick start](#1-quick-start)
2. [What it does and does not do](#2-what-it-does-and-does-not-do)
3. [Requirements](#3-requirements)
4. [Install and configure](#4-install-and-configure)
5. [Troubleshooting](#5-troubleshooting)
6. [What it stores and where it sends data](#6-what-it-stores-and-where-it-sends-data)
7. [Limits](#7-limits)
8. [Placeholders](#8-placeholders)
9. [Where to go next](#9-where-to-go-next)

## 1. Quick start

Install the extension and bind its credential ([Install and configure](#4-install-and-configure)), then call it from server code.

Illustrative: shows the shape of the call. Replace the placeholders for your project.

```ts
import { createClient } from "@k9o/core";

const k9o = createClient({
  baseUrl: "<gateway-url>",
  apiKey: process.env.K9O_API_KEY,
  orgSlug: "<org-slug>",
  projectSlug: "<project-slug>",
});

const result = await k9o.extensions.get("discord").functions.sendMessage({
  channelId: "<channel-id>",
  content: "Hello from the platform.",
});
console.log(result);
```

Backend functions are called with the server SDK only. Values in angle brackets are listed in [Placeholders](#8-placeholders).

Each function has a Platform SDK sample (`.ts`) and a curl sample (`.sh`) in [snippets/illustrative/](snippets/illustrative/).

## 2. What it does and does not do

Each operation builds a REST request without any token and sends it through the platform's authenticated-send route. The platform places `Authorization: Bot <token>` on the request. The extension never holds or sees the bot token, and no operation puts a token in a path, query or body.

| Function | Discord call | Input |
|---|---|---|
| `send_message` | `POST /channels/{id}/messages` (supports embeds and `allowed_mentions`) | `channelId`, `content`; optional `tts`, `embeds`, `components`, `allowed_mentions` |
| `edit_message` | `PATCH /channels/{id}/messages/{id}` | `channelId`, `messageId`, and at least one of `content`, `embeds`, `tts`, `allowed_mentions` |
| `delete_message` | `DELETE /channels/{id}/messages/{id}` | `channelId`, `messageId` |
| `create_thread` | `POST /channels/{id}/threads` (public thread) | `channelId`, `name`; optional `autoArchiveDurationMinutes` |
| `get_guild` | `GET /guilds/{id}?with_counts=true` | `guildId` |
| `get_channel` | `GET /channels/{id}` | `channelId` |

It does not:

- Use the Discord Gateway WebSocket. Its identify and resume frames carry the token in the frame body, so it is not available inside the platform boundary, and the Gateway entry point refuses with `DISCORD_GATEWAY_UNSUPPORTED_CREDENTIAL_SHAPE`. Run a Gateway client outside the platform if you need inbound events.
- Receive any Discord events.

## 3. Requirements

- A credential role named `discord-bot` (shape `bearer`), bound to your bot token.
- The host `discord.com`, limited to the path prefix `/api/v10`.

## 4. Install and configure

1. Install the extension in your project.
2. Bind the `discord-bot` role to your bot token.

Settings: none.

Permissions: `egress authenticated_send` on the `discord-bot` role only.

## 5. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `DISCORD_VALIDATION_ERROR` | The payload is not a JSON object, or a field is missing or over its limit. | Correct the field named in the message. |
| `DISCORD_AUTH_FAILED` | Discord answered 401 or 403. | Check the bot token and the bot's permissions in the channel. |
| `DISCORD_NOT_FOUND` | Discord answered 404. | Check the channel, message or server id. |
| `DISCORD_RATE_LIMITED` | Discord answered 429. | Wait, then call again. |
| `DISCORD_API_ERROR` | Discord answered with another error status or an unexpected body. | Read the status in the details. |
| `DISCORD_CREDENTIAL_BROKER_UNAVAILABLE` | The platform's authenticated send did not complete, and no Discord response was received. The error details carry `platformStatus` and `platformCode`. | Check that the role is bound and that the request's host and path are inside the binding. |

## 6. What it stores and where it sends data

The extension declares no tables.

It sends the ids and message content you pass to `discord.com` under `/api/v10`, the one vendor host it calls.

## 7. Limits

- Message `content`: 2000 characters.
- `embeds` on `edit_message`: 10.
- Thread `name`: 1 to 100 characters.
- `autoArchiveDurationMinutes`: 60, 1440 (default), 4320 or 10080.
- Rate limits are Discord's.

## 8. Placeholders

| Placeholder | Stands for | Where to find it |
|---|---|---|
| <gateway-url> | Base URL of your platform API, scheme and host only | From the operator of your deployment |
| <org-slug> | Your organization's slug | Your organization settings |
| <project-slug> | The project the extension is installed in | Your project settings |
| <channel-id> | The id of the target channel | Discord, with developer mode on: copy the channel id |
| <message-id> | The id of a message in the channel | The result of sending a message, or Discord |
| <thread-name> | A name for the thread | Your application |
| <guild-id> | The id of a server (guild) | Discord, with developer mode on: copy the server id |
| `$K9O_BASE_URL` | Base URL of your platform API (curl samples) | From the operator of your deployment |
| `$K9O_PROJECT` | The slug of your project (curl samples) | Your project settings |
| `$K9O_API_KEY` | Your project API key, read from the environment | Your project settings |

## 9. Where to go next

- [Extension manifest](../manifest.ts): the functions, permissions and credential roles.
- [License](../LICENSE)
