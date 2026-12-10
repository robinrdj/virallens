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
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${backendUrl}/api/:path*` }];
  },
};

export default nextConfig;
