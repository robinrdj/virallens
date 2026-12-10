import type { NextConfig } from "next";

// The browser only ever talks to this Next.js app. Calls to /api/* are forwarded
// to the Express backend, so the session cookie stays first-party (same origin)
// and the backend needs no CORS setup.
const backendUrl = process.env.BACKEND_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  experimental: {
    // Next.js buffers proxied request bodies and cuts them off at 10MB by default,
    // which silently broke uploads over 10MB. Keep this above the backend's 25MB
    // limit so the backend's clear "file too large" error is what users see.
    proxyClientMaxBodySize: "30mb",
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${backendUrl}/api/:path*` }];
  },
};

export default nextConfig;
