import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Pin the deploy identity at build time even when Functions omit build variables.
  env: {
    PR8_CHECKS: [
      process.env.CONTEXT==="deploy-preview", process.env.REVIEW_ID==="8",
      process.env.BRANCH==="feat/whatsapp-private-drafts",
      process.env.DEPLOY_PRIME_URL==="https://deploy-preview-8--cheerful-gecko-6b7ca8.netlify.app",
      /^https:\/\/[a-f0-9]{24}--cheerful-gecko-6b7ca8\.netlify\.app$/.test(process.env.DEPLOY_URL??""),
      process.env.URL==="https://www.medicalequipes.com"
    ].map(Number).join(""),
    PR8_BUILD: process.env.CONTEXT === "deploy-preview" &&
      process.env.REVIEW_ID === "8" &&
      process.env.BRANCH === "feat/whatsapp-private-drafts" &&
      process.env.DEPLOY_PRIME_URL?.replace(/\/$/,"") === "https://deploy-preview-8--cheerful-gecko-6b7ca8.netlify.app"
      ? "preview8" : "disabled",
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
