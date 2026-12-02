'use client';

import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiFetch, isApiError } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { VideoPlayer } from '@/components/player';
import type { PlaybackSource } from '@/lib/types';
import { ErrorState } from '@/components/ui/error-state';
import { NativeSelect } from '@/components/ui/native-select';

type Session = {
  audioLanguage: 'es' | 'en';
  sources: { id: string; url: string; resolution: number }[];
  englishVtt: string | null;
  subtitleStatus: 'AVAILABLE' | 'UNAVAILABLE';
};
export function MovieboxPlayer({
  id,
  season,
  episode,
  numbering,
}: {
  id: string;
  season: string;
  episode: string;
  numbering?: 'provider';
}) {
  const needsSource = !numbering && id === '71446' && season === '1';
  const [part, setPart] = React.useState(1);
  const [sourceEpisode, setSourceEpisode] = React.useState('');
  const selection = needsSource ? (
    <div className="mb-4 grid gap-3 rounded-2xl bg-glass-1 p-4">
      <p className="text-sm text-muted">
        Season 1 has different cuts: this catalog has 15 episodes, while MovieBox splits them into
        Parts 1 and 2. Choose the source episode you want to watch.
      </p>
      <div className="flex flex-wrap gap-3">
        <NativeSelect
          aria-label="MovieBox source part"
          value={part}
          onChange={(event) => {
            setPart(Number(event.target.value));
            setSourceEpisode('');
          }}
        >
          <option value="1">Part 1 · 13 episodes</option>
          <option value="2">Part 2 · 9 episodes</option>
        </NativeSelect>
        <NativeSelect
          aria-label="MovieBox source episode"
          value={sourceEpisode}
          onChange={(event) => setSourceEpisode(event.target.value)}
        >
          <option value="">Choose a source episode</option>
          {Array.from({ length: part === 1 ? 13 : 9 }, (_, index) => (
            <option key={index + 1} value={index + 1}>
              Episode {index + 1}
            </option>
          ))}
        </NativeSelect>
      </div>
      {sourceEpisode && (
        <p className="text-sm">
          Selected source: Part {part}, Episode {sourceEpisode}. The catalog title below uses the
          original cut.
        </p>
      )}
    </div>
  ) : null;
  return (
    <>
      {selection}
      {needsSource && !sourceEpisode ? (
        <div
          role="status"
          className="grid aspect-video place-items-center rounded-2xl bg-black p-6 text-center text-muted"
        >
          Choose a MovieBox source episode above to start playback.
        </div>
      ) : (
        <MovieboxVideo
          key={`${id}-${season}-${episode}-${part}-${sourceEpisode}`}
          id={id}
          season={season}
          episode={episode}
          source={
            numbering
              ? { numbering }
              : needsSource
                ? { sourcePart: part, sourceEpisode: Number(sourceEpisode) }
                : undefined
          }
        />
      )}
    </>
  );
}

function MovieboxVideo({
  id,
  season,
  episode,
  source: sourceSelection,
}: {
  id: string;
  season: string;
  episode: string;
  source?: { sourcePart: number; sourceEpisode: number } | { numbering: 'provider' };
}) {
  const playback = useQuery({
    queryKey: ['moviebox-playback', id, season, episode, sourceSelection],
    queryFn: () =>
      apiFetch<Session>('/moviebox/playback', {
        query: { tvId: id, season, episode, ...sourceSelection },
      }),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const [captionUrl, setCaptionUrl] = React.useState<string | null>(null);
  React.useEffect(() => {
    const text = playback.data?.englishVtt;
    if (!text) {
      setCaptionUrl(null);
      return;
    }
    const url = URL.createObjectURL(new Blob([text], { type: 'text/vtt' }));
    setCaptionUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [playback.data]);
  const sources = React.useMemo<PlaybackSource[]>(
    () =>
      (playback.data?.sources ?? []).map((source) => ({
        assetId: `moviebox:${source.id}`,
        label: `${source.resolution}p`,
        format: 'MP4',
        mimeType: 'video/mp4',
        durationSec: 0,
        url: source.url,
        captions: captionUrl ? [{ lang: 'en', label: 'English', url: captionUrl }] : [],
        license: null,
      })),
    [playback.data?.sources, captionUrl],
  );
  if (playback.isPending || playback.isFetching)
    return (
      <div className="grid aspect-video place-items-center rounded-2xl bg-black text-muted">
        Loading original audio and subtitles…
      </div>
    );
  if (playback.isError)
    return (
      <ErrorState
        error={
          isApiError(playback.error) &&
          playback.error.status === 404 &&
          playback.error.message.startsWith('Cannot GET ')
            ? new Error(
                'The running Jandi API does not have this playback route. Restart the API with the latest build, then try again.',
              )
            : playback.error
        }
        onRetry={() => void playback.refetch()}
      />
    );
  if (!sources.length) return <p>No direct MP4 source is available for this episode.</p>;
  const audioLabel =
    playback.data.audioLanguage === 'en' ? 'Original English audio' : 'Original Spanish audio';
  return (
    <section aria-label="MovieBox original audio player">
      <VideoPlayer
        sources={sources}
        title={audioLabel}
        mode="solo"
        autoPlay
        onRetrySource={() => void playback.refetch()}
      />
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm text-muted">
        <p>
          {audioLabel} ·{' '}
          {captionUrl ? 'English subtitles available' : 'English subtitles unavailable'}
        </p>
        <Button variant="secondary" size="sm" onClick={() => void playback.refetch()}>
          Refresh video and subtitles
        </Button>
      </div>
      {!captionUrl && (
        <p className="mt-3 text-sm text-muted">
          The provider did not return usable English captions for this MP4. Playback has not been
          verified with subtitles.
        </p>
      )}
    </section>
  );
}
