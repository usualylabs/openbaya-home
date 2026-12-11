// Worker entry. Only the default export lives here: workerd treats other exports as entrypoints.
import { handle, scheduled } from "./app";
import type { Env } from "./env";

export default {
  fetch: (request: Request, env: Env) => handle(request, env),
  scheduled: (controller, env, ctx) => ctx.waitUntil(scheduled(controller.cron, env)),
} satisfies ExportedHandler<Env>;
