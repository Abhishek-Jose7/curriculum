/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "export",
  trailingSlash: true,
  ...(process.env.NODE_ENV === "production" && {
    env: { NEXT_PUBLIC_API_URL: "/api" },
  }),
  images: {
    unoptimized: true
  },
  poweredByHeader: false,
  eslint: {
    ignoreDuringBuilds: true
  },
};

module.exports = nextConfig;
