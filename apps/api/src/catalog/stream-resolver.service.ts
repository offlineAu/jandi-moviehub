import { Injectable, Logger } from '@nestjs/common';
import { InjectRedis } from '../redis/redis.module';
import type { Redis } from 'ioredis';
import { AppConfig } from '../config/app-config';
import { PrismaService } from '../prisma/prisma.service';
import { Errors } from '../common/errors';

export interface ResolvedStream {
  provider: string;
  label: string;
  url: string;
  format: 'HLS' | 'MP4';
  mimeType: string;
}

interface ProviderResolver {
  id: string;
  name: string;
  resolveMovie(tmdbId: number): Promise<ResolvedStream | null>;
  resolveTv(tmdbId: number, season: number, episode: number): Promise<ResolvedStream | null>;
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function readBounded(response: Response, limit: number): Promise<string> {
  if (Number(response.headers.get('content-length') || 0) > limit || !response.body)
    throw new Error('Response too large');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > limit) throw new Error('Response too large');
      text += decoder.decode(part.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function extractM3U8(html: string): string | null {
  const patterns = [
    /["']([^"']*?\.m3u8(?:\?[^"']*)?)['"]/gi,
    /file\s*[:=]\s*["']([^"']+\.m3u8[^"']*)['"]/gi,
    /source\s*[:=]\s*["']([^"']+\.m3u8[^"']*)['"]/gi,
    /src\s*[:=]\s*["']([^"']+\.m3u8[^"']*)['"]/gi,
    /https?:\/\/[^\s"'<>]+\.m3u8(?:\?[^\s"'<>]*)*/gi,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (match) {
      const url = match[1] ?? match[0];
      try {
        const parsed = new URL(url);
        if (parsed.protocol === 'https:') return parsed.href;
      } catch {
        continue;
      }
    }
  }
  return null;
}

function extractMP4(html: string): string | null {
  const patterns = [
    /["']([^"']*?\.mp4(?:\?[^"']*)?)['"]/gi,
    /file\s*[:=]\s*["']([^"']+\.mp4[^"']*)['"]/gi,
    /source\s*[:=]\s*["']([^"']+\.mp4[^"']*)['"]/gi,
    /src\s*[:=]\s*["']([^"']+\.mp4[^"']*)['"]/gi,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (match) {
      const url = match[1] ?? match[0];
      try {
        const parsed = new URL(url);
        if (parsed.protocol === 'https:') return parsed.href;
      } catch {
        continue;
      }
    }
  }
  return null;
}

async function fetchPage(url: string, referer?: string): Promise<string | null> {
  try {
    const headers: Record<string, string> = {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    };
    if (referer) headers['Referer'] = referer;
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(10_000),
      redirect: 'follow',
    });
    if (!res.ok) return null;
    return readBounded(res, 512_000);
  } catch {
    return null;
  }
}

function makeVidSrcResolver(): ProviderResolver {
  async function resolve(embedUrl: string): Promise<ResolvedStream | null> {
    const html = await fetchPage(embedUrl);
    if (!html) return null;

    // VidSrc pages may contain API endpoint references or encoded source data.
    // Try to extract any direct stream URLs from the page or its inline scripts.
    const m3u8 = extractM3U8(html);
    if (m3u8)
      return {
        provider: 'vidsrc',
        label: 'VidSrc',
        url: m3u8,
        format: 'HLS',
        mimeType: 'application/vnd.apple.mpegurl',
      };

    const mp4 = extractMP4(html);
    if (mp4)
      return {
        provider: 'vidsrc',
        label: 'VidSrc',
        url: mp4,
        format: 'MP4',
        mimeType: 'video/mp4',
      };

    // Try to find and follow API calls embedded in the page scripts.
    const apiMatch = html.match(/["'](https?:\/\/[^"']*\/(?:api|source|ajax)[^"']*)['"]/i);
    if (apiMatch) {
      const apiHtml = await fetchPage(apiMatch[1]!, embedUrl);
      if (apiHtml) {
        const nested = extractM3U8(apiHtml) || extractMP4(apiHtml);
        if (nested) {
          const isHls = nested.includes('.m3u8');
          return {
            provider: 'vidsrc',
            label: 'VidSrc',
            url: nested,
            format: isHls ? 'HLS' : 'MP4',
            mimeType: isHls ? 'application/vnd.apple.mpegurl' : 'video/mp4',
          };
        }
      }
    }

    return null;
  }

  return {
    id: 'vidsrc',
    name: 'VidSrc',
    resolveMovie: (tmdbId) => resolve(`https://vidsrc.sh/embed/movie/${tmdbId}`),
    resolveTv: (tmdbId, season, episode) =>
      resolve(`https://vidsrc.sh/embed/tv/${tmdbId}/${season}/${episode}`),
  };
}

function makeEmbedSuResolver(): ProviderResolver {
  async function resolve(embedUrl: string): Promise<ResolvedStream | null> {
    const html = await fetchPage(embedUrl);
    if (!html) return null;

    const m3u8 = extractM3U8(html);
    if (m3u8)
      return {
        provider: 'embed-su',
        label: 'EmbedSU',
        url: m3u8,
        format: 'HLS',
        mimeType: 'application/vnd.apple.mpegurl',
      };

    const mp4 = extractMP4(html);
    if (mp4)
      return {
        provider: 'embed-su',
        label: 'EmbedSU',
        url: mp4,
        format: 'MP4',
        mimeType: 'video/mp4',
      };

    return null;
  }

  return {
    id: 'embed-su',
    name: 'EmbedSU',
    resolveMovie: (tmdbId) => resolve(`https://embed.su/embed/movie/${tmdbId}`),
    resolveTv: (tmdbId, season, episode) =>
      resolve(`https://embed.su/embed/tv/${tmdbId}/${season}/${episode}`),
  };
}

function makeVidSrcProResolver(): ProviderResolver {
  async function resolve(embedUrl: string): Promise<ResolvedStream | null> {
    const html = await fetchPage(embedUrl);
    if (!html) return null;

    const m3u8 = extractM3U8(html);
    if (m3u8)
      return {
        provider: 'vidsrc-xyz',
        label: 'VidSrc Pro',
        url: m3u8,
        format: 'HLS',
        mimeType: 'application/vnd.apple.mpegurl',
      };

    const mp4 = extractMP4(html);
    if (mp4)
      return {
        provider: 'vidsrc-xyz',
        label: 'VidSrc Pro',
        url: mp4,
        format: 'MP4',
        mimeType: 'video/mp4',
      };

    return null;
  }

  return {
    id: 'vidsrc-xyz',
    name: 'VidSrc Pro',
    resolveMovie: (tmdbId) => resolve(`https://vidsrc.xyz/embed/movie/${tmdbId}`),
    resolveTv: (tmdbId, season, episode) =>
      resolve(`https://vidsrc.xyz/embed/tv/${tmdbId}/${season}/${episode}`),
  };
}

function makeAutoEmbedResolver(): ProviderResolver {
  async function resolve(embedUrl: string): Promise<ResolvedStream | null> {
    const html = await fetchPage(embedUrl);
    if (!html) return null;

    const m3u8 = extractM3U8(html);
    if (m3u8)
      return {
        provider: 'autoembed',
        label: 'AutoEmbed',
        url: m3u8,
        format: 'HLS',
        mimeType: 'application/vnd.apple.mpegurl',
      };

    const mp4 = extractMP4(html);
    if (mp4)
      return {
        provider: 'autoembed',
        label: 'AutoEmbed',
        url: mp4,
        format: 'MP4',
        mimeType: 'video/mp4',
      };

    return null;
  }

  return {
    id: 'autoembed',
    name: 'AutoEmbed',
    resolveMovie: (tmdbId) =>
      resolve(`https://autoembed.cc/embed/player.php?id=${tmdbId}`),
    resolveTv: (tmdbId, season, episode) =>
      resolve(`https://autoembed.cc/embed/player.php?id=${tmdbId}&s=${season}&e=${episode}`),
  };
}

function makeMultiEmbedResolver(): ProviderResolver {
  async function resolve(embedUrl: string): Promise<ResolvedStream | null> {
    const html = await fetchPage(embedUrl);
    if (!html) return null;

    const m3u8 = extractM3U8(html);
    if (m3u8)
      return {
        provider: 'multiembed',
        label: 'MultiEmbed',
        url: m3u8,
        format: 'HLS',
        mimeType: 'application/vnd.apple.mpegurl',
      };

    const mp4 = extractMP4(html);
    if (mp4)
      return {
        provider: 'multiembed',
        label: 'MultiEmbed',
        url: mp4,
        format: 'MP4',
        mimeType: 'video/mp4',
      };

    return null;
  }

  return {
    id: 'multiembed',
    name: 'MultiEmbed',
    resolveMovie: (tmdbId) =>
      resolve(`https://multiembed.mov/?video_id=${tmdbId}&tmdb=1`),
    resolveTv: (tmdbId, season, episode) =>
      resolve(`https://multiembed.mov/?video_id=${tmdbId}&tmdb=1&s=${season}&e=${episode}`),
  };
}

@Injectable()
export class StreamResolverService {
  private readonly logger = new Logger(StreamResolverService.name);
  private readonly resolvers: ProviderResolver[];

  constructor(
    private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    @InjectRedis() private readonly redis: Redis,
  ) {
    this.resolvers = [
      makeVidSrcResolver(),
      makeEmbedSuResolver(),
      makeVidSrcProResolver(),
      makeAutoEmbedResolver(),
      makeMultiEmbedResolver(),
    ];
  }

  get enabled() {
    return this.config.env.ENABLE_EMBED_SOURCES;
  }

  async resolveMovie(movieId: string): Promise<ResolvedStream[]> {
    if (!this.enabled)
      throw Errors.unavailable('STREAM_RESOLVER_DISABLED', 'Stream resolution is not enabled.');

    const movie = await this.prisma.movie.findUnique({
      where: { id: movieId },
      select: { tmdbId: true },
    });
    if (!movie) throw Errors.notFound('Movie');
    if (!movie.tmdbId) throw Errors.notFound('Movie source');

    return this.resolveAll('movie', movie.tmdbId);
  }

  async resolveTv(
    tmdbId: number,
    season: number,
    episode: number,
  ): Promise<ResolvedStream[]> {
    if (!this.enabled)
      throw Errors.unavailable('STREAM_RESOLVER_DISABLED', 'Stream resolution is not enabled.');

    return this.resolveAll('tv', tmdbId, season, episode);
  }

  private async resolveAll(
    type: 'movie' | 'tv',
    tmdbId: number,
    season?: number,
    episode?: number,
  ): Promise<ResolvedStream[]> {
    const cacheKey = `resolve:${type}:${tmdbId}${type === 'tv' ? `:${season}:${episode}` : ''}`;

    // Check cache first (resolved URLs are short-lived: 180s).
    const cached = await this.redis.get(cacheKey).catch(() => null);
    if (cached) {
      try {
        return JSON.parse(cached) as ResolvedStream[];
      } catch {
        // Ignore corrupted cache.
      }
    }

    const started = Date.now();
    // Run all resolvers concurrently with individual timeouts.
    const results = await Promise.allSettled(
      this.resolvers.map(async (resolver) => {
        try {
          const stream =
            type === 'movie'
              ? await resolver.resolveMovie(tmdbId)
              : await resolver.resolveTv(tmdbId, season!, episode!);
          return stream;
        } catch (err) {
          this.logger.warn(`${resolver.id} resolver failed: ${(err as Error).message}`);
          return null;
        }
      }),
    );

    const resolved: ResolvedStream[] = [];
    for (const result of results) {
      if (result.status === 'fulfilled' && result.value) {
        resolved.push(result.value);
      }
    }

    this.logger.log(
      `Resolved ${resolved.length}/${this.resolvers.length} providers for ${type} ${tmdbId} in ${Date.now() - started}ms`,
    );

    // Cache results (even empty — avoids hammering providers).
    await this.redis
      .set(cacheKey, JSON.stringify(resolved), 'EX', resolved.length ? 180 : 30)
      .catch(() => {});

    return resolved;
  }
}
