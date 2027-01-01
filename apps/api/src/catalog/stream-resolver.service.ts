import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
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

const streamsSchema = z.object({
  streams: z
    .array(
      z.object({
        name: z.string().max(300).optional(),
        title: z.string().max(600).optional(),
        url: z.string().max(8192).optional(),
      }),
    )
    .max(200),
});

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

@Injectable()
export class StreamResolverService {
  private readonly logger = new Logger(StreamResolverService.name);

  constructor(
    private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    @InjectRedis() private readonly redis: Redis,
  ) {}

  get enabled() {
    return this.config.env.ENABLE_EMBED_SOURCES && !!this.resolverUrl;
  }

  private get resolverUrl(): string | undefined {
    return this.config.env.KISSKH_STREAM_RESOLVER_URL;
  }

  private get resolverFallbackUrl(): string | undefined {
    return this.config.env.KISSKH_STREAM_RESOLVER_FALLBACK_URL;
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

    return this.resolveAll('movie', `tmdb:${movie.tmdbId}`, `resolve:movie:${movie.tmdbId}`);
  }

  async resolveTv(
    tmdbId: number,
    season: number,
    episode: number,
  ): Promise<ResolvedStream[]> {
    if (!this.enabled)
      throw Errors.unavailable('STREAM_RESOLVER_DISABLED', 'Stream resolution is not enabled.');

    const id = `tmdb:${tmdbId}:${season}:${episode}`;
    return this.resolveAll('series', id, `resolve:tv:${tmdbId}:${season}:${episode}`);
  }

  private async resolveAll(
    type: 'movie' | 'series',
    stremioId: string,
    cacheKey: string,
  ): Promise<ResolvedStream[]> {
    const cached = await this.redis.get(cacheKey).catch(() => null);
    if (cached) {
      try {
        return JSON.parse(cached) as ResolvedStream[];
      } catch {
        // Ignore corrupted cache.
      }
    }

    const started = Date.now();
    const primary = this.resolverUrl!.replace(/\/$/, '');
    const fallback = this.resolverFallbackUrl?.replace(/\/$/, '');
    const bases = [...new Set([primary, fallback].filter((b): b is string => !!b))];

    const allStreams: ResolvedStream[] = [];
    const seen = new Set<string>();

    // Query all resolver bases concurrently.
    const results = await Promise.allSettled(
      bases.map((base) => this.fetchStreamsFrom(base, type, stremioId)),
    );

    for (const result of results) {
      if (result.status !== 'fulfilled') continue;
      for (const stream of result.value) {
        if (seen.has(stream.url)) continue;
        seen.add(stream.url);
        allStreams.push(stream);
      }
    }

    this.logger.log(
      `Resolved ${allStreams.length} stream(s) for ${type} ${stremioId} in ${Date.now() - started}ms`,
    );

    // Cache (even empty results to avoid hammering the resolver).
    await this.redis
      .set(cacheKey, JSON.stringify(allStreams), 'EX', allStreams.length ? 300 : 30)
      .catch(() => {});

    return allStreams;
  }

  private async fetchStreamsFrom(
    base: string,
    type: 'movie' | 'series',
    id: string,
  ): Promise<ResolvedStream[]> {
    const response = await fetch(
      `${base}/stream/${type}/${encodeURIComponent(id)}.json`,
      {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(85_000),
        redirect: 'error',
      },
    );
    if (!response.ok) throw new Error(`Resolver returned ${response.status}`);

    const body = await readBounded(response, 512_000);
    const parsed = streamsSchema.parse(JSON.parse(body));
    const streams: ResolvedStream[] = [];

    for (const stream of parsed.streams) {
      if (!stream.url) continue;
      try {
        const url = new URL(stream.url);
        if (url.protocol !== 'https:' || url.username || url.password) continue;
        const path = url.pathname.toLowerCase();
        const format = path.endsWith('.m3u8')
          ? 'HLS'
          : path.endsWith('.mp4')
            ? 'MP4'
            : null;
        if (!format) continue;

        // Derive a label from the stream name/title.
        const rawLabel = stream.name || stream.title || 'Stream';
        const label = rawLabel
          .replace(/\[.*?\]/g, '')
          .replace(/\n.*/s, '')
          .trim()
          .slice(0, 60) || 'Stream';

        // Derive a provider slug from the stream name.
        const provider = (stream.name || 'unknown')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 40) || 'unknown';

        streams.push({
          provider,
          label,
          url: url.href,
          format,
          mimeType: format === 'HLS' ? 'application/vnd.apple.mpegurl' : 'video/mp4',
        });
      } catch {
        // Ignore malformed URLs.
      }
    }

    return streams;
  }
}
