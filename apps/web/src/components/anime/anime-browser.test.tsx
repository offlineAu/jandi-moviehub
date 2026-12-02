import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { AnimeBrowser } from './anime-browser';
vi.mock('@/lib/queries/room-sources', () => ({
  useRoomSourceCapabilities: () => ({ data: { anime: false } }),
}));
vi.mock('@/lib/queries/anime', () => ({ useAnime: vi.fn(), useAnimeEpisodes: vi.fn() }));
it('offers a searchable anime catalog when the mapped catalog is disabled', () => {
  render(<AnimeBrowser />);
  expect(screen.getByRole('heading', { name: 'Anime' })).toBeTruthy();
  expect(screen.getByRole('link', { name: /Naruto/ }).getAttribute('href')).toBe('/tv/46260');
  expect(screen.getByRole('link', { name: /Attack on Titan/ }).getAttribute('href')).toBe(
    '/tv/1429',
  );
  fireEvent.change(screen.getByLabelText('Search anime'), { target: { value: 'naruto' } });
  expect(screen.getByRole('link', { name: /Naruto/ })).toBeTruthy();
  expect(screen.queryByRole('link', { name: /Attack on Titan/ })).toBeNull();
  fireEvent.change(screen.getByLabelText('Search anime'), { target: { value: 'not a show' } });
  expect(screen.getByText('No anime found. Try another title.')).toBeTruthy();
});
