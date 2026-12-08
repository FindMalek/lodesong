const dsn = process.env.NEXT_PUBLIC_GLITCHTIP_DSN;

// Loaded once the page is idle so the SDK never competes with the first paint.
if (dsn) {
  const start = () =>
    void import("@sentry/browser").then(({ init }) =>
      init({
        dsn,
        environment: process.env.NEXT_PUBLIC_OBS_ENVIRONMENT || "production",
        beforeSend(event) {
          if (event.request?.url) event.request.url = event.request.url.split(/[?#]/)[0];
          return event;
        },
      }),
    );
  if ("requestIdleCallback" in window) window.requestIdleCallback(start, { timeout: 4000 });
  else setTimeout(start, 2000);
}
