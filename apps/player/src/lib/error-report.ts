import { getSetting } from "./settings";
import { HEADERS } from "./subsonic";
import { createTracedFetch } from "./trace";

const MAX_PER_SESSION = 20;
let sent = 0;

const plain = window.fetch.bind(window);
const tracing = createTracedFetch(plain, location.origin);
window.fetch = Object.assign(
  (input: Parameters<typeof fetch>[0], init?: RequestInit) => (getSetting("diagnostics") ? tracing.fetch : plain)(input, init),
  { preconnect: window.fetch.preconnect },
);

function send(message: string, stack?: string): void {
  if (!getSetting("diagnostics") || sent >= MAX_PER_SESSION || !message) return;
  sent++;
  const traceparent = tracing.traceparent();
  void fetch("/api/diagnostics", {
    method: "POST",
    headers: { ...HEADERS, "content-type": "application/json", ...(traceparent ? { traceparent } : {}) },
    body: JSON.stringify({ message, stack, page: location.pathname }),
    keepalive: true,
  }).catch(() => undefined);
}

/** Something that went wrong without throwing: the message names it (reports are grouped by it), the detail says what the player looked like. */
export function report(message: string, detail: Record<string, string | number | boolean | null>): void {
  send(message, JSON.stringify(detail));
}

window.addEventListener("error", (event) => send(event.message, event.error?.stack));
window.addEventListener("unhandledrejection", (event) => {
  const reason = event.reason;
  send(reason instanceof Error ? reason.message : String(reason), reason instanceof Error ? reason.stack : undefined);
});
