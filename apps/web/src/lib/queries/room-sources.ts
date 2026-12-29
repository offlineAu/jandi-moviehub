'use client';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api';

export type RoomSourceCapabilities = {
  vidsrcSync: boolean;
  kisskhDirectSync?: boolean;
  playbackPipeline?: boolean;
  anime?: boolean;
  embedSources?: boolean;
  streamResolver?: boolean;
};

export function useRoomSourceCapabilities() {
  return useQuery({
    queryKey: ['room-source-capabilities'],
    queryFn: () => apiFetch<RoomSourceCapabilities>('/room-sources/capabilities'),
    staleTime: 60000,
    retry: false,
  });
}

export type EmbedSource = {
  provider: string;
  name: string;
  embedUrl: string;
  available: boolean | null;
};

export function useEmbedMovieSources(movieId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['embed-movie-sources', movieId],
    queryFn: () =>
      apiFetch<{ sources: EmbedSource[] }>(
        `/room-sources/embed/movie/${encodeURIComponent(movieId)}`,
      ),
    enabled,
    retry: false,
    staleTime: 300_000,
  });
}
export function useResolvedMovieSources(movieId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['resolved-movie-sources', movieId],
    queryFn: () =>
      apiFetch<{ sources: import('@/lib/types').PlaybackSource[] }>(
        `/room-sources/resolve/movie/${encodeURIComponent(movieId)}`,
      ),
    enabled,
    retry: false,
    staleTime: 120_000,
  });
}

export function useRoomSourceCheck(
  query:
    | { movieId: string; provider?: 'vidsrc' | 'kisskh-direct' }
    | { tvId: number; season: number; episode: number },
  enabled: boolean,
) {
  return useQuery({
    queryKey: ['room-source-check', query],
    queryFn: ({ signal }) =>
      apiFetch<{ listed: boolean; playbackConfirmed: false }>('/room-sources/check', {
        query,
        signal,
      }),
    enabled,
    retry: false,
    staleTime: 60000,
  });
}
