import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ExternalEpisodes } from './external-episodes';
import { apiFetch, ApiError } from '@/lib/api';
import type * as ApiModule from '@/lib/api';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof ApiModule>()),
  apiFetch: vi.fn(),
}));
describe('external episode lookup recovery', () => {
  it('requires a source choice for the recut first season instead of guessing episode 14', async () => {
    vi.mocked(apiFetch)
      .mockReset()
      .mockImplementation(async (path) => {
        if (path === '/external-series/search')
          return { items: [{ id: 2510, title: 'Money Heist - Season 1' }] };
        return {
          series: {
            id: 2510,
            title: 'Money Heist - Season 1',
            episodes: [{ id: 57281, number: 1 }],
          },
        };
      });
    const onPlayerChange = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ExternalEpisodes
          title="Money Heist"
          season={1}
          episode={14}
          requireSourceSelection
          onPlayerChange={onPlayerChange}
          onStatusChange={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const button = await screen.findByRole('button', { name: 'Episode 1' });
    expect(onPlayerChange).not.toHaveBeenCalledWith(expect.objectContaining({ id: 57281 }));
    fireEvent.click(button);
    await waitFor(() =>
      expect(onPlayerChange).toHaveBeenCalledWith({
        id: 57281,
        seriesId: 2510,
        episode: 1,
        title: 'Money Heist - Season 1 episode 1',
      }),
    );
  });
  it.each(['search', 'detail'])(
    'retries a failed %s lookup and selects the episode',
    async (stage) => {
      const failure = new ApiError({
        status: 503,
        code: 'EXTERNAL_SOURCE_UNAVAILABLE',
        message: 'The external series catalog is unavailable.',
      });
      const search = { items: [{ id: 2510, title: 'Money Heist - Season 1' }] };
      const detail = {
        series: { id: 2510, title: 'Money Heist - Season 1', episodes: [{ id: 57281, number: 1 }] },
      };
      const fetch = vi.mocked(apiFetch);
      fetch.mockReset();
      if (stage === 'search')
        fetch
          .mockRejectedValueOnce(failure)
          .mockResolvedValueOnce(search)
          .mockResolvedValueOnce(detail);
      else
        fetch
          .mockResolvedValueOnce(search)
          .mockRejectedValueOnce(failure)
          .mockResolvedValueOnce(detail);
      const onPlayerChange = vi.fn();
      render(
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <ExternalEpisodes
            title="Money Heist"
            season={1}
            episode={1}
            onPlayerChange={onPlayerChange}
            onStatusChange={vi.fn()}
          />
        </QueryClientProvider>,
      );
      expect(await screen.findByRole('alert')).toHaveProperty(
        'textContent',
        expect.stringContaining(failure.message),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() =>
        expect(onPlayerChange).toHaveBeenCalledWith({
          id: 57281,
          seriesId: 2510,
          episode: 1,
          title: 'Money Heist - Season 1 episode 1',
        }),
      );
      expect(fetch).toHaveBeenCalledTimes(3);
    },
  );
});

it('does not automatically play a different season when the requested season is missing', async () => {
  vi.mocked(apiFetch)
    .mockReset()
    .mockImplementation(async (path) => {
      if (path === '/external-series/search')
        return { items: [{ id: 2510, title: 'Example - Season 1' }] };
      if (path === '/external-series/2510')
        return {
          series: { id: 2510, title: 'Example - Season 1', episodes: [{ id: 123, number: 1 }] },
        };
      throw new Error(`Unexpected request ${path}`);
    });
  const onPlayerChange = vi.fn();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ExternalEpisodes
        title="Example"
        season={3}
        episode={1}
        onPlayerChange={onPlayerChange}
        onStatusChange={vi.fn()}
      />
    </QueryClientProvider>,
  );
  const select = await screen.findByLabelText('Source season or part');
  expect((select as HTMLSelectElement).value).toBe('');
  expect(apiFetch).not.toHaveBeenCalledWith('/external-series/2510');
  expect(onPlayerChange).not.toHaveBeenCalledWith(expect.objectContaining({ id: 123 }));
  fireEvent.change(select, { target: { value: '2510' } });
  await waitFor(() =>
    expect(onPlayerChange).toHaveBeenCalledWith(
      expect.objectContaining({ id: 123, seriesId: 2510 }),
    ),
  );
});

it('prefers a reviewed anime source over a similarly named live-action season', async () => {
  vi.mocked(apiFetch)
    .mockReset()
    .mockImplementation(async (path) => {
      if (path === '/external-series/search')
        return {
          items: [
            { id: 1266, title: 'One Piece' },
            { id: 8888, title: 'One Piece Season 1' },
          ],
        };
      if (path === '/external-series/1266')
        return { series: { id: 1266, title: 'One Piece', episodes: [{ id: 36497, number: 1 }] } };
      throw new Error(`Unexpected request ${path}`);
    });
  const onPlayerChange = vi.fn();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ExternalEpisodes
        title="One Piece"
        season={1}
        episode={1}
        preferredSourceId={1266}
        onPlayerChange={onPlayerChange}
        onStatusChange={vi.fn()}
      />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(onPlayerChange).toHaveBeenCalledWith(
      expect.objectContaining({ id: 36497, seriesId: 1266 }),
    ),
  );
  expect(apiFetch).not.toHaveBeenCalledWith('/external-series/8888');
});

it('accepts a reviewed source with a different provider title', async () => {
  vi.mocked(apiFetch)
    .mockReset()
    .mockImplementation(async (path) => {
      if (path === '/external-series/search')
        return { items: [{ id: 1363, title: 'Hunter X Hunter 2011' }] };
      if (path === '/external-series/1363')
        return {
          series: { id: 1363, title: 'Hunter X Hunter 2011', episodes: [{ id: 123, number: 1 }] },
        };
      throw new Error(`Unexpected request ${path}`);
    });
  const onPlayerChange = vi.fn();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ExternalEpisodes
        title="Hunter x Hunter"
        season={1}
        episode={1}
        preferredSourceId={1363}
        onPlayerChange={onPlayerChange}
        onStatusChange={vi.fn()}
      />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(onPlayerChange).toHaveBeenCalledWith(
      expect.objectContaining({ id: 123, seriesId: 1363 }),
    ),
  );
});
