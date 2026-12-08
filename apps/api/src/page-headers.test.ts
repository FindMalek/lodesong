import { expect, test } from "bun:test";
import { pageSecurityHeaders, withAnalytics } from "./page-headers";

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

test("Umami's script is added and allowed by the CSP only when it is set", () => {
  const html = `<head><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'sha256-x'; connect-src 'self'" /></head>`;
  expect(withAnalytics(html, null)).toBe(html);

  const page = withAnalytics(html, { url: "https://umami.example.com/stats", websiteId: "abc-123" });
  expect(page).toContain(
    `content="default-src 'self'; script-src 'self' 'sha256-x' https://umami.example.com; connect-src 'self' https://umami.example.com"`,
  );
  expect(page).toContain(`<script defer src="https://umami.example.com/stats/script.js" data-website-id="abc-123"`);
});
