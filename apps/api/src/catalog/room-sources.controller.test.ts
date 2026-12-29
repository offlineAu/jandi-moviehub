import { describe, expect, it, vi } from 'vitest';
import { ExternalMediaResolver, RoomSourcesController } from './room-sources.controller';
import type { PrismaService } from '../prisma/prisma.service';
import type { TvMetadataService } from './tv.service';
import type { VidsrcService } from './vidsrc.service';
import { Errors } from '../common/errors';
const movieId = '00000000-0000-4000-8000-000000000001';
function setup() {
  const prisma = { movie: { findUnique: vi.fn(async () => ({ tmdbId: 155 })) } };
  const tv = { episode: vi.fn(async () => ({ episode: { number: 2 } })) };
  const vidsrc = { assertEnabled: vi.fn(), listed: vi.fn(async () => true), enabled: true };
  const kisskh = { assertEnabled: vi.fn(), resolveMovie: vi.fn(async () => ({})), enabled: true };
  const resolver = new ExternalMediaResolver(
    prisma as unknown as PrismaService,
    tv as unknown as TvMetadataService,
    vidsrc as unknown as VidsrcService,
    kisskh as never,
    {} as never,
  );
  return {
    prisma,
    tv,
    vidsrc,
    kisskh,
    resolver,
    controller: new RoomSourcesController(
      vidsrc as unknown as VidsrcService,
      resolver,
      {
        enabled: false,
      } as never,
      {} as never,
      {} as never,
      { enabled: false } as never,
      { enabled: false } as never,
    ),
  };
}
describe('room external media resolution', () => {
  it('derives movie identity from the database and validates episodes before querying the provider', async () => {
    const { resolver, vidsrc, tv } = setup();
    expect(await resolver.resolve({ provider: 'vidsrc', type: 'movie', movieId })).toEqual({
      provider: 'vidsrc',
      type: 'movie',
      movieId,
      tmdbId: 155,
    });
    expect(
      await resolver.resolve({ provider: 'vidsrc', type: 'tv', tvId: 1399, season: 1, episode: 2 }),
    ).toMatchObject({ tmdbId: 1399 });
    expect(tv.episode).toHaveBeenCalledWith(1399, 1, 2);
    expect(vidsrc.listed).toHaveBeenCalledTimes(2);
  });
  it('does not call external endpoints when disabled and distinguishes missing sources from outages', async () => {
    const { controller, resolver, vidsrc } = setup();
    vidsrc.assertEnabled.mockImplementationOnce(() => {
      throw new Error('disabled');
    });
    await expect(resolver.resolve({ provider: 'vidsrc', type: 'movie', movieId })).rejects.toThrow(
      'disabled',
    );
    expect(vidsrc.listed).not.toHaveBeenCalled();
    vidsrc.listed.mockResolvedValueOnce(false);
    expect(await controller.check({ movieId })).toEqual({
      listed: false,
      playbackConfirmed: false,
    });
    vidsrc.listed.mockRejectedValueOnce(new Error('upstream timeout'));
    await expect(controller.check({ movieId })).rejects.toThrow('upstream timeout');
    expect(await controller.check({ movieId })).toEqual({ listed: true, playbackConfirmed: false });
  });
  it('checks direct movie sources using the server-derived TMDB identity', async () => {
    const { controller, resolver, kisskh, vidsrc } = setup();
    expect(
      await resolver.resolve({ provider: 'kisskh-direct', type: 'movie', movieId }),
    ).toMatchObject({ tmdbId: 155 });
    expect(kisskh.resolveMovie).toHaveBeenCalledWith(155);
    expect(vidsrc.listed).not.toHaveBeenCalled();
    kisskh.resolveMovie.mockRejectedValueOnce(
      Errors.unavailable('KISSKH_DIRECT_NO_STREAM', 'No stream'),
    );
    expect(await controller.check({ movieId, provider: 'kisskh-direct' })).toEqual({
      listed: false,
      playbackConfirmed: false,
    });
    kisskh.resolveMovie.mockRejectedValueOnce(
      Errors.unavailable('KISSKH_DIRECT_UNAVAILABLE', 'Timeout'),
    );
    await expect(controller.check({ movieId, provider: 'kisskh-direct' })).rejects.toMatchObject({
      code: 'KISSKH_DIRECT_UNAVAILABLE',
    });
  });
});

it('validates a selected provider episode before resolving a direct stream', async () => {
  const series = {
    show: vi.fn(async () => ({ series: { episodes: [{ id: 225183, number: 1 }] } })),
  };
  const kisskh = {
    resolve: vi.fn(async () => ({
      url: 'https://media.example/test.m3u8',
      format: 'HLS',
      mimeType: 'application/vnd.apple.mpegurl',
    })),
    captions: vi.fn(async () => []),
  };
  const controller = new RoomSourcesController(
    {} as never,
    {} as never,
    kisskh as never,
    series as never,
    {} as never,
    { enabled: false } as never,
    { enabled: false } as never,
  );
  const query = { seriesId: 13801, episodeId: 225183, episode: 1 };
  expect(await controller.sourceEpisode(query)).toMatchObject({
    sources: [{ assetId: 'kisskh-direct:source:13801:225183', format: 'HLS' }],
  });
  expect(kisskh.resolve).toHaveBeenCalledWith(query);
  await expect(controller.sourceEpisode({ ...query, episodeId: 999 })).rejects.toMatchObject({
    code: 'KISSKH_INVALID_EPISODE',
  });
  expect(kisskh.resolve).toHaveBeenCalledTimes(1);
});
