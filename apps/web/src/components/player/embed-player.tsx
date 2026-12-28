'use client';

import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Maximize,
  Minimize,
  RotateCw,
} from 'lucide-react';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export type EmbedSource = {
  provider: string;
  name: string;
  embedUrl: string;
  /** `true` = confirmed available, `false` = confirmed missing, `null` = unknown. */
  available: boolean | null;
};

export interface EmbedPlayerProps {
  sources: EmbedSource[];
  title: string;
  className?: string;
  theater?: boolean;
  onTheaterChange?: (theater: boolean) => void;
}

/**
 * Iframe-based player for external embed sources.
 * Only shows providers whose `available` is `true` or `null` (unknown).
 * Cycles through providers when one fails or the viewer clicks "Next source".
 */
export function EmbedPlayer({
  sources: rawSources,
  title,
  className,
  theater,
  onTheaterChange,
}: EmbedPlayerProps) {
  // Filter out confirmed-unavailable, sort confirmed-available first.
  const sources = React.useMemo(
    () =>
      rawSources
        .filter((s) => s.available !== false)
        .sort((a, b) => (b.available === true ? 1 : 0) - (a.available === true ? 1 : 0)),
    [rawSources],
  );

  const [index, setIndex] = React.useState(0);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState(false);
  const [fullscreen, setFullscreen] = React.useState(false);
  const failedSet = React.useRef(new Set<number>());
  const containerRef = React.useRef<HTMLDivElement>(null);
  const iframeRef = React.useRef<HTMLIFrameElement>(null);

  const current = sources[index];
  const hasNext = index < sources.length - 1;

  // Reset state when source changes.
  React.useEffect(() => {
    setLoading(true);
    setError(false);
  }, [index]);

  const nextSource = React.useCallback(() => {
    if (hasNext) setIndex((i) => i + 1);
  }, [hasNext]);

  // Auto-advance: if still loading after 12s, mark failed and try next source.
  React.useEffect(() => {
    if (!loading) return;
    const timer = window.setTimeout(() => {
      failedSet.current.add(index);
      if (hasNext) {
        setIndex((i) => i + 1);
      } else {
        setLoading(false);
        setError(true);
      }
    }, 12_000);
    return () => window.clearTimeout(timer);
  }, [loading, index, hasNext]);

  const retry = React.useCallback(() => {
    setLoading(true);
    setError(false);
    const iframe = iframeRef.current;
    if (iframe && current) {
      const url = current.embedUrl;
      iframe.src = 'about:blank';
      requestAnimationFrame(() => {
        iframe.src = url;
      });
    }
  }, [current]);

  const toggleFullscreen = React.useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void el.requestFullscreen();
    }
  }, []);

  React.useEffect(() => {
    const onChange = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  // Keyboard shortcuts.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable]')) return;
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      }
      if (e.key === 't' || e.key === 'T') {
        e.preventDefault();
        onTheaterChange?.(!theater);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleFullscreen, theater, onTheaterChange]);

  if (!current) {
    return (
      <div
        className={cn(
          'flex aspect-video items-center justify-center rounded-2xl bg-black text-muted',
          className,
        )}
      >
        <p>No embed sources available for this title.</p>
      </div>
    );
  }

  return (
    <div ref={containerRef} className={cn('group/embed relative', className)}>
      <div className="relative aspect-video overflow-hidden rounded-2xl bg-black">
        {/* Loading spinner */}
        {loading && (
          <div className="absolute inset-0 z-10 grid place-items-center bg-black/80">
            <div className="flex flex-col items-center gap-3">
              <div className="size-8 animate-spin rounded-full border-2 border-muted border-t-primary" />
              <p className="text-sm text-muted">Loading {current.name}…</p>
            </div>
          </div>
        )}

        {/* Error overlay */}
        {error && (
          <div className="absolute inset-0 z-10 grid place-items-center bg-black/90">
            <div className="flex flex-col items-center gap-4 text-center">
              <AlertTriangle className="size-10 text-warning" />
              <p className="text-sm font-medium">{current.name} didn't load correctly</p>
              <div className="flex gap-3">
                <Button variant="secondary" size="sm" onClick={retry}>
                  <RotateCw className="size-3.5" aria-hidden="true" />
                  Retry
                </Button>
                {hasNext && (
                  <Button variant="secondary" size="sm" onClick={nextSource}>
                    Next source
                    <ChevronRight className="size-3.5" aria-hidden="true" />
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}

        <iframe
          ref={iframeRef}
          src={current.embedUrl}
          title={`${title} — ${current.name}`}
          className="size-full border-0"
          allowFullScreen
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          referrerPolicy="no-referrer"
          onLoad={() => setLoading(false)}
          onError={() => {
            failedSet.current.add(index);
            if (hasNext) {
              setIndex((i) => i + 1);
            } else {
              setLoading(false);
              setError(true);
            }
          }}
        />
      </div>

      {/* Controls bar */}
      <div className="mt-3 flex flex-wrap items-center gap-3 px-1">
        {/* Source selector */}
        <div className="flex items-center gap-2 text-sm">
          <span className="text-muted">Source:</span>
          <div className="flex gap-1.5">
            {sources.map((s, i) => (
              <button
                key={s.provider}
                onClick={() => setIndex(i)}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition-colors',
                  i === index
                    ? 'bg-primary text-white'
                    : 'bg-glass-3 text-muted hover:bg-glass-4 hover:text-foreground',
                )}
              >
                {s.available === true && (
                  <CheckCircle2 className="size-3 text-[#6ee7b7]" aria-label="Available" />
                )}
                {s.name}
              </button>
            ))}
          </div>
        </div>

        <div className="ml-auto flex items-center gap-2">
          {onTheaterChange && (
            <Button variant="ghost" size="sm" onClick={() => onTheaterChange(!theater)}>
              Theater
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={toggleFullscreen}>
            {fullscreen ? (
              <Minimize className="size-4" aria-hidden="true" />
            ) : (
              <Maximize className="size-4" aria-hidden="true" />
            )}
            <span className="sr-only">{fullscreen ? 'Exit full screen' : 'Full screen'}</span>
          </Button>
        </div>
      </div>
    </div>
  );
}
