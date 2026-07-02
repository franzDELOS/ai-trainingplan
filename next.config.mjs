/** @type {import('next').NextConfig} */
const nextConfig = {
  // fit-file-parser is CommonJS; keep it external to the server bundle.
  experimental: {
    serverComponentsExternalPackages: ['fit-file-parser'],
  },
};
export default nextConfig;
