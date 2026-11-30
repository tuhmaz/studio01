import type {NextConfig} from 'next';

const nextConfig: NextConfig = {
  eslint: {
    ignoreDuringBuilds: true,
  },
  transpilePackages: ['react-remove-scroll'],
  // Keine Server-Kennung im Antwort-Header.
  poweredByHeader: false,
};

export default nextConfig;
