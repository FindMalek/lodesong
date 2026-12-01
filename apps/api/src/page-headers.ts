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
