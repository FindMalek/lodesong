import Script from "next/script";

const url = process.env.NEXT_PUBLIC_UMAMI_URL;
const websiteId = process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID;

export function Analytics() {
  if (!url || !websiteId) return null;
  return (
    <Script
      src={`${url.replace(/\/$/, "")}/script.js`}
      data-website-id={websiteId}
      data-exclude-search="true"
      strategy="afterInteractive"
    />
  );
}
