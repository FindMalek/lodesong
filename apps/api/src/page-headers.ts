const PAGE_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "reporting-endpoints": 'csp="/api/csp-report"',
  "permissions-policy": "camera=(), geolocation=(), payment=(), usb=(), microphone=(self)",
};

/**
 * Headers for the app's HTML. The page's CSP lives in a <meta> (so dev has it too); as a header it can also say who may
 * frame the page: nobody, unless the public demo lists the sites allowed to (`FRAME_ANCESTORS`).
 */
export function pageSecurityHeaders(csp: string | undefined, frameAncestors: readonly string[]): Record<string, string> {
  const framed = frameAncestors.length > 0;
  return {
    ...PAGE_HEADERS,
    ...(framed ? {} : { "x-frame-options": "DENY" }),
    ...(csp
      ? {
          "content-security-policy": `${csp}; frame-ancestors ${framed ? frameAncestors.join(" ") : "'none'"}; report-uri /api/csp-report; report-to csp`,
        }
      : {}),
  };
}

/** The page with Umami's script, and its origin allowed in the CSP for the script and its page view requests. */
export function withAnalytics(html: string, umami: { url: string; websiteId: string } | null): string {
  if (!umami) return html;
  const origin = new URL(umami.url).origin;
  const script = `<script defer src="${umami.url}/script.js" data-website-id="${umami.websiteId}" data-do-not-track="true" data-exclude-search="true" data-exclude-hash="true"></script>`;
  return html
    .replace(
      /(http-equiv="Content-Security-Policy"\s+content="[^"]*)"/,
      (_, csp: string) => `${csp.replace(/\b(script-src|connect-src)\b([^;]*)/g, `$1$2 ${origin}`)}"`,
    )
    .replace("</head>", () => `  ${script}\n  </head>`);
}
