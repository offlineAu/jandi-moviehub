import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { apiFetch } from '@/lib/api';
import type * as ApiModule from '@/lib/api';
import { TvPlayback } from './tv-playback';
vi.mock('@/components/player', () => ({ VideoPlayer: () => null }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof ApiModule>()),
  apiFetch: vi.fn(),
}));
beforeEach(() => {
  vi.mocked(apiFetch).mockReset();
});
it('shows unavailable instead of an iframe when an episode has no direct stream', async () => {
  vi.mocked(apiFetch).mockResolvedValue({ playable: false });
  const view = render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <TvPlayback
        id="1399"
        season="2"
        episode="1"
        title="Example"
        seriesTitle="Series"
        still={null}
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByText('No direct stream is available for this episode.')).toBeTruthy();
  expect(view.container.querySelector('iframe')).toBeNull();
});

it('resolves a matching series episode into the Jandi player', async () => {
  vi.mocked(apiFetch).mockImplementation(async (path) => {
    if (path.endsWith('/availability')) return { playable: false };
    if (path === '/room-sources/capabilities') return { kisskhDirectSync: true };
    if (path === '/external-series/search')
      return { items: [{ id: 13801, title: 'Lioness - Season 1' }] };
    if (path === '/external-series/13801')
      return {
        series: { id: 13801, title: 'Lioness - Season 1', episodes: [{ id: 225183, number: 1 }] },
      };
    if (path === '/room-sources/kisskh/source-episode')
      return { sources: [{ assetId: 'lioness', url: 'https://media.example/video.m3u8' }] };
    throw new Error(`Unexpected request ${path}`);
  });
  const view = render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <TvPlayback
        id="113962"
        season="1"
        episode="1"
        title="Episode"
        seriesTitle="Lioness"
        still={null}
      />
    </QueryClientProvider>,
  );
  await screen.findByText(/Selected/);
  await vi.waitFor(() =>
    expect(apiFetch).toHaveBeenCalledWith('/room-sources/kisskh/source-episode', {
      query: { seriesId: 13801, episodeId: 225183, episode: 1 },
    }),
  );
  expect(view.container.querySelector('iframe')).toBeNull();
});

it('uses the MovieBox direct stream for MobLand when no owned episode is linked', async () => {
  vi.mocked(apiFetch).mockImplementation(async (path) => {
    if (path.endsWith('/availability')) return { playable: false };
    if (path === '/room-sources/capabilities') return { kisskhDirectSync: true };
    if (path === '/moviebox/playback')
      return {
        audioLanguage: 'en',
        sources: [{ id: '480', resolution: 480, url: '/media/480' }],
        englishVtt: null,
      };
    throw new Error(`Unexpected request ${path}`);
  });
  const view = render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <TvPlayback
        id="247718"
        season="1"
        episode="1"
        title="Stick or Twist"
        seriesTitle="MobLand"
        still={null}
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByText(/Original English audio/)).toBeTruthy();
  expect(apiFetch).toHaveBeenCalledWith('/moviebox/playback', {
    query: { tvId: '247718', season: '1', episode: '1' },
  });
  expect(view.container.querySelector('iframe')).toBeNull();
});

it.each([
  { id: '103540', title: 'Percy Jackson and the Olympians' },
  { id: '4614', title: 'NCIS' },
])('uses the reviewed MovieBox series source for $title', async ({ id, title }) => {
  vi.mocked(apiFetch).mockImplementation(async (path) => {
    if (path.endsWith('/availability')) return { playable: false };
    if (path === '/room-sources/capabilities') return { kisskhDirectSync: true };
    if (path === '/moviebox/playback')
      return {
        audioLanguage: 'en',
        sources: [{ id: '360', resolution: 360, url: '/media/360' }],
        englishVtt: null,
      };
    throw new Error(`Unexpected request ${path}`);
  });
  const view = render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <TvPlayback
        id={id}
        season="1"
        episode="1"
        title="Episode 1"
        seriesTitle={title}
        still={null}
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByText(/Original English audio/)).toBeTruthy();
  expect(apiFetch).toHaveBeenCalledWith('/moviebox/playback', {
    query: { tvId: id, season: '1', episode: '1' },
  });
  expect(view.container.querySelector('iframe')).toBeNull();
});

it('lets viewers try an alternate direct source without switching episodes silently', async () => {
  vi.mocked(apiFetch).mockImplementation(async (path) => {
    if (path.endsWith('/availability')) return { playable: false };
    if (path === '/room-sources/capabilities') return { kisskhDirectSync: true };
    if (path === '/moviebox/playback')
      return {
        audioLanguage: 'en',
        sources: [{ id: '480', resolution: 480, url: '/media/480' }],
        englishVtt: null,
      };
    if (path === '/external-series/search')
      return { items: [{ id: 13801, title: 'MobLand Season 1' }] };
    if (path === '/external-series/13801')
      return {
        series: { id: 13801, title: 'MobLand Season 1', episodes: [{ id: 123, number: 1 }] },
      };
    if (path === '/room-sources/kisskh/source-episode')
      return { sources: [{ assetId: 'alternate', url: '/media/alternate.m3u8' }] };
    throw new Error(`Unexpected request ${path}`);
  });
  const view = render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <TvPlayback
        id="247718"
        season="1"
        episode="1"
        title="Episode"
        seriesTitle="MobLand"
        still={null}
      />
    </QueryClientProvider>,
  );
  await screen.findByText(/Original English audio/);
  expect(vi.mocked(apiFetch).mock.calls.some(([path]) => path === '/external-series/search')).toBe(
    false,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Try another source' }));
  await screen.findByText(/Selected/);
  await vi.waitFor(() =>
    expect(apiFetch).toHaveBeenCalledWith('/room-sources/kisskh/source-episode', {
      query: { seriesId: 13801, episodeId: 123, episode: 1 },
    }),
  );
  expect(view.container.querySelector('iframe')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Return to previous source' }));
  expect(await screen.findByText(/Original English audio/)).toBeTruthy();
});
