import path from "node:path";
import type { NextConfig } from "next";

/** The Express API. Read when the app is built, so set it in the build settings. */
const apiOrigin = process.env.API_ORIGIN ?? "http://localhost:3000";

const config: NextConfig = {
  poweredByHeader: false,
  transpilePackages: ["@shortly/scale-lab"],
  turbopack: { root: path.join(__dirname, "..") },
  // The browser only talks to this site, so the login cookie is first-party
  // and no CORS setup is needed. Express still does all the work.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiOrigin}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: "/((?!api/).*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
        ],
      },
    ];
  },
};

export default config;
