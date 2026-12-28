import type { NextConfig } from 'next';
import { networkInterfaces } from 'node:os';

const apiInternalUrl = (process.env.API_INTERNAL_URL ?? 'http://localhost:4000').replace(/\/$/, '');
const publicApiOrigin = new URL(process.env.NEXT_PUBLIC_WS_URL ?? 'http://localhost:4000').origin;
const wsApiOrigin = publicApiOrigin.replace(/^http/, 'ws');
const isDev = process.env.NODE_ENV !== 'production';

function developmentHosts(): string[] {
  if (!isDev) return [];
  const hosts = (process.env.WEB_DEV_ORIGINS ?? '')
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean);
  try {
    for (const network of Object.values(networkInterfaces()))
      for (const address of network ?? [])
        if (!address.internal && address.family === 'IPv4') hosts.push(address.address);
  } catch {
    // Restricted environments can supply explicit hostnames using WEB_DEV_ORIGINS.
  }
  return [...new Set(hosts)];
}

const extraMediaOrigins = (process.env.KISSKH_MEDIA_ORIGINS ?? '')
  .split(',')
  .map((value) => value.trim())
  .filter((value) => {
    if (/^https:\/\/\*\.(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(value)) return true;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.origin === value && !url.username && !url.password;
    } catch {
      return false;
    }
  })
  .join(' ');

// Exact segment hosts observed in the verified Naruto and One Piece streams.
const verifiedAnimeSegmentOrigins =
  'https://hls10.newvideostream6.site https://hls09.newvideostream5.site';

const csp = [
  "default-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  // Next.js injects inline bootstrap scripts; dev mode additionally needs eval for HMR/React refresh.
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: https://image.tmdb.org ${publicApiOrigin}`,
  "font-src 'self' data:",
  `media-src 'self' blob: https://bcdnxw.hakunaymatata.com ${publicApiOrigin} ${verifiedAnimeSegmentOrigins} ${extraMediaOrigins}`,
  `connect-src 'self' ws: wss: ${publicApiOrigin} ${wsApiOrigin} ${verifiedAnimeSegmentOrigins} ${extraMediaOrigins}`,
  'frame-src https://www.youtube-nocookie.com https://video.blender.org https://archive.org https://vidsrc.sh https://kisskh.megaplay.su https://embed.su https://vidsrc.xyz https://autoembed.cc https://multiembed.mov',
  "worker-src 'self' blob:",
  "manifest-src 'self'",
].join('; ');

const securityHeaders = [
  { key: 'Content-Security-Policy', value: csp },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  {
    key: 'Permissions-Policy',
    value:
      'camera=(), microphone=(self), geolocation=(), payment=(), usb=(), fullscreen=(self "https://kisskh.megaplay.su" "https://vidsrc.sh"), picture-in-picture=(self "https://kisskh.megaplay.su" "https://vidsrc.sh"), autoplay=(self "https://kisskh.megaplay.su" "https://vidsrc.sh")',
  },
];

const nextConfig: NextConfig = {
  output: 'standalone',
  allowedDevOrigins: developmentHosts(),
  // Lets the E2E stack build into its own directory without disturbing `next dev`.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@jandi/shared'],
  images: {
    remotePatterns: [{ protocol: 'https', hostname: 'image.tmdb.org', pathname: '/t/p/**' }],
  },
  async rewrites() {
    return [{ source: '/api/v1/:path*', destination: `${apiInternalUrl}/api/v1/:path*` }];
  },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default nextConfig;
