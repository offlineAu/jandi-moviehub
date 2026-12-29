'use client';

import { ArrowLeft, Ban, Users } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { Logo } from '@/components/layout/logo';
import { VideoPlayer, type VideoPlayerHandle } from '@/components/player';
import { EmbedPlayer } from '@/components/player/embed-player';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import { Skeleton } from '@/components/ui/skeleton';
import { apiFetch, isApiError } from '@/lib/api';
import { useMovie, usePlayback, useSeriesNavigation } from '@/lib/queries/catalog';
import { useMe } from '@/lib/queries/auth';
import { saveProgress, useLibraryStatus } from '@/lib/queries/library';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { qk } from '@/lib/queries/keys';
import { cn, formatRuntime } from '@/lib/utils';
import {
  useRoomSourceCapabilities,
  useEmbedMovieSources,
  useResolvedMovieSources,
} from '@/lib/queries/room-sources';
import { rememberPlaybackOutcome } from '@/lib/playback-evidence';
import type { PlaybackSource } from '@/lib/types';

const SAVE_INTERVAL_MS = 10_000;

function useProgressSaver(
  movieId: string,
  playerRef: React.RefObject<VideoPlayerHandle | null>,
  ready: boolean,
) {
  const qc = useQueryClient();
  const lastSaved = React.useRef<number>(-1);
  const latest = React.useRef<{ position: number; duration: number }>({ position: 0, duration: 0 });

  const save = React.useCallback(
    (opts: { keepalive?: boolean } = {}) => {
      const { position, duration } = latest.current;
      if (position < 1 || Math.abs(position - lastSaved.current) < 1) return;
      lastSaved.current = position;
      saveProgress({ movieId, positionSec: position, durationSec: duration || undefined }, opts)
        .then(() => {
          if (!opts.keepalive) {
            void qc.invalidateQueries({ queryKey: qk.continueWatching });
            void qc.invalidateQueries({ queryKey: qk.historyAll });
          }
        })
        .catch(() => {
          // Allow the next tick to retry.
          lastSaved.current = -1;
        });
    },
    [movieId, qc],
  );

  const onTimeUpdate = React.useCallback((position: number, duration: number) => {
    latest.current = { position, duration };
  }, []);

  React.useEffect(() => {
    if (!ready) return;
    const interval = window.setInterval(() => {
      const video = playerRef.current?.video;
      if (video && !video.paused) save();
    }, SAVE_INTERVAL_MS);
    const video = playerRef.current?.video;
    const onPause = () => save();
    const onEnded = () => save();
    video?.addEventListener('pause', onPause);
    video?.addEventListener('ended', onEnded);
    const onHide = () => {
      if (document.visibilityState === 'hidden') save({ keepalive: true });
    };
    const onPageHide = () => save({ keepalive: true });
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.clearInterval(interval);
      video?.removeEventListener('pause', onPause);
      video?.removeEventListener('ended', onEnded);
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      save({ keepalive: true });
    };
  }, [ready, playerRef, save]);

  return onTimeUpdate;
}

/**
 * Playback stage the viewer is currently on.
 *
 * The cascade: local → kisskh-direct → embed sources.
 * Each stage advances automatically on failure, or the viewer can jump manually.
 */
type PlaybackStage = 'local' | 'kisskh' | 'resolved' | 'embed';

function Watch({ id }: { id: string }) {
  const router = useRouter();
  const me = useMe();
  const account = !!me.data && !me.data.isGuest;
  const movie = useMovie(id);
  const playback = usePlayback(id);
  const capabilities = useRoomSourceCapabilities();

  // --- Stage tracking ---
  const [stage, setStage] = React.useState<PlaybackStage>('local');
  const [localFailed, setLocalFailed] = React.useState(false);
  const [directFailed, setDirectFailed] = React.useState(false);

  // Reset everything when the movie id changes.
  React.useEffect(() => {
    setStage('local');
    setLocalFailed(false);
    setDirectFailed(false);
  }, [id]);

  // Auto-advance from local to kisskh/embed when local is not playable.
  const localNotPlayable =
    playback.isError && isApiError(playback.error) && playback.error.code === 'NOT_PLAYABLE';
  const localDone = !playback.isLoading && (localNotPlayable || playback.error);

  React.useEffect(() => {
    if (stage !== 'local') return;
    if (!localDone) return;
    if (localNotPlayable) {
      if (capabilities.data?.kisskhDirectSync) setStage('kisskh');
      else if (capabilities.data?.streamResolver) setStage('resolved');
      else if (capabilities.data?.embedSources) setStage('embed');
    }
  }, [stage, localDone, localNotPlayable, capabilities.data]);

  // --- KissKH direct query ---
  const direct = useQuery({
    queryKey: ['kisskh-solo-movie', id],
    queryFn: () =>
      apiFetch<{ sources: PlaybackSource[] }>(
        `/room-sources/kisskh/movie/${encodeURIComponent(id)}`,
      ),
    enabled: stage === 'kisskh' && !!capabilities.data?.kisskhDirectSync,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  // Auto-advance from kisskh to resolved/embed when kisskh fails.
  React.useEffect(() => {
    if (stage !== 'kisskh') return;
    if (direct.isError || directFailed) {
      if (capabilities.data?.streamResolver) setStage('resolved');
      else if (capabilities.data?.embedSources) setStage('embed');
    }
  }, [stage, direct.isError, directFailed, capabilities.data]);

  // --- Resolved streams query (native player from embed providers) ---
  const resolved = useResolvedMovieSources(
    id,
    stage === 'resolved' && !!capabilities.data?.streamResolver,
  );

  // Auto-advance from resolved to embed if no streams resolved.
  React.useEffect(() => {
    if (stage !== 'resolved') return;
    if (resolved.isError || (resolved.isFetched && !resolved.data?.sources?.length)) {
      if (capabilities.data?.embedSources) setStage('embed');
    }
  }, [stage, resolved.isError, resolved.isFetched, resolved.data, capabilities.data]);

  // --- Embed sources query (iframe fallback) ---
  const embed = useEmbedMovieSources(id, stage === 'embed' && !!capabilities.data?.embedSources);

  // --- Progress & library ---
  const status = useLibraryStatus(id, account);
  const navigation = useSeriesNavigation(id);
  const playerRef = React.useRef<VideoPlayerHandle>(null);
  const [theater, setTheater] = React.useState(false);

  const nativeSources =
    stage === 'resolved'
      ? resolved.data?.sources
      : stage === 'kisskh'
        ? direct.data?.sources
        : (playback.data?.sources ?? undefined);
  const previousEpisode = navigation.data?.navigation?.previous;
  const nextEpisode = navigation.data?.navigation?.next;
  const ready = account && !!nativeSources?.length && !status.isLoading;
  const onTimeUpdate = useProgressSaver(id, playerRef, ready);

  // --- Playback telemetry ---
  const reported = React.useRef(new Set<string>());
  const startupAt = React.useRef(0);
  const bufferingAt = React.useRef(0);
  React.useEffect(() => {
    reported.current.clear();
  }, [id]);
  const reportPlayback = React.useCallback(
    (
      provider: 'kisskh-direct' | 'vidsrc',
      event: 'started' | 'failed' | 'buffering',
      durationMs?: number,
    ) => {
      if (!capabilities.data?.playbackPipeline) return;
      const key = `${provider}:${event}`;
      if (reported.current.has(key)) return;
      reported.current.add(key);
      const ua = navigator.userAgent;
      const device =
        /iPhone|iPad|iPod/i.test(ua) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
          ? 'ios'
          : /Android/i.test(ua)
            ? 'android'
            : /Windows|Macintosh|Linux/i.test(ua)
              ? 'desktop'
              : 'other';
      void apiFetch('/room-sources/playback-event', {
        method: 'POST',
        body: {
          provider,
          event,
          device,
          ...(durationMs === undefined
            ? {}
            : { durationMs: Math.min(600000, Math.max(0, Math.round(durationMs))) }),
        },
      }).catch(() => {});
    },
    [capabilities.data?.playbackPipeline],
  );
  const onDirectError = React.useCallback(
    (failed: boolean) => {
      if (failed) {
        if (capabilities.data?.playbackPipeline)
          rememberPlaybackOutcome(id, 'kisskh-direct', 'failed');
        reportPlayback('kisskh-direct', 'failed');
      }
      setDirectFailed(failed);
    },
    [reportPlayback, capabilities.data?.playbackPipeline, id],
  );
  const onDirectTimeUpdate = React.useCallback(
    (position: number, duration: number) => {
      onTimeUpdate(position, duration);
      if (position > 0 && playerRef.current?.video && !playerRef.current.video.paused) {
        if (capabilities.data?.playbackPipeline && !reported.current.has('kisskh-direct:started'))
          rememberPlaybackOutcome(id, 'kisskh-direct', 'started');
        reportPlayback(
          'kisskh-direct',
          'started',
          startupAt.current ? Date.now() - startupAt.current : undefined,
        );
      }
    },
    [onTimeUpdate, reportPlayback, capabilities.data?.playbackPipeline, id],
  );
  const onDirectBuffering = React.useCallback(
    (buffering: boolean) => {
      if (buffering) bufferingAt.current = Date.now();
      else if (bufferingAt.current) {
        reportPlayback('kisskh-direct', 'buffering', Date.now() - bufferingAt.current);
        bufferingAt.current = 0;
      }
    },
    [reportPlayback],
  );

  // KissKH 25-second stall detector.
  React.useEffect(() => {
    if (stage !== 'kisskh' || !direct.data?.sources.length || directFailed) return;
    startupAt.current = Date.now();
    const timer = window.setTimeout(() => {
      const video = playerRef.current?.video;
      if (
        video &&
        !video.paused &&
        !reported.current.has('kisskh-direct:started') &&
        video.readyState < 2
      ) {
        rememberPlaybackOutcome(id, 'kisskh-direct', 'failed');
        reportPlayback('kisskh-direct', 'failed');
        setDirectFailed(true);
      }
    }, 25000);
    return () => window.clearTimeout(timer);
  }, [stage, direct.data, directFailed, reportPlayback, id]);

  const progress = account ? status.data?.progress : undefined;
  const startAt =
    progress && !progress.completed && progress.positionSec >= 5 ? progress.positionSec : 0;
  const title = movie.data?.title ?? 'Movie';

  React.useEffect(() => {
    if (movie.data) document.title = `Watching ${movie.data.title} · Jandi MovieHub`;
  }, [movie.data]);

  // ─── Render stages ────────────────────────────────────────────────
  let playerArea: React.ReactNode;

  if (playback.isLoading || me.isLoading || (account && status.isLoading) || capabilities.isLoading) {
    // Initial loading.
    playerArea = <Skeleton className="aspect-video w-full rounded-2xl" />;
  } else if (stage === 'local' && !playback.isError && playback.data?.sources?.length) {
    // ── Stage 1: Local (Jandi-owned) playback ──
    playerArea = (
      <VideoPlayer
        ref={playerRef}
        sources={playback.data.sources}
        title={title}
        mode="solo"
        startAtSec={startAt}
        autoPlay
        onTimeUpdate={onTimeUpdate}
        onPlaybackErrorChange={setLocalFailed}
        onPrevious={
          previousEpisode?.playable
            ? () => router.push(`/watch/${previousEpisode.movieId}`)
            : undefined
        }
        onNext={
          nextEpisode?.playable ? () => router.push(`/watch/${nextEpisode.movieId}`) : undefined
        }
        theater={theater}
        onTheaterChange={setTheater}
        className={theater ? 'rounded-none sm:rounded-none' : undefined}
      />
    );
  } else if (stage === 'kisskh' && direct.isFetching) {
    // ── Stage 2 loading ──
    playerArea = <Skeleton className="aspect-video w-full rounded-2xl" />;
  } else if (stage === 'kisskh' && direct.data?.sources.length && !directFailed) {
    // ── Stage 2: KissKH direct (native HLS/MP4) ──
    playerArea = (
      <VideoPlayer
        ref={playerRef}
        sources={direct.data.sources}
        title={title}
        mode="solo"
        startAtSec={startAt}
        autoPlay
        onTimeUpdate={onDirectTimeUpdate}
        onBufferingChange={onDirectBuffering}
        onPlaybackErrorChange={onDirectError}
        onRetrySource={() => void direct.refetch()}
        theater={theater}
        onTheaterChange={setTheater}
        className={theater ? 'rounded-none sm:rounded-none' : undefined}
      />
    );
  } else if (stage === 'resolved' && resolved.isLoading) {
    // ── Stage 3 loading (resolved streams) ──
    playerArea = <Skeleton className="aspect-video w-full rounded-2xl" />;
  } else if (stage === 'resolved' && resolved.data?.sources?.length) {
    // ── Stage 3: Resolved streams (native Jandi player) ──
    playerArea = (
      <VideoPlayer
        ref={playerRef}
        sources={resolved.data.sources}
        title={title}
        mode="solo"
        startAtSec={startAt}
        autoPlay
        onTimeUpdate={onTimeUpdate}
        onPlaybackErrorChange={(failed) => {
          if (failed && capabilities.data?.embedSources) setStage('embed');
        }}
        theater={theater}
        onTheaterChange={setTheater}
        className={theater ? 'rounded-none sm:rounded-none' : undefined}
      />
    );
  } else if (stage === 'embed' && embed.isLoading) {
    // ── Stage 4 loading (iframe fallback) ──
    playerArea = <Skeleton className="aspect-video w-full rounded-2xl" />;
  } else if (stage === 'embed' && embed.data?.sources?.length) {
    // ── Stage 4: Embed sources (iframe fallback) ──
    playerArea = (
      <EmbedPlayer
        sources={embed.data.sources}
        title={title}
        theater={theater}
        onTheaterChange={setTheater}
      />
    );
  } else if (
    stage === 'local' &&
    playback.isError &&
    !isApiError(playback.error)
  ) {
    // Non-playability error (network etc).
    playerArea = (
      <ErrorState
        className="aspect-video"
        title="The stream didn't load"
        error={playback.error}
        onRetry={() => void playback.refetch()}
        retrying={playback.isFetching}
      />
    );
  } else {
    // ── All stages exhausted ──
    playerArea = (
      <EmptyState
        icon={Ban}
        className="aspect-video"
        title="No playback source found"
        description="This title has no playable sources right now. We tried all available providers."
        action={
          <div className="flex flex-wrap justify-center gap-3">
            {capabilities.data?.kisskhDirectSync && stage !== 'kisskh' && (
              <Button
                variant="secondary"
                onClick={() => {
                  setDirectFailed(false);
                  setStage('kisskh');
                }}
              >
                Retry direct stream
              </Button>
            )}
            {capabilities.data?.streamResolver && stage !== 'resolved' && (
              <Button
                variant="secondary"
                onClick={() => setStage('resolved')}
              >
                Try resolved streams
              </Button>
            )}
            {capabilities.data?.embedSources && stage !== 'embed' && (
              <Button
                variant="secondary"
                onClick={() => setStage('embed')}
              >
                Try embed sources
              </Button>
            )}
            <Button variant="secondary" onClick={() => void playback.refetch()}>
              Retry
            </Button>
          </div>
        }
      />
    );
  }

  // Source toggle button (shown when local stream fails and alternatives exist).
  const showSourceToggle =
    stage === 'local' &&
    localFailed &&
    (capabilities.data?.kisskhDirectSync ||
      capabilities.data?.streamResolver ||
      capabilities.data?.embedSources);

  const license = nativeSources?.[0]?.license;
  const m = movie.data;

  return (
    <>
      <div
        className={cn(
          'mx-auto w-full transition-[max-width] duration-300',
          theater ? 'max-w-none' : 'max-w-6xl px-0 sm:px-6',
        )}
      >
        {playerArea}

        {/* Source switch controls */}
        {showSourceToggle && (
          <div className="mt-3 flex flex-wrap items-center gap-3 px-4 sm:px-0">
            <Button
              variant="secondary"
              onClick={() => {
                if (capabilities.data?.kisskhDirectSync) setStage('kisskh');
                else if (capabilities.data?.streamResolver) setStage('resolved');
                else if (capabilities.data?.embedSources) setStage('embed');
              }}
            >
              Try another source
            </Button>
            <span className="text-sm text-muted">
              The alternative may be a different edition and starts from the beginning.
            </span>
          </div>
        )}

        {/* Stage indicator when using non-local sources */}
        {stage !== 'local' && (
          <div className="mt-3 flex flex-wrap items-center gap-3 px-4 sm:px-0">
            <span className="text-xs font-medium text-muted">
              Source:{' '}
              {stage === 'kisskh'
                ? 'KissKH Direct'
                : stage === 'resolved'
                  ? 'Resolved Stream'
                  : 'Embed Player'}
            </span>
            {stage !== 'kisskh' && capabilities.data?.kisskhDirectSync && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setDirectFailed(false);
                  setStage('kisskh');
                }}
              >
                Try direct stream
              </Button>
            )}
            {stage !== 'resolved' && capabilities.data?.streamResolver && (
              <Button variant="ghost" size="sm" onClick={() => setStage('resolved')}>
                Try resolved streams
              </Button>
            )}
            {stage !== 'embed' && capabilities.data?.embedSources && (
              <Button variant="ghost" size="sm" onClick={() => setStage('embed')}>
                Try embed sources
              </Button>
            )}
            {playback.data?.sources?.length ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setLocalFailed(false);
                  setStage('local');
                }}
              >
                Return to Jandi player
              </Button>
            ) : null}
          </div>
        )}
      </div>

      <div className="mx-auto mt-6 w-full max-w-6xl px-4 sm:px-6">
        {m ? (
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <h1 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
                {m.title}
              </h1>
              <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
                {m.year ? <span>{m.year}</span> : null}
                {formatRuntime(m.runtimeMin) ? <span>{formatRuntime(m.runtimeMin)}</span> : null}
                {m.genres.slice(0, 3).map((g) => (
                  <span key={g}>{g}</span>
                ))}
                {m.isDemo ? <Badge variant="demo">Demo</Badge> : null}
              </p>
              {stage === 'local' && startAt > 0 ? (
                <p className="mt-2 text-sm text-foreground/80">Resuming where you left off.</p>
              ) : null}
            </div>
            <Button asChild variant="outline">
              <Link href={`/rooms/new?movieId=${id}`}>
                <Users aria-hidden="true" />
                Watch together
              </Link>
            </Button>
          </div>
        ) : movie.isLoading ? (
          <Skeleton className="h-9 w-72" />
        ) : null}
        {license?.attribution ? (
          <p className="mt-6 text-xs text-muted">{license.attribution}</p>
        ) : null}
        {navigation.data?.navigation && (
          <nav aria-label="Series episodes" className="mt-6 flex flex-wrap items-center gap-3">
            <Button asChild variant="secondary">
              <Link href={`/series/${navigation.data.navigation.series.id}`}>All episodes</Link>
            </Button>
            {navigation.data.navigation.previous?.playable && (
              <Button asChild variant="secondary">
                <Link href={`/watch/${navigation.data.navigation.previous.movieId}`}>
                  Previous episode
                </Link>
              </Button>
            )}
            {navigation.data.navigation.next?.playable ? (
              <Button asChild variant="secondary">
                <Link href={`/watch/${navigation.data.navigation.next.movieId}`}>Next episode</Link>
              </Button>
            ) : (
              navigation.data.navigation.next && (
                <span className="text-sm text-muted">Next episode is not available to watch.</span>
              )
            )}
          </nav>
        )}
        <details className="mt-6 max-w-xl text-sm text-muted">
          <summary className="cursor-pointer rounded font-medium text-foreground/80 focus-ring">
            Keyboard shortcuts
          </summary>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5">
            {[
              ['Space or K', 'Play / pause'],
              ['J / L', 'Back / forward 10 seconds'],
              ['← / →', 'Back / forward 5 seconds'],
              ['↑ / ↓', 'Volume up / down'],
              ['M', 'Mute'],
              ['F', 'Full screen'],
              ['C', 'Captions'],
              ['T', 'Theater mode'],
            ].map(([k, v]) => (
              <React.Fragment key={k}>
                <dt>
                  <kbd className="rounded border border-border-strong bg-surface px-1.5 py-0.5 font-sans text-xs text-foreground">
                    {k}
                  </kbd>
                </dt>
                <dd>{v}</dd>
              </React.Fragment>
            ))}
          </dl>
        </details>
      </div>
    </>
  );
}

export function WatchView({ id }: { id: string }) {
  return (
    <div className="min-h-dvh bg-black/40">
      <header className="flex h-16 items-center gap-4 px-4 sm:px-6">
        <Button asChild variant="ghost" size="sm">
          <Link href={`/movies/${id}`}>
            <ArrowLeft aria-hidden="true" />
            Details
          </Link>
        </Button>
        <div className="ml-auto">
          <Logo />
        </div>
      </header>
      <main id="main" tabIndex={-1} className="pb-16 outline-none">
        <Watch id={id} />
      </main>
    </div>
  );
}
