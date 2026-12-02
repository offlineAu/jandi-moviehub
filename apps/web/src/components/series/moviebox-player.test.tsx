import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MovieboxPlayer } from './moviebox-player';
import { apiFetch, ApiError } from '@/lib/api';
import type * as ApiModule from '@/lib/api';
import type { VideoPlayerProps } from '@/components/player';
const player = vi.hoisted(() => ({ props: null as VideoPlayerProps | null }));
vi.mock('@/components/player', () => ({
  VideoPlayer: (props: VideoPlayerProps) => {
    player.props = props;
    return <div data-testid="jandi-player" />;
  },
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof ApiModule>()),
  apiFetch: vi.fn(),
}));
beforeEach(() => vi.mocked(apiFetch).mockReset());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function mount(season = '2', episode = '1') {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MovieboxPlayer id="71446" season={season} episode={episode} />
    </QueryClientProvider>,
  );
}
it('passes every resolution and English captions to the Jandi player', async () => {
  const revoke = vi.fn();
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:captions'), revokeObjectURL: revoke }),
  );
  vi.mocked(apiFetch).mockResolvedValue({
    sources: [
      { id: '480', resolution: 480, url: '/media/480' },
      { id: '360', resolution: 360, url: '/media/360' },
    ],
    englishVtt: 'WEBVTT\n',
  });
  const view = mount();
  await screen.findByTestId('jandi-player');
  await waitFor(() => expect(player.props?.sources[0]?.captions[0]?.url).toBe('blob:captions'));
  expect(player.props?.sources.map((source) => [source.assetId, source.label, source.url])).toEqual(
    [
      ['moviebox:480', '480p', '/media/480'],
      ['moviebox:360', '360p', '/media/360'],
    ],
  );
  expect(player.props?.mode).toBe('solo');
  view.unmount();
  expect(revoke).toHaveBeenCalledWith('blob:captions');
});
it('requires an explicit source episode for the different season 1 cuts', async () => {
  vi.mocked(apiFetch).mockResolvedValue({
    sources: [{ id: '480', resolution: 480, url: '/media/480' }],
    englishVtt: null,
  });
  mount('1', '14');
  expect(screen.getByRole('status').textContent).toContain('Choose a MovieBox source episode');
  expect(apiFetch).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('MovieBox source part'), { target: { value: '2' } });
  fireEvent.change(screen.getByLabelText('MovieBox source episode'), { target: { value: '8' } });
  await screen.findByTestId('jandi-player');
  expect(apiFetch).toHaveBeenCalledWith('/moviebox/playback', {
    query: { tvId: '71446', season: '1', episode: '14', sourcePart: 2, sourceEpisode: 8 },
  });
});
it('explains a missing API route and supports retry', async () => {
  vi.mocked(apiFetch)
    .mockRejectedValueOnce(
      new ApiError({
        status: 404,
        code: 'HTTP_404',
        message: 'Cannot GET /api/v1/moviebox/playback',
      }),
    )
    .mockResolvedValueOnce({
      sources: [{ id: '480', resolution: 480, url: '/media/480' }],
      englishVtt: null,
    });
  mount();
  expect((await screen.findByRole('alert')).textContent).toContain('Restart the API');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByTestId('jandi-player');
  expect(screen.getByText(/English subtitles unavailable/)).toBeTruthy();
});

it('shows the original English audio label for MobLand', async () => {
  vi.mocked(apiFetch).mockResolvedValue({
    audioLanguage: 'en',
    sources: [{ id: '480', resolution: 480, url: '/media/480' }],
    englishVtt: null,
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MovieboxPlayer id="247718" season="1" episode="1" />
    </QueryClientProvider>,
  );
  await screen.findByTestId('jandi-player');
  expect(player.props?.title).toBe('Original English audio');
  expect(apiFetch).toHaveBeenCalledWith('/moviebox/playback', {
    query: { tvId: '247718', season: '1', episode: '1' },
  });
});
