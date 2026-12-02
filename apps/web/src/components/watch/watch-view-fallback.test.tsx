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
vi.mock('@/lib/queries/catalog', () => ({
  useMovie: () => ({ data: { title: 'Example', genres: [] } }),
  usePlayback: () =>
    playbackState.local
      ? { isError: false, data: { sources: [{ url: 'https://owned.example/video.mp4' }] } }
      : {
          isError: true,
          error: new ApiError({ status: 404, code: 'NOT_PLAYABLE', message: 'Not available' }),
        },
  useSeriesNavigation: () => ({}),
}));
vi.mock('@/lib/queries/library', () => ({
  useLibraryStatus: () => ({ isLoading: false }),
  saveProgress: vi.fn(),
}));
vi.mock('@/lib/queries/room-sources', () => ({
  useRoomSourceCapabilities: () => ({ data: { kisskhDirectSync: true, playbackPipeline: false } }),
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
    vi.mocked(apiFetch).mockResolvedValue({
      sources: [{ url: 'https://media.example/video.m3u8' }],
    });
    const view = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Simulate failed stream' }));
    expect(screen.getByRole('button', { name: 'Simulate failed stream' })).toBeTruthy();
    expect(view.container.querySelector('iframe')).toBeNull();
    expect(vi.mocked(apiFetch).mock.calls.some(([path]) => path.includes('external-source'))).toBe(
      false,
    );
  },
);
it('shows an unavailable message when no direct source exists', async () => {
  vi.mocked(apiFetch).mockRejectedValue(new Error('No direct source'));
  const view = mount();
  expect(await screen.findByText('No direct stream available')).toBeTruthy();
  expect(view.container.querySelector('iframe')).toBeNull();
});

it('offers an alternative direct source after an owned stream fails', async () => {
  playbackState.local = true;
  vi.mocked(apiFetch).mockResolvedValue({
    sources: [{ url: 'https://media.example/alternative.m3u8' }],
  });
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Simulate failed stream' }));
  expect(vi.mocked(apiFetch).mock.calls.some(([path]) => path.includes('kisskh/movie'))).toBe(
    false,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Try another source' }));
  expect(await screen.findByRole('button', { name: 'Return to previous source' })).toBeTruthy();
  await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/room-sources/kisskh/movie/movie'));
  expect(await screen.findByRole('button', { name: 'Simulate failed stream' })).toBeTruthy();
  expect(view.container.querySelector('iframe')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Return to previous source' }));
  expect(await screen.findByRole('button', { name: 'Try another source' })).toBeTruthy();
});
