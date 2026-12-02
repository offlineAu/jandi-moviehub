import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { apiFetch } from '@/lib/api';
import type * as ApiModule from '@/lib/api';
import { TvPlayback } from './tv-playback';
vi.mock('@/components/player', () => ({
  VideoPlayer: ({
    onPlaybackErrorChange,
  }: {
    onPlaybackErrorChange: (failed: boolean) => void;
  }) => <button onClick={() => onPlaybackErrorChange(true)}>Fail video</button>,
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof ApiModule>()),
  apiFetch: vi.fn(),
}));
it('offers retry instead of an embedded player after direct playback fails', async () => {
  vi.mocked(apiFetch).mockImplementation(async (path) => {
    if (path.endsWith('/availability')) return { playable: true, movieId: 'movie' };
    if (path.endsWith('/playback'))
      return { sources: [{ url: 'https://media.example/video.m3u8' }] };
    throw new Error(`Unexpected request: ${path}`);
  });
  const view = render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <TvPlayback
        id="1399"
        season="2"
        episode="3"
        title="Example"
        seriesTitle="Series"
        still={null}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Fail video' }));
  expect(await screen.findByText('The direct stream could not be played.')).toBeTruthy();
  expect(view.container.querySelector('iframe')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('button', { name: 'Fail video' })).toBeTruthy();
});
