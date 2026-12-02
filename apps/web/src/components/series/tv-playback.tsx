'use client';

import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { Users } from 'lucide-react';
import { VideoPlayer } from '@/components/player';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api';
import type { PlaybackSource } from '@/lib/types';
import { MovieboxPlayer } from './moviebox-player';
import { ExternalEpisodes } from './external-episodes';
import { useRoomSourceCapabilities } from '@/lib/queries/room-sources';
import { ErrorState } from '@/components/ui/error-state';

export function TvPlayback({
  id,
  season,
  episode,
  title,
  seriesTitle,
  belowPlayer,
}: {
  id: string;
  season: string;
  episode: string;
  title: string;
  seriesTitle: string;
  still: string | null;
  belowPlayer?: React.ReactNode;
}) {
  const [failed, setFailed] = React.useState(false);
  const [useAlternate, setUseAlternate] = React.useState(false);
  const [selected, setSelected] = React.useState<{
    id: number;
    title: string;
    seriesId: number;
    episode: number;
  } | null>(null);
  const [sourceStatus, setSourceStatus] = React.useState('Finding an episode source…');
  const capabilities = useRoomSourceCapabilities();
  React.useEffect(() => {
    setFailed(false);
    setUseAlternate(false);
    setSelected(null);
  }, [id, season, episode]);
  const hasMoviebox = ['71446', '247718', '103540', '4614'].includes(id);
  const path = `/tv/${encodeURIComponent(id)}/seasons/${encodeURIComponent(season)}/episodes/${encodeURIComponent(episode)}`;
  const availability = useQuery({
    queryKey: ['tv-playable', id, season, episode],
    queryFn: () => apiFetch<{ playable: boolean; movieId?: string | null }>(`${path}/availability`),
    retry: false,
  });
  const playback = useQuery({
    queryKey: ['tv-playback', id, season, episode],
    queryFn: () => apiFetch<{ sources: PlaybackSource[] }>(`${path}/playback`),
    enabled: availability.data?.playable === true,
    retry: false,
    staleTime: 0,
  });
  return (
    <>
      {availability.isLoading || (availability.data?.playable && playback.isLoading) ? (
        <div
          role="status"
          className="grid aspect-video place-items-center rounded-2xl bg-black text-muted"
        >
          Checking playback…
        </div>
      ) : availability.data?.playable &&
        playback.data?.sources.length &&
        !failed &&
        !useAlternate ? (
        <>
          <VideoPlayer
            sources={playback.data.sources}
            title={title}
            mode="solo"
            autoPlay
            onPlaybackErrorChange={setFailed}
          />
          {availability.data.movieId && (
            <Button asChild variant="secondary" className="mt-3">
              <Link href={`/rooms/new?movieId=${encodeURIComponent(availability.data.movieId)}`}>
                <Users aria-hidden="true" /> Watch together
              </Link>
            </Button>
          )}
        </>
      ) : !availability.data?.playable && !availability.isError && hasMoviebox && !useAlternate ? (
        <MovieboxPlayer id={id} season={season} episode={episode} />
      ) : (!availability.data?.playable || useAlternate) &&
        !availability.isError &&
        capabilities.data?.kisskhDirectSync ? (
        <>
          <ExternalEpisodes
            title={seriesTitle}
            season={Number(season)}
            episode={Number(episode)}
            preferredSourceId={
              season === '1'
                ? id === '37854'
                  ? 1266
                  : id === '46298'
                    ? 1363
                    : undefined
                : undefined
            }
            onPlayerChange={setSelected}
            onStatusChange={setSourceStatus}
          />
          {selected ? (
            <DirectEpisode key={`${selected.seriesId}:${selected.id}`} source={selected} />
          ) : (
            <div
              role="status"
              className="grid aspect-video place-items-center rounded-2xl bg-black p-6 text-center text-muted"
            >
              {sourceStatus}
            </div>
          )}
        </>
      ) : (
        <div
          role="status"
          className="grid aspect-video place-content-center gap-4 rounded-2xl bg-black p-6 text-center text-muted"
        >
          <p>
            {availability.isError
              ? 'Couldn’t check episode availability.'
              : failed || playback.isError
                ? 'The direct stream could not be played.'
                : 'No direct stream is available for this episode.'}
          </p>
          <Button
            variant="secondary"
            onClick={() => {
              setFailed(false);
              if (availability.data?.playable) void playback.refetch();
              else void availability.refetch();
            }}
          >
            Try again
          </Button>
        </div>
      )}
      {capabilities.data?.kisskhDirectSync &&
        !!availability.data &&
        !availability.isError &&
        ((!availability.data?.playable && hasMoviebox) ||
          (availability.data?.playable && (failed || useAlternate))) && (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setUseAlternate((value) => !value);
                setSelected(null);
              }}
            >
              {useAlternate ? 'Return to previous source' : 'Try another source'}
            </Button>
            <p className="text-sm text-muted">
              Episode numbering and editions can differ between sources.
            </p>
          </div>
        )}
      {belowPlayer}
    </>
  );
}

function DirectEpisode({
  source,
}: {
  source: { id: number; title: string; seriesId: number; episode: number };
}) {
  const playback = useQuery({
    queryKey: ['kisskh-source-episode', source.seriesId, source.id, source.episode],
    queryFn: () =>
      apiFetch<{ sources: PlaybackSource[] }>('/room-sources/kisskh/source-episode', {
        query: { seriesId: source.seriesId, episodeId: source.id, episode: source.episode },
      }),
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (playback.isPending)
    return (
      <div role="status" className="grid aspect-video place-items-center bg-black text-muted">
        Loading direct stream…
      </div>
    );
  if (playback.isError)
    return (
      <ErrorState
        className="aspect-video"
        title="Direct stream unavailable"
        error={playback.error}
        onRetry={() => void playback.refetch()}
      />
    );
  if (!playback.data.sources.length)
    return <div role="status">No direct stream is available for this episode.</div>;
  return (
    <VideoPlayer
      sources={playback.data.sources}
      title={source.title}
      mode="solo"
      autoPlay
      onRetrySource={() => void playback.refetch()}
    />
  );
}
