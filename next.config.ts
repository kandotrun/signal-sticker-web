import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  images: {
    remotePatterns: [
      {
        protocol: "http",
        hostname: "localhost",
        port: "8000",
      },
      {
        protocol: "http",
        hostname: "127.0.0.1",
        port: "8000",
      },
      {
        protocol: "http",
        hostname: "api",
        port: "8000",
      },
      {
        protocol: "https",
        hostname: "stickershop.line-scdn.net",
      },
    ],
  },
};

export default nextConfig;
