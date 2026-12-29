import type { NextConfig } from "next";

// BRANCH is Netlify's checkout ref, HEAD is the Git provider's source branch.
// Only compile fixed booleans into the bundle. No runtime request can set these.
const previewChecks = [
  process.env.CONTEXT === "deploy-preview",
  process.env.REVIEW_ID === "8",
  process.env.HEAD === "feat/whatsapp-private-drafts",
  process.env.DEPLOY_PRIME_URL === "https://deploy-preview-8--cheerful-gecko-6b7ca8.netlify.app",
  /^https:\/\/[a-f0-9]{24}--cheerful-gecko-6b7ca8\.netlify\.app$/.test(process.env.DEPLOY_URL ?? ""),
  process.env.NETLIFY === "true" && process.env.PULL_REQUEST === "true",
];
const nextConfig: NextConfig = {
  env: {
    PR8_CHECKS: previewChecks.map(Number).join(""),
    PR8_BUILD: previewChecks.every(Boolean) ? "preview8" : "disabled",
    PR8_REF: process.env.BRANCH === "feat/whatsapp-private-drafts" ? "source" :
      /^refs\/pull\/8\/(head|merge)$/.test(process.env.BRANCH ?? "") ? "pr8" : "other",
  },
  reactStrictMode: true,
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
          {
            key: "Service-Worker-Allowed",
            value: "/",
          },
        ],
      },
      {
        source: "/manifest.webmanifest",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=0, must-revalidate",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
