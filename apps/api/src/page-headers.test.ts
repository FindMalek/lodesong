import { expect, test } from "bun:test";
import { pageSecurityHeaders } from "./page-headers";

const CSP = "default-src 'self'";

test("nobody may frame the page unless FRAME_ANCESTORS lists who may", () => {
  const closed = pageSecurityHeaders(CSP, []);
  expect(closed["x-frame-options"]).toBe("DENY");
  expect(closed["content-security-policy"]).toBe(`${CSP}; frame-ancestors 'none'; report-uri /api/csp-report; report-to csp`);

  const open = pageSecurityHeaders(CSP, ["https://www.example.com", "https://*.preview.example.com"]);
  // X-Frame-Options can't list sites, and DENY would win over the CSP in older browsers.
  expect(open["x-frame-options"]).toBeUndefined();
  expect(open["content-security-policy"]).toBe(
    `${CSP}; frame-ancestors https://www.example.com https://*.preview.example.com; report-uri /api/csp-report; report-to csp`,
  );
});
