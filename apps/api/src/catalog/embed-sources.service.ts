import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { AppConfig } from '../config/app-config';
import { PrismaService } from '../prisma/prisma.service';
import { InjectRedis } from '../redis/redis.module';
import type { Redis } from 'ioredis';
import { Errors } from '../common/errors';

export interface EmbedProvider {
  id: string;
  name: string;
  /** Template with `{tmdbId}` placeholder. */
  movieUrl: string;
  /** Template with `{tmdbId}`, `{season}`, `{episode}` placeholders. */
  tvUrl: string;
  /** Origin used in CSP frame-src. */
  origin: string;
  /** Optional info endpoint template for availability checks (`{tmdbId}` placeholder). */
  infoUrl?: string;
}

const DEFAULT_PROVIDERS: EmbedProvider[] = [
  {
    id: 'vidsrc',
    name: 'VidSrc',
    movieUrl: 'https://vidsrc.sh/embed/movie/{tmdbId}',
    tvUrl: 'https://vidsrc.sh/embed/tv/{tmdbId}/{season}/{episode}',
    origin: 'https://vidsrc.sh',
    infoUrl: 'https://vidsrc.sh/info/movie/{tmdbId}.json',
  },
  {
    id: 'embed-su',
    name: 'EmbedSU',
    movieUrl: 'https://embed.su/embed/movie/{tmdbId}',
    tvUrl: 'https://embed.su/embed/tv/{tmdbId}/{season}/{episode}',
    origin: 'https://embed.su',
  },
  {
    id: 'vidsrc-xyz',
    name: 'VidSrc Pro',
    movieUrl: 'https://vidsrc.xyz/embed/movie/{tmdbId}',
    tvUrl: 'https://vidsrc.xyz/embed/tv/{tmdbId}/{season}/{episode}',
    origin: 'https://vidsrc.xyz',
  },
  {
    id: 'autoembed',
    name: 'AutoEmbed',
    movieUrl: 'https://autoembed.cc/embed/player.php?id={tmdbId}',
    tvUrl: 'https://autoembed.cc/embed/player.php?id={tmdbId}&s={season}&e={episode}',
    origin: 'https://autoembed.cc',
  },
  {
    id: 'multiembed',
    name: 'MultiEmbed',
    movieUrl: 'https://multiembed.mov/?video_id={tmdbId}&tmdb=1',
    tvUrl: 'https://multiembed.mov/?video_id={tmdbId}&tmdb=1&s={season}&e={episode}',
    origin: 'https://multiembed.mov',
  },
];

const providerSchema = z.array(
  z.object({
    id: z.string().min(1).max(40),
    name: z.string().min(1).max(60),
    movieUrl: z.string().min(1).max(300),
    tvUrl: z.string().min(1).max(300),
    origin: z.string().min(1).max(200),
    infoUrl: z.string().min(1).max(300).optional(),
  }),
);

export type EmbedSource = {
  provider: string;
  name: string;
  embedUrl: string;
  /** Whether the provider confirmed it has this title (`null` = not checked). */
  available: boolean | null;
};

@Injectable()
export class EmbedSourcesService {
  private readonly logger = new Logger(EmbedSourcesService.name);
  private readonly providers: EmbedProvider[];

  constructor(
    private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    @InjectRedis() private readonly redis: Redis,
  ) {
    const json = this.config.env.EMBED_SOURCES_JSON;
    if (json) {
      try {
        this.providers = providerSchema.parse(JSON.parse(json));
        this.logger.log(`Loaded ${this.providers.length} embed provider(s) from EMBED_SOURCES_JSON`);
      } catch (error) {
        this.logger.warn(`Invalid EMBED_SOURCES_JSON, using defaults: ${(error as Error).message}`);
        this.providers = DEFAULT_PROVIDERS;
      }
    } else {
      this.providers = DEFAULT_PROVIDERS;
    }
  }

  get enabled() {
    return this.config.env.ENABLE_EMBED_SOURCES && this.providers.length > 0;
  }

  /** All configured embed provider origins (for CSP). */
  get origins(): string[] {
    return this.providers.map((p) => p.origin);
  }

  private buildUrl(template: string, vars: Record<string, string | number>): string {
    let url = template;
    for (const [key, value] of Object.entries(vars)) {
      url = url.replace(`{${key}}`, encodeURIComponent(String(value)));
    }
    return url;
  }

  /**
   * Check whether a single provider has this title.
   *
   * - Providers with an `infoUrl` get an API check (cached in Redis).
   * - Providers without one get a HEAD probe on the embed URL.
   * - Any network error or timeout = `null` (unknown).
   */
  private async checkAvailability(
    provider: EmbedProvider,
    embedUrl: string,
    tmdbId: number,
  ): Promise<boolean | null> {
    const cacheKey = `embed:avail:${provider.id}:${tmdbId}`;
    const cached = await this.redis.get(cacheKey).catch(() => null);
    if (cached === '1') return true;
    if (cached === '0') return false;

    try {
      if (provider.infoUrl) {
        // Info-API check (like VidSrc's /info/ endpoint).
        const url = this.buildUrl(provider.infoUrl, { tmdbId });
        const res = await fetch(url, {
          signal: AbortSignal.timeout(6000),
          redirect: 'follow',
          headers: { Accept: 'application/json' },
        });
        const available = res.ok;
        await this.redis
          .set(cacheKey, available ? '1' : '0', 'EX', available ? 300 : 60)
          .catch(() => {});
        return available;
      }

      // HEAD probe on the embed URL itself.
      const res = await fetch(embedUrl, {
        method: 'HEAD',
        signal: AbortSignal.timeout(6000),
        redirect: 'follow',
      });
      // 2xx/3xx = likely available; 404/410 = not available; anything else = unknown.
      if (res.ok) {
        await this.redis.set(cacheKey, '1', 'EX', 300).catch(() => {});
        return true;
      }
      if (res.status === 404 || res.status === 410) {
        await this.redis.set(cacheKey, '0', 'EX', 60).catch(() => {});
        return false;
      }
      return null;
    } catch {
      return null; // Network error — don't cache, don't exclude.
    }
  }

  async movieSources(movieId: string): Promise<EmbedSource[]> {
    if (!this.enabled)
      throw Errors.unavailable('EMBED_SOURCES_DISABLED', 'Embed sources are not enabled.');
    const movie = await this.prisma.movie.findUnique({
      where: { id: movieId },
      select: { tmdbId: true },
    });
    if (!movie) throw Errors.notFound('Movie');
    if (!movie.tmdbId) throw Errors.notFound('Movie source');

    const tmdbId = movie.tmdbId;
    const all = this.providers.map((p) => ({
      provider: p,
      embedUrl: this.buildUrl(p.movieUrl, { tmdbId }),
    }));

    // Check all providers concurrently.
    const results = await Promise.all(
      all.map(async ({ provider, embedUrl }) => {
        const available = await this.checkAvailability(provider, embedUrl, tmdbId);
        return { provider: provider.id, name: provider.name, embedUrl, available };
      }),
    );

    // Return only confirmed-available or unknown providers; exclude confirmed-missing.
    return results.filter((s) => s.available !== false);
  }

  async tvSources(
    tmdbId: number,
    season: number,
    episode: number,
  ): Promise<EmbedSource[]> {
    if (!this.enabled)
      throw Errors.unavailable('EMBED_SOURCES_DISABLED', 'Embed sources are not enabled.');

    const all = this.providers.map((p) => ({
      provider: p,
      embedUrl: this.buildUrl(p.tvUrl, { tmdbId, season, episode }),
    }));

    // TV availability: HEAD probe only (most info APIs are movie-only).
    const results = await Promise.all(
      all.map(async ({ provider, embedUrl }) => {
        const available = await this.checkAvailability(provider, embedUrl, tmdbId);
        return { provider: provider.id, name: provider.name, embedUrl, available };
      }),
    );

    return results.filter((s) => s.available !== false);
  }

  /** Flat list of provider info (no URLs — for the capabilities response). */
  providerList(): Array<{ id: string; name: string }> {
    return this.providers.map((p) => ({ id: p.id, name: p.name }));
  }
}
