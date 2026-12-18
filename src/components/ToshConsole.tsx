import { FormEvent, useEffect, useRef } from 'react';
import {
  AudioLines,
  Camera,
  Check,
  ExternalLink,
  Laptop,
  MapPin,
  MessageSquare,
  Mic,
  Phone,
  Radio,
  RotateCcw,
  Send,
  ShieldAlert,
  Smartphone,
  Square,
  Sun,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  AppId,
  ConversationTurn,
  DeviceTarget,
} from '../types/tosh';
import { sanitizeActionUrl } from '../utils/assistantHelpers';
import { AcousticCore, CoreState, ProteusEmblem } from './AcousticCore';
import { PhoneBridgeConfig } from './DeviceBridgeCard';

interface ToshConsoleProps {
  coreState: CoreState;
  amplitude: number;
  voiceMuted: boolean;
  onToggleMute: () => void;
  wakeWordEnabled: boolean;
  onToggleWakeWord: () => void;
  onRequestDailyBriefing: () => void;
  deviceTarget: DeviceTarget;
  onChangeDevice: (target: DeviceTarget) => void;
  turns: ConversationTurn[];
  inputValue: string;
  onInputChange: (val: string) => void;
  onSubmitCommand: (text?: string) => void;
  isListening: boolean;
  onToggleVoice: () => void;
  onOpenLiveTalk: () => void;
  attachedScreenFrame: string | null;
  onAttachScreenFrame: () => void;
  onClearScreenFrame: () => void;
  onResolveAuth: (turnId: string, reqId: string, appId: AppId, granted: boolean, pendingPrompt: string) => void;
  isProcessing: boolean;
  phoneBridge?: PhoneBridgeConfig;
}

const STARTER_COMMANDS = [
  'Set a 5 minute timer for coffee and check weather at home',
  'Remember that my favorite workspace brightness is 85%',
  'Organize my Downloads folder by file category',
  'Directions to the nearest coffee shop',
];

const STATE_LABEL: Record<CoreState, string> = {
  standby: 'Standby · Ready for voice or text',
  listening: 'Always listening · Press Stop to end',
  processing: 'Executing system plan',
  speaking: 'Speaking · Speak anytime to interrupt',
};

export function ToshConsole({
  coreState,
  amplitude,
  voiceMuted,
  onToggleMute,
  wakeWordEnabled,
  onToggleWakeWord,
  onRequestDailyBriefing,
  deviceTarget,
  onChangeDevice,
  turns,
  inputValue,
  onInputChange,
  onSubmitCommand,
  isListening,
  onToggleVoice,
  onOpenLiveTalk,
  attachedScreenFrame,
  onAttachScreenFrame,
  onClearScreenFrame,
  onResolveAuth,
  isProcessing,
  phoneBridge,
}: ToshConsoleProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [turns, isProcessing]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if ((!inputValue.trim() && !attachedScreenFrame) || isProcessing) return;
    onSubmitCommand();
  };

  return (
    <aside className="flex h-full flex-col rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-[#12151C]">
      {/* Acoustic Core Header */}
      <div className="flex items-center justify-between gap-4 border-b border-slate-200 px-4 py-3.5 dark:border-white/10">
        <div className="flex items-center gap-3 min-w-0">
          <AcousticCore state={coreState} amplitude={amplitude} />
          <div className="min-w-0">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-[#F3F5F8] truncate">
              TOSH Core
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {STATE_LABEL[coreState]}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onOpenLiveTalk}
            title="Open full-screen TOSH Live Talk popup"
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-500/20 dark:text-amber-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <AudioLines className="h-3.5 w-3.5" />
            <span>Live</span>
          </button>

          <button
            type="button"
            onClick={onToggleMute}
            aria-label={voiceMuted ? 'Unmute TOSH voice output' : 'Mute TOSH voice output'}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {voiceMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
            <span>{voiceMuted ? 'Muted' : 'Voice On'}</span>
          </button>
        </div>
      </div>

      {/* Live Speaking Indicator Banner with Rotating Proteus Icon */}
      {coreState === 'speaking' && (
        <div className="flex items-center justify-between gap-3 border-b border-sky-500/25 bg-sky-500/10 px-4 py-2 text-xs text-sky-900 dark:text-sky-200">
          <div className="flex items-center gap-2.5 min-w-0">
            <ProteusEmblem
              spinning={true}
              speed={2.1 + amplitude * 1.5}
              size={24}
              activeColor="#38BDF8"
              coreColor="#F59E0B"
            />
            <span className="truncate font-medium">
              {isListening
                ? 'TOSH is speaking — talk anytime to interrupt'
                : 'TOSH is speaking'}
            </span>
          </div>
        </div>
      )}

      {/* Scrollable Feed */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
        {turns.length === 0 ? (
          <div className="space-y-4 py-4">
            <div className="space-y-1.5">
              <p className="text-sm font-medium text-slate-900 dark:text-[#F3F5F8]">
                Direct your workstation or phone
              </p>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                Speak naturally or type multi-step requests. TOSH adjusts OS settings, remembers preferences, runs routines, inspects screens, and organizes permitted files.
              </p>
            </div>
            <button
              type="button"
              disabled={isProcessing}
              onClick={onRequestDailyBriefing}
              className="w-full flex items-center justify-center gap-2 rounded-lg bg-amber-600 px-3.5 py-2.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50 dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400 transition-colors cursor-pointer"
            >
              <Sun className="h-3.5 w-3.5" />
              <span>Generate AI Daily Briefing</span>
            </button>
            <div className="space-y-2">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Quick commands
              </p>
              <div className="grid gap-2">
                {STARTER_COMMANDS.map((cmd) => (
                  <button
                    key={cmd}
                    type="button"
                    onClick={() => onSubmitCommand(cmd)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5 text-left text-xs text-slate-700 hover:border-amber-500/50 hover:bg-amber-50/50 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-300 dark:hover:border-amber-500/40 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
                  >
                    {cmd}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          turns.map((turn, idx) => {
            const prevUserTurn =
              turn.error && idx > 0 && turns[idx - 1]?.role === 'user' ? turns[idx - 1] : null;
            return (
            <div key={turn.id} className="space-y-2">
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {turn.role === 'user' ? 'You' : 'TOSH'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="uppercase">{turn.deviceTarget}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{turn.timestamp}</span>
              </div>

              {turn.screenThumbnail && (
                <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-white/10">
                  <img
                    src={turn.screenThumbnail}
                    alt="Attached screen frame"
                    referrerPolicy="no-referrer"
                    className="max-h-36 w-full object-cover"
                  />
                </div>
              )}

              <p
                className={`text-sm leading-relaxed ${
                  turn.error
                    ? 'text-red-600 dark:text-red-400'
                    : turn.needsClarification
                    ? 'text-amber-800 dark:text-amber-300'
                    : turn.role === 'user'
                    ? 'text-slate-900 dark:text-[#F3F5F8]'
                    : 'text-slate-700 dark:text-slate-200'
                }`}
              >
                {turn.error || turn.text}
              </p>

              {turn.error && prevUserTurn && (
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => onSubmitCommand(prevUserTurn.text)}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-white/15 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Retry Command</span>
                </button>
              )}

              {/* Executed / Failed / Queued Tool Actions */}
              {turn.executedActions && turn.executedActions.length > 0 && (
                <div className="space-y-2">
                  <div className="rounded-lg border border-slate-200 bg-slate-50/80 divide-y divide-slate-200 dark:border-white/10 dark:bg-white/[0.03] dark:divide-white/10">
                    {turn.executedActions.map((act) => (
                      <div key={act.id} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                        <span className="text-slate-800 dark:text-slate-200 truncate">{act.summary}</span>
                        <span
                          className={`font-mono text-[11px] shrink-0 tabular-nums ${
                            act.status === 'failed'
                              ? 'text-red-600 dark:text-red-400'
                              : act.status === 'queued'
                              ? 'text-sky-600 dark:text-sky-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {act.status === 'failed'
                            ? 'Not Found'
                            : act.status === 'queued'
                            ? 'Sent to PC'
                            : 'Executed'}
                        </span>
                      </div>
                    ))}
                  </div>
                  {turn.deviceTarget === 'phone' && phoneBridge?.iosShortcutEnabled && (
                    <a
                      href={`shortcuts://run-shortcut?name=${encodeURIComponent(
                        phoneBridge.iosShortcutName.trim() || 'TOSH-Action'
                      )}&input=text&text=${encodeURIComponent(
                        JSON.stringify(
                          turn.executedActions.map((a) => ({
                            tool: a.tool,
                            appId: a.appId,
                            payload: a.payload,
                          }))
                        )
                      )}`}
                      className="inline-flex min-h-[32px] items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-700 hover:bg-sky-500/20 dark:text-sky-300 transition-colors"
                    >
                      <Smartphone className="h-3 w-3" />
                      <span>Run on iPhone Shortcut</span>
                    </a>
                  )}
                </div>
              )}

              {/* App Authorization Prompts */}
              {turn.authorizationRequests &&
                turn.authorizationRequests.map((req) => (
                  <div
                    key={req.id}
                    className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 space-y-2.5"
                  >
                    <div className="flex items-start gap-2.5">
                      <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                      <div className="space-y-0.5 text-xs">
                        <p className="font-semibold text-slate-900 dark:text-white">
                          Permission required: {req.appName}
                        </p>
                        <p className="text-slate-700 dark:text-slate-300">{req.reason}</p>
                      </div>
                    </div>
                    {req.resolved ? (
                      <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        {req.resolved === 'granted' ? 'Access granted and queued.' : 'Access denied.'}
                      </p>
                    ) : (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onResolveAuth(turn.id, req.id, req.appId, true, req.pendingPrompt)}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <Check className="h-3.5 w-3.5" />
                          <span>Grant Access</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onResolveAuth(turn.id, req.id, req.appId, false, req.pendingPrompt)}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/15 dark:bg-transparent dark:text-slate-300 dark:hover:bg-white/5 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <X className="h-3.5 w-3.5" />
                          <span>Deny</span>
                        </button>
                      </div>
                    )}
                  </div>
                ))}

              {/* Safe Siri Action Links (Calls, SMS, WhatsApp, Maps, URLs) */}
              {turn.actionLinks && turn.actionLinks.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {turn.actionLinks.map((lnk, idx) => {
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
                    const isExternalWeb = safeHref.startsWith('http');
                    return (
                      <a
                        key={`${safeHref}-${idx}`}
                        href={safeHref}
                        target={isExternalWeb ? '_blank' : undefined}
                        rel={isExternalWeb ? 'noreferrer' : undefined}
                        className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-500/20 dark:text-amber-300 transition-colors"
                      >
                        <Icon className="h-3.5 w-3.5 shrink-0" />
                        <span>{lnk.label}</span>
                      </a>
                    );
                  })}
                </div>
              )}

              {/* Web Search Citations */}
              {turn.citations && turn.citations.length > 0 && (
                <div className="space-y-1 pt-1">
                  <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Sources</p>
                  <div className="flex flex-col gap-1">
                    {turn.citations.map((c, idx) => {
                      const safeUri = sanitizeActionUrl(c.uri);
                      if (!safeUri) return null;
                      return (
                        <a
                          key={`${safeUri}-${idx}`}
                          href={safeUri}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 text-xs text-amber-700 hover:underline dark:text-amber-400 truncate"
                        >
                          <ExternalLink className="h-3 w-3 shrink-0" />
                          <span className="truncate">{c.title}</span>
                        </a>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Contextual Follow-up Suggestions */}
              {turn.role === 'tosh' && turn.suggestions && turn.suggestions.length > 0 && idx === turns.length - 1 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {turn.suggestions.map((sug) => (
                    <button
                      key={sug}
                      type="button"
                      disabled={isProcessing}
                      onClick={() => onSubmitCommand(sug)}
                      className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:border-amber-500/50 hover:bg-amber-50/60 disabled:opacity-40 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:border-amber-500/40 cursor-pointer transition-colors"
                    >
                      {sug}
                    </button>
                  ))}
                </div>
              )}
            </div>
            );
          })
        )}

        {isProcessing && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-semibold text-slate-800 dark:text-slate-200">TOSH</span>
              <span aria-hidden="true">·</span>
              <span>Processing</span>
            </div>
            <div className="h-3 w-40 animate-pulse rounded bg-slate-200 dark:bg-white/10" />
          </div>
        )}
      </div>

      {/* Bottom Command Input */}
      <form
        onSubmit={handleSubmit}
        className="border-t border-slate-200 p-3.5 space-y-2.5 dark:border-white/10"
      >
        {attachedScreenFrame && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="flex items-center gap-2.5 min-w-0">
              <img
                src={attachedScreenFrame}
                alt="Screen frame ready to inspect"
                referrerPolicy="no-referrer"
                className="h-10 w-16 rounded object-cover shrink-0"
              />
              <span className="text-xs text-slate-700 dark:text-slate-300 truncate">
                Screen snapshot attached
              </span>
            </div>
            <button
              type="button"
              onClick={onClearScreenFrame}
              aria-label="Remove attached screen snapshot"
              className="rounded-md p-1.5 text-slate-500 hover:bg-slate-200 dark:hover:bg-white/10 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          <div
            role="group"
            aria-label="Target device"
            className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-white/[0.05]"
          >
            <button
              type="button"
              onClick={() => onChangeDevice('pc')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                deviceTarget === 'pc'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E232E] dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Laptop className="h-3.5 w-3.5" />
              <span>PC</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeDevice('phone')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                deviceTarget === 'phone'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E232E] dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Smartphone className="h-3.5 w-3.5" />
              <span>Phone</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onToggleWakeWord}
              title="Enable hands-free Hey TOSH wake word detection"
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                wakeWordEnabled
                  ? 'border-sky-500/50 bg-sky-500/15 text-sky-700 dark:text-sky-300'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:text-slate-400 dark:hover:bg-white/5'
              }`}
            >
              <Radio className="h-3 w-3" />
              <span>{wakeWordEnabled ? 'Hey TOSH On' : 'Wake Word'}</span>
            </button>

            <button
              type="button"
              onClick={onAttachScreenFrame}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Camera className="h-3.5 w-3.5" />
              <span>Screen</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleVoice}
            aria-label={isListening ? 'Stop live voice session' : 'Start live voice session'}
            className={`inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border transition-colors shrink-0 cursor-pointer whitespace-nowrap ${
              isListening
                ? 'border-amber-500 bg-amber-500 px-3 text-xs font-semibold text-slate-950 hover:bg-amber-400'
                : 'w-10 border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/10'
            }`}
          >
            {isListening ? (
              <>
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>Stop</span>
              </>
            ) : (
              <Mic className="h-4 w-4" />
            )}
          </button>

          <input
            type="text"
            value={inputValue}
            onChange={(e) => onInputChange(e.target.value)}
            placeholder={`Command TOSH on ${deviceTarget === 'pc' ? 'Workstation PC' : 'Mobile Phone'}...`}
            className="h-10 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-[#F3F5F8] dark:placeholder:text-slate-500"
          />

          <button
            type="submit"
            disabled={(!inputValue.trim() && !attachedScreenFrame) || isProcessing}
            aria-label="Send command"
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-amber-600 px-3.5 text-sm font-medium text-white hover:bg-amber-700 disabled:opacity-40 dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400 transition-colors shrink-0 cursor-pointer disabled:cursor-not-allowed"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
      </form>
    </aside>
  );
}
