import { Mic, Square, VolumeX } from 'lucide-react';
import { CoreState, ProteusEmblem } from './AcousticCore';

interface ToshVoiceHudProps {
  hidden?: boolean;
  coreState: CoreState;
  isListening: boolean;
  amplitude: number;
  liveTranscript: string;
  lastSpokenText: string;
  wakeWordEnabled: boolean;
  onStopListening: () => void;
  onStopSpeaking: () => void;
  onStartVoice: () => void;
}

const BAR_WEIGHTS = [0.35, 0.58, 0.82, 1, 0.72, 0.94, 0.85, 0.62, 0.9, 0.75, 0.48, 0.36];

export function ToshVoiceHud({
  hidden,
  coreState,
  isListening,
  amplitude,
  liveTranscript,
  lastSpokenText,
  wakeWordEnabled,
  onStopListening,
  onStopSpeaking,
  onStartVoice,
}: ToshVoiceHudProps) {
  if (hidden) return null;
  const isVisible = coreState !== 'standby' || isListening;

  if (!isVisible && !wakeWordEnabled) return null;

  if (!isVisible && wakeWordEnabled) {
    return (
      <div className="pointer-events-none fixed bottom-4 left-1/2 z-30 -translate-x-1/2 px-4">
        <button
          type="button"
          onClick={onStartVoice}
          className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-slate-300/80 bg-white/90 px-3.5 py-1.5 text-xs font-medium text-slate-800 shadow-lg backdrop-blur-md hover:border-amber-500/60 dark:border-white/15 dark:bg-[#12151C]/90 dark:text-slate-100 transition-colors cursor-pointer"
        >
          <ProteusEmblem spinning={false} size={18} activeColor="#38BDF8" coreColor="#F59E0B" />
          <span>Say &ldquo;Hey TOSH&rdquo; or click to start always-listening</span>
          <Mic className="h-3.5 w-3.5 text-amber-500" />
        </button>
      </div>
    );
  }

  const activeColor =
    coreState === 'speaking' ? '#38BDF8' : coreState === 'processing' ? '#E59A3C' : '#60A5FA';
  const boost = Math.max(0.18, amplitude);

  const headingText =
    coreState === 'speaking'
      ? isListening
        ? 'TOSH speaking · Mic still listening'
        : 'TOSH speaking'
      : coreState === 'processing'
      ? isListening
        ? 'TOSH thinking · Mic still listening'
        : 'TOSH is thinking'
      : 'TOSH always listening';

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed bottom-4 left-1/2 z-30 w-[calc(100%-2rem)] max-w-lg -translate-x-1/2"
    >
      <div className="pointer-events-auto flex items-center gap-3.5 rounded-2xl border border-slate-300/80 bg-white/95 px-4 py-3 text-slate-900 shadow-2xl backdrop-blur-xl dark:border-white/15 dark:bg-[#12151C]/95 dark:text-[#F3F5F8]">
        <div className="relative flex h-11 w-11 shrink-0 items-center justify-center">
          <ProteusEmblem
            spinning={true}
            speed={coreState === 'speaking' ? 2.4 : coreState === 'processing' ? 2.8 : 1.5}
            size={42}
            activeColor={activeColor}
            coreColor="#F59E0B"
          />
        </div>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-display text-xs font-semibold tracking-wide text-slate-900 dark:text-white truncate">
              {headingText}
            </span>

            <div className="flex h-4 items-center gap-0.5 shrink-0" aria-hidden="true">
              {BAR_WEIGHTS.map((w, idx) => {
                const scale =
                  coreState === 'processing'
                    ? 0.35 + ((idx % 3) * 0.22)
                    : Math.min(1, 0.16 + boost * w * 0.95);
                return (
                  <span
                    key={idx}
                    style={{ transform: `scaleY(${scale.toFixed(2)})` }}
                    className={`h-3.5 w-0.5 origin-center rounded-full transition-transform duration-100 ${
                      coreState === 'speaking'
                        ? 'bg-sky-500'
                        : coreState === 'processing'
                        ? 'bg-amber-500'
                        : 'bg-blue-500'
                    }`}
                  />
                );
              })}
            </div>
          </div>

          <p className="truncate text-xs text-slate-600 dark:text-slate-300">
            {liveTranscript
              ? liveTranscript
              : coreState === 'speaking'
              ? isListening
                ? 'Speak anytime to interrupt, or click Stop when done...'
                : lastSpokenText || 'Audio response active'
              : coreState === 'processing'
              ? 'Coordinating tools & response...'
              : 'Always listening — speak commands anytime until you click Stop...'}
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {coreState === 'speaking' && (
            <button
              type="button"
              onClick={onStopSpeaking}
              aria-label="Interrupt TOSH voice"
              title="Interrupt TOSH speech (keep listening)"
              className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-300 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/10 cursor-pointer whitespace-nowrap"
            >
              <VolumeX className="h-3.5 w-3.5" />
              <span>Interrupt</span>
            </button>
          )}
          {isListening && (
            <button
              type="button"
              onClick={onStopListening}
              aria-label="Stop always listening"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-600 px-3 text-xs font-semibold text-white hover:bg-amber-700 dark:bg-amber-500 dark:text-slate-950 cursor-pointer whitespace-nowrap"
            >
              <Square className="h-3 w-3 fill-current" />
              <span>Stop</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
