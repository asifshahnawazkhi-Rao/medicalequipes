import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  env: {
    WA_FIXTURE_BUILD: process.env.CONTEXT === 'deploy-preview' &&
      process.env.REVIEW_ID === '8' &&
      process.env.BRANCH === 'feat/whatsapp-private-drafts' &&
      process.env.DEPLOY_PRIME_URL === 'https://deploy-preview-8--cheerful-gecko-6b7ca8.netlify.app' ? 'pr8' : 'off',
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
