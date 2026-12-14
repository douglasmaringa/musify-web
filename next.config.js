/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: false,
  // Built to plain files that the Python API serves, under the same base path.
  output: 'export',
  basePath: process.env.NEXT_PUBLIC_BASE || '',
  trailingSlash: true,
  images: { unoptimized: true },
};
module.exports = nextConfig;
