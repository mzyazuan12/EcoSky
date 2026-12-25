import type { NextConfig } from "next";

const config: NextConfig = {
  // The browser only ever talks to this server. It passes /api on to Flask.
  rewrites: async () => [{ source: "/api/:path*", destination: `${process.env.ECOSKY_API ?? "http://127.0.0.1:4000"}/api/:path*` }],
};

export default config;
