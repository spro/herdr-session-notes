import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  pi.on("session_start", async (_event, ctx) => {
    if (!process.env.HC_TERMINAL_ID || !ctx.sessionManager.getSessionFile()) return;
    await pi.exec("session-note", ["record", "pi", ctx.sessionManager.getSessionId()], { timeout: 3000 })
      .catch(() => {}); // Optional integration. Missing hc or session-note shouldn't block Pi.
  });
}
