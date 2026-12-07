/**
 * The packaged sandbox function for discord: one invoke server serving every function in `handlers` (src/handlers.ts): the six
 * REST operations. `bun run build:function` bundles it to dist/function/background.js.
 *
 * The plugin token rides each frame, so each call builds its own route sender; the registry client is built from an inert boot
 * context and does no I/O. The bot token is bound to the `discord-bot` role by the platform, which places the bot credential on the
 * request itself; this code never holds it.
 */
import { createExtensionClient, dispatchContextFromFrame, startInvokeServer } from "@k9o/extension-runtime";
import { DISCORD_API_ORIGIN, DISCORD_API_PATH_PREFIX, handlers } from "./handlers.ts";
import { createRouteSender } from "./route-sender.ts";

const EXTENSION_SLUG = "discord";

const registry = createExtensionClient({
  context: { pluginToken: "boot-inert", baseUrl: "http://127.0.0.1:0", projectId: "boot", projectSlug: "boot" },
});

for (const name of Object.keys(handlers) as (keyof typeof handlers)[]) {
  registry.functions.handle(name, async (req) => {
    const ctx = dispatchContextFromFrame(req.context).client;
    const { baseUrl, projectSlug, pluginToken } = ctx;
    if (baseUrl === undefined || projectSlug === undefined || pluginToken === undefined) {
      throw new Error("dispatch context incomplete: the frame carries no baseUrl, projectSlug or pluginToken");
    }
    const sender = createRouteSender({ baseUrl, projectSlug, extensionSlug: ctx.extensionSlug ?? EXTENSION_SLUG, pluginToken }, DISCORD_API_ORIGIN, DISCORD_API_PATH_PREFIX);
    return handlers[name](req.payload, { sender });
  });
}

startInvokeServer(registry.functions, { bff: registry.bff, hooks: registry.hooks });
