import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiFetch } from '@/lib/api';
import type * as ApiModule from '@/lib/api';
import { WatchView } from './watch-view';

const auth = vi.hoisted(() => ({ user: null as null | { id: string; isGuest: boolean } }));
const playbackState = vi.hoisted(() => ({ local: false }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/lib/queries/auth', () => ({ useMe: () => ({ data: auth.user, isLoading: false }) }));
vi.mock('@/components/player', () => ({
  VideoPlayer: ({
    onPlaybackErrorChange,
  }: {
    onPlaybackErrorChange: (failed: boolean) => void;
  }) => <button onClick={() => onPlaybackErrorChange(true)}>Simulate failed stream</button>,
}));
vi.mock('@/components/player/embed-player', () => ({
  EmbedPlayer: ({ sources }: { sources: Array<{ provider: string; name: string; embedUrl: string }> }) => (
    <div data-testid="embed-player">
      <iframe title="embed" src={sources[0]?.embedUrl} />
    </div>
  ),
}));
vi.mock('@/lib/queries/catalog', () => ({
  useMovie: () => ({ data: { title: 'Example', genres: [] } }),
  usePlayback: () =>
    playbackState.local
      ? { isError: false, isLoading: false, data: { sources: [{ url: 'https://owned.example/video.mp4' }] } }
      : {
          isError: true,
          isLoading: false,
          error: new ApiError({ status: 404, code: 'NOT_PLAYABLE', message: 'Not available' }),
        },
  useSeriesNavigation: () => ({}),
}));
vi.mock('@/lib/queries/library', () => ({
  useLibraryStatus: () => ({ isLoading: false }),
  saveProgress: vi.fn(),
}));
vi.mock('@/lib/queries/room-sources', () => ({
  useRoomSourceCapabilities: () => ({
    data: { kisskhDirectSync: true, playbackPipeline: false, embedSources: true, streamResolver: true },
    isLoading: false,
  }),
  useResolvedMovieSources: (_id: string, enabled: boolean) =>
    enabled
      ? { data: { sources: [] }, isLoading: false, isError: false, isFetched: true }
      : { data: undefined, isLoading: false, isError: false, isFetched: false },
  useEmbedMovieSources: (_id: string, enabled: boolean) =>
    enabled
      ? {
          data: {
            sources: [
              { provider: 'vidsrc', name: 'VidSrc', embedUrl: 'https://vidsrc.sh/embed/movie/123' },
            ],
          },
          isLoading: false,
        }
      : { data: undefined, isLoading: false },
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof ApiModule>()),
  apiFetch: vi.fn(),
}));
beforeEach(() => {
  auth.user = null;
  playbackState.local = false;
  vi.mocked(apiFetch).mockReset();
});
function mount() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <WatchView id="movie" />
    </QueryClientProvider>,
  );
}

it.each([false, true])(
  'keeps the Jandi player after a direct stream error (signed in: %s)',
  async (signedIn) => {
    auth.user = signedIn ? { id: 'user', isGuest: false } : null;
    playbackState.local = true;
    const view = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Simulate failed stream' }));
    expect(screen.getByRole('button', { name: 'Simulate failed stream' })).toBeTruthy();
    expect(view.container.querySelector('iframe')).toBeNull();
  },
);

it('falls through to embed sources when kisskh fails', async () => {
  // Local NOT_PLAYABLE + kisskh rejected = should show embed player.
  vi.mocked(apiFetch).mockRejectedValue(new Error('Resolver unavailable'));
  const view = mount();
  // The embed player should eventually appear (cascade: local → kisskh error → embed).
  expect(await screen.findByTestId('embed-player')).toBeTruthy();
  expect(view.container.querySelector('iframe')).toBeTruthy();
});

it('offers Try another source when local stream fails', async () => {
  playbackState.local = true;
  vi.mocked(apiFetch).mockResolvedValue({
    sources: [{ url: 'https://media.example/alternative.m3u8' }],
  });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Simulate failed stream' }));
  expect(await screen.findByRole('button', { name: 'Try another source' })).toBeTruthy();
});
