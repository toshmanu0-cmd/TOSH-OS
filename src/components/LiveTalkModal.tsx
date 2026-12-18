import { useEffect } from 'react';
import {
  Camera,
  Check,
  ExternalLink,
  MapPin,
  MessageSquare,
  Mic,
  MicOff,
  Phone,
  RefreshCw,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { ConversationTurn, SynchronizedDeviceTelemetry } from '../types/tosh';
import { sanitizeActionUrl } from '../utils/assistantHelpers';
import { CoreState, ProteusEmblem } from './AcousticCore';

interface LiveTalkModalProps {
  open: boolean;
  coreState: CoreState;
  isListening: boolean;
  amplitude: number;
  liveTranscript: string;
  latestTurn: ConversationTurn | null;
  handsFreeLoop: boolean;
  onToggleHandsFreeLoop: () => void;
  voiceMuted: boolean;
  onToggleMute: () => void;
  onStartListening: () => void;
  onStopListening: () => void;
  onStopSpeaking: () => void;
  onAttachScreen: () => void;
  hasScreenAttached: boolean;
  telemetry?: SynchronizedDeviceTelemetry;
  onClose: () => void;
}

const WAVE_BARS = [0.3, 0.55, 0.85, 1, 0.72, 0.92, 0.68, 0.96, 0.78, 0.52, 0.34];

export function LiveTalkModal({
  open,
  coreState,
  isListening,
  amplitude,
  liveTranscript,
  latestTurn,
  handsFreeLoop,
  onToggleHandsFreeLoop,
  voiceMuted,
  onToggleMute,
  onStartListening,
  onStopListening,
  onStopSpeaking,
  onAttachScreen,
  hasScreenAttached,
  telemetry,
  onClose,
}: LiveTalkModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  if (!open) return null;

  const boost = Math.max(0.14, amplitude);
  const orbScale =
    coreState === 'listening'
      ? 1 + boost * 0.14
      : coreState === 'speaking'
      ? 1 + boost * 0.18
      : coreState === 'processing'
      ? 1.04
      : 1;

  const activeColor =
    coreState === 'speaking'
      ? '#38BDF8'
      : coreState === 'processing'
      ? '#E59A3C'
      : coreState === 'listening'
      ? '#60A5FA'
      : '#94A3B8';

  const statusText =
    coreState === 'listening'
      ? 'Always Listening — speak anytime until stopped'
      : coreState === 'processing'
      ? isListening
        ? 'Thinking (mic still listening)'
        : 'Thinking'
      : coreState === 'speaking'
      ? isListening
        ? 'Speaking & still listening — speak anytime to interrupt'
        : 'Speaking — tap to interrupt'
      : 'Paused — tap Speak to start always-listening';

  const handlePrimaryOrbAction = () => {
    if (coreState === 'speaking') {
      onStopSpeaking();
      if (!isListening) {
        setTimeout(() => onStartListening(), 120);
      }
    } else if (isListening) {
      onStopListening();
    } else if (coreState === 'standby') {
      onStartListening();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="TOSH Live Voice Conversation"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-md"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative flex w-full max-w-lg flex-col justify-between overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-6 text-slate-900 shadow-2xl dark:border-white/15 dark:bg-[#0E1117] dark:text-[#F3F5F8]"
      >
        {/* Top Header */}
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="font-display text-base font-semibold tracking-tight text-slate-900 dark:text-white">
              TOSH Live Talk
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {statusText}
              {handsFreeLoop ? ' · Hands-free loop on' : ''}
            </p>
            {telemetry && (
              <p className="mt-1 font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                {telemetry.timeString} · Battery {telemetry.batteryPct ?? '--'}% · Bright{' '}
                {telemetry.brightnessPct}% · Vol{' '}
                {telemetry.volumeMuted ? 'Muted' : `${telemetry.volumePct}%`} ·{' '}
                {telemetry.online ? (telemetry.wifiEnabled ? telemetry.wifiSsid : 'Wi-Fi Off') : 'Offline'}
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Live Talk"
            className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-white/15 dark:text-slate-300 dark:hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Center Acoustic Orb Stage */}
        <div className="my-7 flex flex-col items-center justify-center space-y-6 text-center">
          <button
            type="button"
            onClick={handlePrimaryOrbAction}
            aria-label={statusText}
            className="group relative flex h-44 w-44 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer"
          >
            <span
              aria-hidden="true"
              style={{
                transform: `scale(${orbScale.toFixed(3)})`,
                opacity: coreState === 'standby' ? 0.25 : 0.65,
              }}
              className="absolute inset-2 rounded-full border border-amber-500/30 bg-gradient-to-tr from-sky-500/10 via-transparent to-amber-500/15 transition-transform duration-150"
            />
            <span
              aria-hidden="true"
              style={{ transform: `scale(${(1 + boost * 0.08).toFixed(3)})` }}
              className="relative flex h-36 w-36 items-center justify-center rounded-full border border-slate-200 bg-slate-50/90 shadow-inner dark:border-white/10 dark:bg-[#141923] transition-transform duration-150"
            >
              <ProteusEmblem
                spinning={coreState !== 'standby'}
                speed={
                  coreState === 'speaking'
                    ? 2.4
                    : coreState === 'processing'
                    ? 3.0
                    : 1.5
                }
                size={112}
                activeColor={activeColor}
                coreColor="#F59E0B"
              />
            </span>
          </button>

          {/* Waveform Strip */}
          <div className="flex h-6 items-center justify-center gap-1" aria-hidden="true">
            {WAVE_BARS.map((weight, i) => {
              const scale =
                coreState === 'standby'
                  ? 0.16
                  : coreState === 'processing'
                  ? 0.35 + (i % 3) * 0.22
                  : Math.min(1, 0.2 + boost * weight * 0.95);
              return (
                <span
                  key={i}
                  style={{ transform: `scaleY(${scale.toFixed(2)})` }}
                  className={`h-5 w-1 origin-center rounded-full transition-transform duration-100 ${
                    coreState === 'speaking'
                      ? 'bg-sky-500'
                      : coreState === 'processing'
                      ? 'bg-amber-500'
                      : coreState === 'listening'
                      ? 'bg-blue-500'
                      : 'bg-slate-400 dark:bg-slate-600'
                  }`}
                />
              );
            })}
          </div>

          {/* Live Caption & Reply */}
          <div className="w-full space-y-2 px-2">
            {coreState === 'listening' || coreState === 'processing' ? (
              <p className="min-h-[3.25rem] text-sm leading-relaxed text-slate-800 dark:text-slate-100">
                {liveTranscript
                  ? `“${liveTranscript}”`
                  : 'Speak naturally — ask TOSH to delete a file, edit an app, check storage, or run anything.'}
              </p>
            ) : latestTurn ? (
              <div className="space-y-2">
                <p className="max-h-28 overflow-y-auto text-sm leading-relaxed text-slate-800 dark:text-slate-100">
                  {latestTurn.text}
                </p>
                {latestTurn.executedActions && latestTurn.executedActions.length > 0 && (
                  <div className="space-y-1 border-t border-slate-200 pt-2 text-left text-xs text-slate-600 dark:border-white/10 dark:text-slate-400">
                    {latestTurn.executedActions.slice(0, 3).map((act) => (
                      <div key={act.id} className="flex items-center gap-1.5 truncate">
                        <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                        <span className="truncate">{act.summary}</span>
                      </div>
                    ))}
                  </div>
                )}
                {latestTurn.actionLinks && latestTurn.actionLinks.length > 0 && (
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                    {latestTurn.actionLinks.map((lnk, idx) => {
                      const safeHref = sanitizeActionUrl(lnk.url);
                      if (!safeHref) return null;
                      const Icon =
                        lnk.kind === 'call'
                          ? Phone
                          : lnk.kind === 'sms' || lnk.kind === 'whatsapp'
                          ? MessageSquare
                          : lnk.kind === 'maps'
                          ? MapPin
                          : ExternalLink;
                      const isWeb = safeHref.startsWith('http');
                      return (
                        <a
                          key={`${safeHref}-${idx}`}
                          href={safeHref}
                          target={isWeb ? '_blank' : undefined}
                          rel={isWeb ? 'noreferrer' : undefined}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-amber-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 dark:bg-amber-500 dark:text-slate-950 transition-colors whitespace-nowrap"
                        >
                          <Icon className="h-3.5 w-3.5 shrink-0" />
                          <span>{lnk.label}</span>
                        </a>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <p className="min-h-[3.25rem] text-sm leading-relaxed text-slate-500 dark:text-slate-400">
                Tap the microphone below to begin a live voice session with TOSH.
              </p>
            )}
          </div>
        </div>

        {/* Bottom Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 dark:border-white/10">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleHandsFreeLoop}
              title="Keep microphone continuously listening even while TOSH speaks"
              className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                isListening
                  ? 'border-amber-500/60 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                  : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-white/15 dark:bg-white/[0.04] dark:text-slate-300'
              }`}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{isListening ? 'Always Listen On' : 'Mic Paused'}</span>
            </button>

            <button
              type="button"
              onClick={onAttachScreen}
              title="Attach current workspace screen context"
              className={`inline-flex h-[42px] w-[42px] items-center justify-center rounded-full border transition-colors cursor-pointer ${
                hasScreenAttached
                  ? 'border-amber-500 bg-amber-500/15 text-amber-600 dark:text-amber-300'
                  : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-white/15 dark:bg-white/[0.04] dark:text-slate-300'
              }`}
              aria-label="Share screen context in Live Talk"
            >
              <Camera className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={onToggleMute}
              aria-label={voiceMuted ? 'Unmute TOSH voice' : 'Mute TOSH voice'}
              className="inline-flex h-[42px] w-[42px] items-center justify-center rounded-full border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-white/15 dark:bg-white/[0.04] dark:text-slate-300 transition-colors cursor-pointer"
            >
              {voiceMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>
          </div>

          <div className="flex items-center gap-2">
            {coreState === 'speaking' && (
              <button
                type="button"
                onClick={() => {
                  onStopSpeaking();
                  if (!isListening) {
                    setTimeout(() => onStartListening(), 120);
                  }
                }}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700 dark:bg-sky-400 dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Mic className="h-4 w-4" />
                <span>Interrupt</span>
              </button>
            )}

            {isListening ? (
              <button
                type="button"
                onClick={onStopListening}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-amber-600 px-5 py-2 text-xs font-semibold text-white hover:bg-amber-700 dark:bg-amber-500 dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>Stop Mic</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={coreState === 'processing'}
                onClick={onStartListening}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-slate-900 px-5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
              >
                {coreState === 'processing' ? (
                  <>
                    <MicOff className="h-4 w-4" />
                    <span>Thinking...</span>
                  </>
                ) : (
                  <>
                    <Mic className="h-4 w-4" />
                    <span>Speak</span>
                  </>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-red-600/15 px-4 py-2 text-xs font-semibold text-red-700 hover:bg-red-600/25 dark:text-red-300 transition-colors cursor-pointer whitespace-nowrap"
            >
              <span>End</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
