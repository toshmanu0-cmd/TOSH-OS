import { FormEvent, useEffect, useRef, useState } from 'react';
import {
  AlarmClock,
  BatteryCharging,
  BatteryFull,
  BatteryLow,
  BatteryMedium,
  Bluetooth,
  Calendar,
  Clock,
  Folder,
  Globe,
  Lock,
  Mail,
  MessageSquare,
  Moon,
  Music,
  Pause,
  Phone,
  Play,
  Plus,
  SkipForward,
  Sparkles,
  StickyNote,
  Sun,
  Terminal,
  Trash2,
  Unlock,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  USER_AVATAR_URL,
  WALLPAPER_URL,
} from '../data/initialState';
import {
  AppId,
  AppModule,
  AutomationRoutine,
  CalendarEvent,
  CallLogEntry,
  Contact,
  DailyBriefingData,
  DeviceTarget,
  EmailMessage,
  ExecutedAction,
  MediaTrack,
  NoteItem,
  SynchronizedDeviceTelemetry,
  SystemSettings,
  TaskItem,
  TimerAlarmItem,
  VirtualFile,
} from '../types/tosh';
import { formatCountdown, sanitizeActionUrl } from '../utils/assistantHelpers';
import { BridgeStatusInfo } from './DeviceBridgeCard';

interface OverviewWorkspaceProps {
  deviceTarget: DeviceTarget;
  onChangeDevice: (target: DeviceTarget) => void;
  settings: SystemSettings;
  onUpdateSettings: (patch: Partial<SystemSettings>) => void;
  apps: AppModule[];
  files: VirtualFile[];
  emails: EmailMessage[];
  events: CalendarEvent[];
  tasks: TaskItem[];
  notes: NoteItem[];
  timers: TimerAlarmItem[];
  onToggleTimer: (id: string) => void;
  onDismissTimer: (id: string) => void;
  mediaTracks: MediaTrack[];
  activeTrackIndex: number;
  isMediaPlaying: boolean;
  onToggleMediaPlay: () => void;
  onNextTrack: () => void;
  terminalLines: string[];
  onRunTerminalCmd: (cmd: string) => void;
  onClearTerminal: () => void;
  bridgeStatus?: BridgeStatusInfo | null;
  actionLog: ExecutedAction[];
  onQuickCommand: (prompt: string) => void;
  routines: AutomationRoutine[];
  onRunRoutine: (routine: AutomationRoutine) => void;
  onBuildRoutine: (goal: string) => Promise<void>;
  onDeleteRoutine: (id: string) => void;
  briefing: DailyBriefingData | null;
  briefingLoading: boolean;
  onGenerateBriefing: () => Promise<void>;
  onSpeakBriefing: (text: string) => void;
  contacts?: Contact[];
  callHistory?: CallLogEntry[];
  onCallContact?: (target: { id?: string; name: string; phone: string }) => void;
  onAddContact?: (contact: Omit<Contact, 'id'>) => void;
  telemetry: SynchronizedDeviceTelemetry;
  viewportRef: React.RefObject<HTMLDivElement | null>;
}

const DOCK_APPS: Array<{ id: AppId; label: string; icon: typeof Terminal }> = [
  { id: 'phone', label: 'Phone', icon: Phone },
  { id: 'terminal', label: 'Terminal', icon: Terminal },
  { id: 'files', label: 'Files', icon: Folder },
  { id: 'calendar', label: 'Calendar', icon: Calendar },
  { id: 'notes', label: 'Notes', icon: StickyNote },
  { id: 'mail', label: 'Mail', icon: Mail },
  { id: 'media', label: 'Media', icon: Music },
];

export function OverviewWorkspace({
  deviceTarget,
  onChangeDevice,
  settings,
  onUpdateSettings,
  apps,
  files,
  emails,
  events,
  tasks,
  notes,
  timers,
  onToggleTimer,
  onDismissTimer,
  mediaTracks,
  activeTrackIndex,
  isMediaPlaying,
  onToggleMediaPlay,
  onNextTrack,
  terminalLines,
  onRunTerminalCmd,
  onClearTerminal,
  bridgeStatus,
  actionLog,
  onQuickCommand,
  routines,
  onRunRoutine,
  onBuildRoutine,
  onDeleteRoutine,
  briefing,
  briefingLoading,
  onGenerateBriefing,
  onSpeakBriefing,
  contacts = [],
  callHistory = [],
  onCallContact,
  onAddContact,
  telemetry,
  viewportRef,
}: OverviewWorkspaceProps) {
  const [wallpaperBroken, setWallpaperBroken] = useState(false);
  const [avatarBroken, setAvatarBroken] = useState(false);
  const [termInput, setTermInput] = useState('');
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [showRoutineForm, setShowRoutineForm] = useState(false);
  const [routineGoal, setRoutineGoal] = useState('');
  const [phoneQuery, setPhoneQuery] = useState('');
  const [showQuickContactForm, setShowQuickContactForm] = useState(false);
  const [quickName, setQuickName] = useState('');
  const [quickPhone, setQuickPhone] = useState('');
  const [buildingRoutine, setBuildingRoutine] = useState(false);
  const termScrollRef = useRef<HTMLDivElement | null>(null);

  const activeTrack = mediaTracks[activeTrackIndex] || mediaTracks[0];
  const mailAuthorized = apps.find((a) => a.id === 'mail')?.authorized ?? false;
  const activeWin = settings.activeWindow;

  const brightnessCss = Math.max(0.25, telemetry.brightnessPct / 100);

  useEffect(() => {
    if (termScrollRef.current) {
      termScrollRef.current.scrollTop = termScrollRef.current.scrollHeight;
    }
  }, [terminalLines, activeWin]);

  const handleTerminalSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cmd = termInput.trim();
    if (!cmd) return;
    setCmdHistory((prev) => [cmd, ...prev.filter((c) => c !== cmd)].slice(0, 30));
    setHistoryIndex(-1);
    onRunTerminalCmd(cmd);
    setTermInput('');
  };

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-[#F3F5F8]">
            Device Command Center
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Live state mirror for your active PC workstation and mobile handset.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1 dark:bg-white/[0.06]">
          <button
            type="button"
            onClick={() => onChangeDevice('pc')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              deviceTarget === 'pc'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E232E] dark:text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            Workstation PC
          </button>
          <button
            type="button"
            onClick={() => onChangeDevice('phone')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              deviceTarget === 'phone'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E232E] dark:text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            Mobile Phone
          </button>
        </div>
      </div>

      {/* Active Siri Timers & Alarms Bar */}
      {timers.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {timers.map((tm) => (
            <div
              key={tm.id}
              className={`flex items-center gap-2.5 rounded-lg border px-3 py-2 text-xs ${
                tm.completed
                  ? 'animate-pulse border-amber-500 bg-amber-500/20 text-amber-900 dark:text-amber-200'
                  : 'border-slate-200 bg-white text-slate-800 dark:border-white/10 dark:bg-[#12151C] dark:text-slate-100'
              }`}
            >
              <AlarmClock className="h-3.5 w-3.5 text-amber-500 shrink-0" />
              <span className="font-medium">{tm.label}</span>
              <span className="font-mono font-semibold tabular-nums">
                {tm.completed ? 'Done!' : formatCountdown(tm.remainingSeconds)}
              </span>
              {!tm.completed && (
                <button
                  type="button"
                  onClick={() => onToggleTimer(tm.id)}
                  className="rounded px-1.5 py-0.5 text-[11px] bg-slate-100 hover:bg-slate-200 dark:bg-white/10 dark:hover:bg-white/20 cursor-pointer"
                >
                  {tm.running ? 'Pause' : 'Resume'}
                </button>
              )}
              <button
                type="button"
                onClick={() => onDismissTimer(tm.id)}
                aria-label={`Dismiss ${tm.label}`}
                className="rounded p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Live Device Viewport */}
      <div className="flex justify-center">
        <div
          ref={viewportRef}
          style={{ filter: `brightness(${brightnessCss})` }}
          className={`relative overflow-hidden rounded-xl border border-slate-300 bg-slate-900 text-white transition-all duration-200 dark:border-white/15 ${
            deviceTarget === 'phone' ? 'w-full max-w-[380px]' : 'w-full'
          }`}
        >
          {/* Wallpaper Layer */}
          {!wallpaperBroken ? (
            <img
              src={WALLPAPER_URL}
              alt="Device desktop backdrop"
              referrerPolicy="no-referrer"
              onError={() => setWallpaperBroken(true)}
              className="absolute inset-0 h-full w-full object-cover opacity-55"
            />
          ) : (
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-gradient-to-br from-slate-900 via-slate-800 to-amber-950/40"
            />
          )}

          {/* Measured Scrim & Night Shift Overlay */}
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-b from-black/70 via-black/45 to-black/80"
          />
          {settings.nightShift && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-amber-500/20 mix-blend-multiply"
            />
          )}

          {/* Device OS Status Bar (synchronized clock, connections, and battery) */}
          <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-black/45 px-4 py-2 text-xs text-slate-200 backdrop-blur-md">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="font-mono font-semibold text-white tabular-nums">
                {telemetry.timeString}
              </span>
              <span className="text-slate-400" aria-hidden="true">·</span>
              <span className="font-medium text-white truncate">
                {deviceTarget === 'pc' ? 'Workstation OS' : 'TOSH Mobile'}
              </span>
              <span className="text-slate-400 hidden sm:inline" aria-hidden="true">·</span>
              <span className="capitalize text-slate-300 hidden sm:inline">{settings.powerMode}</span>
            </div>

            <div className="flex items-center gap-2 font-mono tabular-nums">
              <span
                title={`Display brightness (${telemetry.brightnessSource === 'pc-bridge' ? 'PC Hardware' : 'Profile'})`}
                className="hidden sm:inline-flex items-center gap-1 px-1 text-slate-300"
              >
                <Sun className="h-3.5 w-3.5 text-amber-300" />
                <span className="text-[11px]">{telemetry.brightnessPct}%</span>
              </span>

              <span
                title={`Master volume (${telemetry.volumeSource === 'pc-bridge' ? 'PC Hardware' : 'Profile'})`}
                className="hidden sm:inline-flex items-center gap-1 px-1 text-slate-300"
              >
                {telemetry.volumeMuted ? (
                  <VolumeX className="h-3.5 w-3.5 text-slate-400" />
                ) : (
                  <Volume2 className="h-3.5 w-3.5 text-sky-300" />
                )}
                <span className="text-[11px]">{telemetry.volumeMuted ? 'Muted' : `${telemetry.volumePct}%`}</span>
              </span>

              <button
                type="button"
                onClick={() => onUpdateSettings({ doNotDisturb: !settings.doNotDisturb })}
                title={settings.doNotDisturb ? 'Disable Do Not Disturb' : 'Enable Do Not Disturb'}
                aria-label="Toggle Do Not Disturb"
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors cursor-pointer ${
                  settings.doNotDisturb
                    ? 'bg-amber-500/20 text-amber-300'
                    : 'text-slate-400 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Moon className="h-3.5 w-3.5" />
                {settings.doNotDisturb && <span>DND</span>}
              </button>

              <button
                type="button"
                onClick={() => onUpdateSettings({ wifi: !settings.wifi })}
                title={
                  telemetry.wifiConnected
                    ? `Wi-Fi: ${telemetry.wifiSsid}${telemetry.wifiSignalPct !== null ? ` (${telemetry.wifiSignalPct}%)` : ''}`
                    : settings.wifi
                    ? 'Wi-Fi enabled (Offline)'
                    : 'Turn Wi-Fi On'
                }
                aria-label={settings.wifi ? 'Turn Wi-Fi Off' : 'Turn Wi-Fi On'}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors cursor-pointer ${
                  settings.wifi && telemetry.online
                    ? 'bg-emerald-500/15 text-white hover:bg-emerald-500/25'
                    : 'bg-red-500/20 text-slate-300 hover:text-white'
                }`}
              >
                {settings.wifi && telemetry.online ? (
                  <Wifi className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <WifiOff className="h-3.5 w-3.5 text-red-400" />
                )}
                <span className="text-[10px]">
                  {!settings.wifi
                    ? 'Off'
                    : !telemetry.online
                    ? 'Offline'
                    : telemetry.wifiSignalPct !== null
                    ? `${telemetry.wifiSignalPct}%`
                    : telemetry.effectiveType
                    ? telemetry.effectiveType.toUpperCase()
                    : 'Wi-Fi'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => onUpdateSettings({ bluetooth: !settings.bluetooth })}
                title={telemetry.bluetoothEnabled ? 'Turn Bluetooth Off' : 'Turn Bluetooth On'}
                aria-label={telemetry.bluetoothEnabled ? 'Turn Bluetooth Off' : 'Turn Bluetooth On'}
                className={`inline-flex items-center rounded p-1 transition-colors cursor-pointer ${
                  telemetry.bluetoothEnabled ? 'text-sky-300 hover:bg-white/10' : 'text-slate-500 hover:bg-white/10'
                }`}
              >
                <Bluetooth className="h-3.5 w-3.5" />
              </button>

              <span
                title={telemetry.batteryLifeLabel}
                className="inline-flex items-center gap-1 pl-1"
              >
                {telemetry.charging ? (
                  <BatteryCharging className="h-3.5 w-3.5 text-emerald-400" />
                ) : (telemetry.batteryPct ?? settings.batteryPct) <= 20 ? (
                  <BatteryLow className="h-3.5 w-3.5 text-red-400" />
                ) : (telemetry.batteryPct ?? settings.batteryPct) <= 65 ? (
                  <BatteryMedium className="h-3.5 w-3.5 text-amber-300" />
                ) : (
                  <BatteryFull className="h-3.5 w-3.5 text-emerald-400" />
                )}
                <span>
                  {telemetry.batteryPct !== null ? `${telemetry.batteryPct}%` : `${settings.batteryPct}%`}
                </span>
              </span>
            </div>
          </div>

          {/* Main Device Content */}
          <div className="relative z-10 p-4 sm:p-5 space-y-4 min-h-[360px]">
            {settings.screenLock ? (
              <div className="flex min-h-[310px] flex-col items-center justify-center space-y-4 text-center">
                <Lock className="h-8 w-8 text-amber-400" />
                <div className="space-y-1">
                  <p className="font-display text-lg font-semibold text-white">Screen Locked</p>
                  <p className="text-xs text-slate-300">
                    Say &ldquo;Unlock my screen&rdquo; or click below to resume.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ screenLock: false })}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-white/15 px-4 py-2 text-xs font-medium text-white hover:bg-white/25 transition-colors cursor-pointer"
                >
                  <Unlock className="h-3.5 w-3.5" />
                  <span>Unlock Device</span>
                </button>
              </div>
            ) : (
              <>
                {/* User & Active Window Strip */}
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {!avatarBroken ? (
                      <img
                        src={USER_AVATAR_URL}
                        alt="Workstation owner profile"
                        referrerPolicy="no-referrer"
                        onError={() => setAvatarBroken(true)}
                        className="h-8 w-8 rounded-full object-cover border border-white/20 shrink-0"
                      />
                    ) : (
                      <div className="flex h-8 w-8 items-center justify-center rounded-full bg-amber-500/20 text-xs font-semibold text-amber-300 shrink-0">
                        TM
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-white truncate">toshmanu0@gmail.com</p>
                      <p className="text-[11px] text-slate-300 tabular-nums">
                        Brightness {telemetry.brightnessPct}% · Volume{' '}
                        {telemetry.volumeMuted ? 'Muted' : `${telemetry.volumePct}%`}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Active App Window Frame */}
                <div className="rounded-lg border border-white/15 bg-black/65 backdrop-blur-md p-4 min-h-[215px]">
                  {activeWin === 'terminal' && (
                    <div className="flex flex-col space-y-2.5">
                      <div className="flex items-center justify-between border-b border-white/10 pb-2 text-xs text-slate-300">
                        <span className="font-medium text-white">Interactive Terminal</span>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] text-slate-400">
                            {bridgeStatus?.connected
                              ? `${bridgeStatus.agentHostname || 'pc'} · ${bridgeStatus.agentPlatform || 'host'}`
                              : 'tosh · shell'}
                          </span>
                          <button
                            type="button"
                            onClick={onClearTerminal}
                            className="rounded border border-white/10 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-white/10 cursor-pointer"
                          >
                            Clear
                          </button>
                        </div>
                      </div>

                      <div
                        ref={termScrollRef}
                        className="font-mono text-xs space-y-1 text-slate-200 h-[135px] overflow-y-auto pr-1"
                      >
                        {terminalLines.slice(-60).map((line, i) => (
                          <div
                            key={i}
                            className={`leading-relaxed whitespace-pre-wrap break-words ${
                              line.startsWith('tosh') ? 'text-amber-300' : line.startsWith('[warn]') ? 'text-amber-400' : 'text-slate-200'
                            }`}
                          >
                            {line}
                          </div>
                        ))}
                      </div>

                      <form onSubmit={handleTerminalSubmit} className="flex items-center gap-2 border-t border-white/10 pt-2">
                        <span className="font-mono text-xs text-amber-400 shrink-0">~$</span>
                        <input
                          type="text"
                          value={termInput}
                          onChange={(e) => setTermInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowUp' && cmdHistory.length > 0) {
                              e.preventDefault();
                              const nextIdx = Math.min(cmdHistory.length - 1, historyIndex + 1);
                              setHistoryIndex(nextIdx);
                              setTermInput(cmdHistory[nextIdx]);
                            } else if (e.key === 'ArrowDown') {
                              e.preventDefault();
                              if (historyIndex <= 0) {
                                setHistoryIndex(-1);
                                setTermInput('');
                              } else {
                                const nextIdx = historyIndex - 1;
                                setHistoryIndex(nextIdx);
                                setTermInput(cmdHistory[nextIdx]);
                              }
                            }
                          }}
                          placeholder="Type help, status, ls, cat <file>, sysinfo, timer 5m, wifi off..."
                          className="flex-1 bg-transparent font-mono text-xs text-white placeholder:text-slate-500 focus:outline-none"
                        />
                        <button
                          type="submit"
                          className="rounded bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400 cursor-pointer"
                        >
                          Run
                        </button>
                      </form>
                    </div>
                  )}

                  {activeWin === 'files' && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between border-b border-white/10 pb-2 text-xs text-slate-300">
                        <span className="font-medium text-white">File Explorer</span>
                        <span className="font-mono text-[11px] tabular-nums">{files.length} items</span>
                      </div>
                      <div className="divide-y divide-white/10 max-h-[155px] overflow-y-auto">
                        {files.slice(0, 6).map((f) => (
                          <div key={f.id} className="flex items-center justify-between py-1.5 text-xs">
                            <span className="text-slate-100 truncate pr-2">{f.name}</span>
                            <span className="text-slate-400 shrink-0">
                              {f.folder}
                              {f.subPath ? `/${f.subPath}` : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {activeWin === 'calendar' && (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between border-b border-white/10 pb-2 text-xs text-slate-300">
                        <span className="font-medium text-white">Today&apos;s Agenda & Tasks</span>
                        <span className="font-mono text-[11px] tabular-nums">
                          {events.length} events · {tasks.filter((t) => !t.done).length} open
                        </span>
                      </div>
                      <div className="space-y-1.5 max-h-[155px] overflow-y-auto">
                        {events.slice(0, 4).map((ev) => (
                          <div key={ev.id} className="flex items-center justify-between gap-2 text-xs">
                            <span className="text-slate-100 truncate">{ev.title}</span>
                            <span className="font-mono text-[11px] text-amber-300 shrink-0 tabular-nums">
                              {ev.time}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {activeWin === 'notes' && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between border-b border-white/10 pb-2 text-xs text-slate-300">
                        <span className="font-medium text-white">Notes & Lists</span>
                        <span className="font-mono text-[11px] tabular-nums">{notes.length} notes</span>
                      </div>
                      {notes.length === 0 ? (
                        <p className="py-6 text-center text-xs text-slate-400">
                          No notes yet. Tell TOSH &ldquo;Create a note called Groceries&rdquo;.
                        </p>
                      ) : (
                        <div className="divide-y divide-white/10 max-h-[155px] overflow-y-auto">
                          {notes.slice(0, 4).map((n) => (
                            <div key={n.id} className="py-1.5 space-y-0.5 text-xs">
                              <div className="flex items-center justify-between">
                                <span className="font-medium text-white truncate">{n.title}</span>
                                <span className="font-mono text-[10px] text-slate-400">{n.updatedAt}</span>
                              </div>
                              <p className="text-slate-300 line-clamp-2 whitespace-pre-wrap">{n.content}</p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {activeWin === 'mail' && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between border-b border-white/10 pb-2 text-xs text-slate-300">
                        <span className="font-medium text-white">Mail & Comms</span>
                        <span className="text-[11px] text-slate-400">
                          {mailAuthorized ? 'Authorized' : 'Restricted'}
                        </span>
                      </div>
                      {!mailAuthorized ? (
                        <div className="py-5 text-center space-y-2">
                          <p className="text-xs text-slate-300">
                            Mail access is currently restricted for TOSH.
                          </p>
                          <button
                            type="button"
                            onClick={() => onQuickCommand('Check my inbox and draft a reply to Alex')}
                            className="rounded-md bg-amber-500 px-3 py-1.5 text-xs font-medium text-slate-950 hover:bg-amber-400 cursor-pointer"
                          >
                            Test Authorization Flow
                          </button>
                        </div>
                      ) : (
                        <div className="divide-y divide-white/10 max-h-[155px] overflow-y-auto">
                          {emails.slice(0, 3).map((m) => (
                            <div key={m.id} className="py-1.5 space-y-0.5 text-xs">
                              <div className="flex items-center justify-between">
                                <span className="font-medium text-white truncate">{m.subject}</span>
                                <span className="font-mono text-[11px] text-slate-400 shrink-0">
                                  {m.status === 'draft' ? 'Draft' : m.timestamp}
                                </span>
                              </div>
                              <p className="text-slate-400 truncate">{m.preview}</p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {activeWin === 'media' && activeTrack && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between border-b border-white/10 pb-2 text-xs text-slate-300">
                        <span className="font-medium text-white">Media & Audio</span>
                        <span className="font-mono text-[11px] tabular-nums">{activeTrack.duration}</span>
                      </div>
                      <div className="flex items-center justify-between gap-3 pt-2">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-white truncate">{activeTrack.title}</p>
                          <p className="text-xs text-slate-400 truncate">{activeTrack.artist}</p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={onToggleMediaPlay}
                            aria-label={isMediaPlaying ? 'Pause media' : 'Play media'}
                            className="flex h-9 w-9 items-center justify-center rounded-full bg-amber-500 text-slate-950 hover:bg-amber-400 cursor-pointer"
                          >
                            {isMediaPlaying ? (
                              <Pause className="h-4 w-4 fill-current" />
                            ) : (
                              <Play className="h-4 w-4 fill-current ml-0.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={onNextTrack}
                            aria-label="Next track"
                            className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 cursor-pointer"
                          >
                            <SkipForward className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {activeWin === 'phone' && (() => {
                    const q = phoneQuery.trim().toLowerCase();
                    const filteredContacts = contacts.filter(
                      (c) =>
                        !q ||
                        c.name.toLowerCase().includes(q) ||
                        c.phone.toLowerCase().includes(q) ||
                        (c.relation && c.relation.toLowerCase().includes(q))
                    );
                    const dialDigits = phoneQuery.replace(/[^\d+]/g, '');
                    const directTel = dialDigits.length >= 3 ? sanitizeActionUrl(`tel:${dialDigits}`) : null;
                    return (
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between border-b border-white/10 pb-2 text-xs text-slate-300">
                          <span className="font-medium text-white">Phone &amp; Contacts</span>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[11px] tabular-nums text-slate-400">
                              {contacts.length} contacts
                            </span>
                            {onAddContact && (
                              <button
                                type="button"
                                onClick={() => setShowQuickContactForm((p) => !p)}
                                className="inline-flex items-center gap-1 rounded border border-white/15 px-2 py-0.5 text-[11px] text-white hover:bg-white/10 cursor-pointer"
                              >
                                <Plus className="h-3 w-3" />
                                <span>Add</span>
                              </button>
                            )}
                          </div>
                        </div>

                        {showQuickContactForm && onAddContact && (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              if (!quickName.trim() || !quickPhone.trim()) return;
                              onAddContact({ name: quickName.trim(), phone: quickPhone.trim(), favorite: true });
                              setQuickName('');
                              setQuickPhone('');
                              setShowQuickContactForm(false);
                            }}
                            className="flex flex-wrap gap-1.5 rounded-md border border-white/15 bg-white/[0.04] p-2"
                          >
                            <input
                              type="text"
                              value={quickName}
                              onChange={(e) => setQuickName(e.target.value)}
                              placeholder="Name"
                              className="h-8 flex-1 min-w-[100px] rounded border border-white/15 bg-black/50 px-2 text-xs text-white placeholder:text-slate-400 focus:outline-none"
                            />
                            <input
                              type="tel"
                              value={quickPhone}
                              onChange={(e) => setQuickPhone(e.target.value)}
                              placeholder="Phone number"
                              className="h-8 flex-1 min-w-[110px] rounded border border-white/15 bg-black/50 px-2 font-mono text-xs text-white placeholder:text-slate-400 focus:outline-none"
                            />
                            <button
                              type="submit"
                              className="h-8 rounded bg-amber-500 px-3 text-xs font-semibold text-slate-950 hover:bg-amber-400 cursor-pointer"
                            >
                              Save
                            </button>
                          </form>
                        )}

                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={phoneQuery}
                            onChange={(e) => setPhoneQuery(e.target.value)}
                            placeholder="Search contact or enter number to dial..."
                            className="h-8 flex-1 rounded-md border border-white/15 bg-black/40 px-2.5 text-xs text-white placeholder:text-slate-400 focus:border-amber-400 focus:outline-none"
                          />
                          {directTel && (
                            <a
                              href={directTel}
                              onClick={() =>
                                onCallContact?.({ name: phoneQuery.trim(), phone: dialDigits })
                              }
                              className="inline-flex h-8 items-center gap-1 rounded-md bg-emerald-500 px-3 text-xs font-semibold text-slate-950 hover:bg-emerald-400 whitespace-nowrap"
                            >
                              <Phone className="h-3.5 w-3.5" />
                              <span>Dial</span>
                            </a>
                          )}
                        </div>

                        <div className="divide-y divide-white/10 max-h-[120px] overflow-y-auto">
                          {filteredContacts.length === 0 ? (
                            <p className="py-4 text-center text-xs text-slate-400">
                              No matching contacts. Add one above or enter digits to dial.
                            </p>
                          ) : (
                            filteredContacts.slice(0, 8).map((c) => {
                              const digits = c.phone.replace(/[^\d+]/g, '');
                              const telHref = sanitizeActionUrl(`tel:${digits}`) || '#';
                              const smsHref = sanitizeActionUrl(`sms:${digits}`) || '#';
                              return (
                                <div key={c.id} className="flex items-center justify-between gap-2 py-1.5 text-xs">
                                  <div className="min-w-0">
                                    <p className="font-medium text-white truncate">
                                      {c.name}
                                      {c.relation ? (
                                        <span className="ml-1.5 text-[11px] font-normal text-slate-400">
                                          · {c.relation}
                                        </span>
                                      ) : null}
                                    </p>
                                    <p className="font-mono text-[11px] text-slate-300 tabular-nums">
                                      {c.phone}
                                    </p>
                                  </div>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    <a
                                      href={telHref}
                                      onClick={() =>
                                        onCallContact?.({ id: c.id, name: c.name, phone: c.phone })
                                      }
                                      className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/35 whitespace-nowrap"
                                    >
                                      <Phone className="h-3 w-3" />
                                      <span>Call</span>
                                    </a>
                                    <a
                                      href={smsHref}
                                      aria-label={`Text ${c.name}`}
                                      className="inline-flex items-center rounded-md border border-white/15 px-2 py-1 text-[11px] text-slate-200 hover:bg-white/10"
                                    >
                                      <MessageSquare className="h-3 w-3" />
                                    </a>
                                  </div>
                                </div>
                              );
                            })
                          )}
                        </div>

                        {callHistory.length > 0 && (
                          <div className="flex items-center justify-between border-t border-white/10 pt-1.5 text-[11px] text-slate-400">
                            <span className="truncate">
                              Last call: <span className="text-slate-200">{callHistory[0].name}</span>
                            </span>
                            <span className="font-mono tabular-nums shrink-0">{callHistory[0].timestamp}</span>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {activeWin !== 'terminal' &&
                    activeWin !== 'files' &&
                    activeWin !== 'calendar' &&
                    activeWin !== 'notes' &&
                    activeWin !== 'mail' &&
                    activeWin !== 'media' &&
                    activeWin !== 'phone' && (
                      <div className="py-6 text-center text-xs text-slate-300">
                        Active module: <span className="font-medium text-white capitalize">{activeWin}</span>
                      </div>
                    )}
                </div>

                {/* App Switcher Dock */}
                <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
                  {DOCK_APPS.map((d) => {
                    const Icon = d.icon;
                    const isActive = activeWin === d.id;
                    return (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => onUpdateSettings({ activeWindow: d.id })}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                          isActive
                            ? 'bg-amber-500 text-slate-950'
                            : 'bg-black/45 text-slate-200 hover:bg-black/65'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        <span className={deviceTarget === 'phone' ? 'hidden' : 'inline'}>{d.label}</span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* 4-Column Quick Controls Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-white/10 dark:bg-[#12151C]">
          <div className="flex items-center justify-between text-xs mb-2">
            <span className="font-medium text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5">
              <Sun className="h-3.5 w-3.5 text-amber-500" />
              Brightness
            </span>
            <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {telemetry.brightnessSource === 'pc-bridge' ? 'PC · ' : ''}
              {telemetry.brightnessPct}%
            </span>
          </div>
          <input
            type="range"
            min={15}
            max={100}
            value={telemetry.brightnessPct}
            onChange={(e) => onUpdateSettings({ brightness: Number(e.target.value) })}
            aria-label="Screen brightness"
            className="w-full accent-amber-500 cursor-pointer"
          />
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-white/10 dark:bg-[#12151C]">
          <div className="flex items-center justify-between text-xs mb-2">
            <span className="font-medium text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5">
              {telemetry.volumeMuted ? (
                <VolumeX className="h-3.5 w-3.5 text-slate-400" />
              ) : (
                <Volume2 className="h-3.5 w-3.5 text-amber-500" />
              )}
              Audio Level
            </span>
            <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {telemetry.volumeSource === 'pc-bridge' ? 'PC · ' : ''}
              {telemetry.volumeMuted ? 'Muted' : `${telemetry.volumePct}%`}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={telemetry.volumePct}
            onChange={(e) =>
              onUpdateSettings({
                volume: Number(e.target.value),
                ...(Number(e.target.value) > 0 && settings.voiceMuted ? { voiceMuted: false } : {}),
              })
            }
            aria-label="Master audio volume"
            className="w-full accent-amber-500 cursor-pointer"
          />
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5 flex items-center justify-between gap-2 dark:border-white/10 dark:bg-[#12151C]">
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-900 dark:text-white">Wi-Fi Radio</p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {!settings.wifi
                ? 'Radio Off'
                : !telemetry.online
                ? 'Offline'
                : telemetry.wifiSsid}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onUpdateSettings({ wifi: !settings.wifi })}
            className={`min-h-[36px] rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer shrink-0 ${
              settings.wifi && telemetry.online
                ? 'bg-amber-600 text-white dark:bg-amber-500 dark:text-slate-950'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
            }`}
          >
            {settings.wifi ? 'On' : 'Off'}
          </button>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5 flex items-center justify-between gap-2 dark:border-white/10 dark:bg-[#12151C]">
          <div>
            <p className="text-xs font-medium text-slate-900 dark:text-white">Do Not Disturb</p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Silence alerts</p>
          </div>
          <button
            type="button"
            onClick={() => onUpdateSettings({ doNotDisturb: !settings.doNotDisturb })}
            className={`min-h-[36px] rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
              settings.doNotDisturb
                ? 'bg-amber-600 text-white dark:bg-amber-500 dark:text-slate-950'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
            }`}
          >
            {settings.doNotDisturb ? 'On' : 'Off'}
          </button>
        </div>
      </div>

      {/* Synchronized Battery, Connections & Live Time Panel */}
      <section
        aria-label="Synchronized device battery, connections, and time"
        className="rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-[#12151C]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-white/10">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Synchronized Device State
            </h2>
            <span className="text-xs text-slate-400" aria-hidden="true">·</span>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {deviceTarget === 'pc' ? 'Workstation PC' : 'Mobile Phone'}
            </span>
          </div>
          <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {telemetry.dateString} · {telemetry.utcOffsetLabel}
          </span>
        </div>

        <div className="grid grid-cols-1 divide-y divide-slate-200 sm:grid-cols-2 sm:divide-y-0 xl:grid-cols-4 xl:divide-x dark:divide-white/10">
          {/* 1. Battery & Life */}
          <div className="p-4 space-y-2.5 sm:border-b sm:border-slate-200 xl:border-b-0 dark:sm:border-white/10">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
                {telemetry.charging ? (
                  <BatteryCharging className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <BatteryFull className="h-3.5 w-3.5 text-amber-500" />
                )}
                <span>Battery &amp; Life</span>
              </span>
              <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                {telemetry.batterySource === 'pc-bridge'
                  ? 'PC Hardware'
                  : telemetry.batterySource === 'browser'
                  ? 'Live Sensor'
                  : 'Profile'}
              </span>
            </div>

            <div className="flex items-baseline justify-between gap-2">
              <span className="font-mono text-2xl font-semibold tracking-tight text-slate-900 dark:text-white tabular-nums">
                {telemetry.batteryPct ?? settings.batteryPct}%
              </span>
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300 truncate">
                {telemetry.batteryLifeLabel}
              </span>
            </div>

            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-white/[0.08]">
              <div
                style={{ width: `${Math.min(100, Math.max(0, telemetry.batteryPct ?? settings.batteryPct))}%` }}
                className={`h-full transition-all duration-300 ${
                  telemetry.charging
                    ? 'bg-emerald-500'
                    : (telemetry.batteryPct ?? settings.batteryPct) <= 20
                    ? 'bg-red-500'
                    : 'bg-amber-500'
                }`}
              />
            </div>

            <p className="text-[11px] text-slate-500 dark:text-slate-400 capitalize truncate">
              Power profile: {settings.powerMode}
              {telemetry.browserBatterySupported &&
              telemetry.batterySource === 'pc-bridge' &&
              telemetry.browserBatteryPct !== null
                ? ` · This browser ${telemetry.browserBatteryPct}%`
                : ''}
            </p>
          </div>

          {/* 2. Wi-Fi & Network */}
          <div className="p-4 space-y-2.5 sm:border-b sm:border-l sm:border-slate-200 xl:border-b-0 xl:border-l-0 dark:sm:border-white/10">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
                {settings.wifi && telemetry.online ? (
                  <Wifi className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <WifiOff className="h-3.5 w-3.5 text-red-500" />
                )}
                <span>Wi-Fi &amp; Link</span>
              </span>
              <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {telemetry.wifiSignalPct !== null
                  ? `${telemetry.wifiSignalPct}% signal`
                  : telemetry.effectiveType
                  ? telemetry.effectiveType.toUpperCase()
                  : telemetry.online
                  ? 'Active'
                  : 'Offline'}
              </span>
            </div>

            <div className="space-y-0.5">
              <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                {!settings.wifi
                  ? 'Wi-Fi Radio Off'
                  : !telemetry.online
                  ? 'No Internet Connection'
                  : telemetry.wifiSsid}
              </p>
              <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                {telemetry.downlinkMbps !== null
                  ? `${telemetry.downlinkMbps} Mbps`
                  : telemetry.ethernetConnected
                  ? 'Ethernet Active'
                  : telemetry.networkType}
                {telemetry.rttMs !== null ? ` · ${telemetry.rttMs} ms RTT` : ''}
                {telemetry.saveData ? ' · Data Saver' : ''}
              </p>
            </div>

            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {telemetry.ipv4Summary}
            </p>
          </div>

          {/* 3. All Connections Matrix */}
          <div className="p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
                <Globe className="h-3.5 w-3.5 text-sky-500" />
                <span>All Connections</span>
              </span>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {telemetry.serverReachable
                  ? telemetry.serverLatencyMs !== null
                    ? `API ${telemetry.serverLatencyMs}ms`
                    : 'API Online'
                  : 'API Offline'}
              </span>
            </div>

            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600 dark:text-slate-400">Internet / WAN</span>
                <span
                  className={`font-mono font-medium ${
                    telemetry.online
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {telemetry.online ? 'Connected' : 'Offline'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600 dark:text-slate-400">Bluetooth</span>
                <span className="font-mono font-medium text-slate-800 dark:text-slate-200">
                  {telemetry.bluetoothEnabled ? 'On' : 'Off'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600 dark:text-slate-400">PC Bridge</span>
                <span
                  className={`font-mono font-medium truncate ${
                    telemetry.bridgeConnected
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {telemetry.bridgeConnected
                    ? telemetry.bridgeHost || 'Connected'
                    : 'Standby'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600 dark:text-slate-400">Ethernet</span>
                <span className="font-mono font-medium text-slate-800 dark:text-slate-200">
                  {telemetry.ethernetConnected ? 'Linked' : 'Inactive'}
                </span>
              </div>
            </div>
          </div>

          {/* 4. Synchronized Live Time */}
          <div className="p-4 space-y-2.5 sm:border-l sm:border-slate-200 xl:border-l-0 dark:sm:border-white/10">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
                <Clock className="h-3.5 w-3.5 text-amber-500" />
                <span>Synchronized Time</span>
              </span>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                {telemetry.utcOffsetLabel}
              </span>
            </div>

            <p className="font-mono text-2xl font-semibold tracking-tight text-slate-900 dark:text-white tabular-nums">
              {telemetry.timeString}
            </p>

            <div className="space-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              <p className="truncate">{telemetry.timezone}</p>
              <p className="truncate text-emerald-700 dark:text-emerald-400">
                {telemetry.hostTimeDeltaLabel}
              </p>
            </div>
          </div>
        </div>

        {/* Synchronized Display & Audio Sub-bar */}
        <div className="grid grid-cols-1 divide-y divide-slate-200 border-t border-slate-200 sm:grid-cols-2 sm:divide-y-0 sm:divide-x dark:divide-white/10 dark:border-white/10">
          <div className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs">
            <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
              <Sun className="h-3.5 w-3.5 text-amber-500 shrink-0" />
              <span>Synchronized Brightness</span>
            </span>
            <span className="font-mono font-medium text-slate-900 dark:text-white tabular-nums">
              {telemetry.brightnessPct}%{' '}
              <span className="font-sans font-normal text-[11px] text-slate-500 dark:text-slate-400">
                · {telemetry.brightnessSource === 'pc-bridge' ? 'PC Hardware' : 'Profile'}
              </span>
            </span>
          </div>
          <div className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs">
            <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
              {telemetry.volumeMuted ? (
                <VolumeX className="h-3.5 w-3.5 text-slate-400 shrink-0" />
              ) : (
                <Volume2 className="h-3.5 w-3.5 text-sky-500 shrink-0" />
              )}
              <span>Synchronized Volume</span>
            </span>
            <span className="font-mono font-medium text-slate-900 dark:text-white tabular-nums">
              {telemetry.volumeMuted ? 'Muted (0%)' : `${telemetry.volumePct}%`}{' '}
              <span className="font-sans font-normal text-[11px] text-slate-500 dark:text-slate-400">
                · {telemetry.volumeSource === 'pc-bridge' ? 'PC Hardware' : 'Profile'}
              </span>
            </span>
          </div>
        </div>
      </section>

      {/* AI Daily Briefing & Smart Routines */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4 dark:border-white/10 dark:bg-[#12151C]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              AI Routines & Daily Briefing
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              One-click multi-step automations or a live spoken executive briefing.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void onGenerateBriefing()}
              disabled={briefingLoading}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50 dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400 cursor-pointer whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>{briefingLoading ? 'Briefing...' : briefing ? 'Refresh Briefing' : 'Daily Briefing'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowRoutineForm((v) => !v)}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/[0.05] cursor-pointer whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>AI Build Routine</span>
            </button>
          </div>
        </div>

        {showRoutineForm && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!routineGoal.trim() || buildingRoutine) return;
              setBuildingRoutine(true);
              try {
                await onBuildRoutine(routineGoal.trim());
                setRoutineGoal('');
                setShowRoutineForm(false);
              } finally {
                setBuildingRoutine(false);
              }
            }}
            className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5 dark:border-white/10 dark:bg-white/[0.03]"
          >
            <input
              type="text"
              value={routineGoal}
              onChange={(e) => setRoutineGoal(e.target.value)}
              placeholder='Describe routine (e.g. "Night coding: dark mode, 80% brightness, lo-fi track, 45m timer")'
              className="h-9 flex-1 min-w-[220px] rounded-md border border-slate-200 bg-white px-3 text-xs text-slate-900 focus:border-amber-500 focus:outline-none dark:border-white/10 dark:bg-[#0B0D11] dark:text-white"
            />
            <button
              type="submit"
              disabled={!routineGoal.trim() || buildingRoutine}
              className="h-9 rounded-md bg-slate-900 px-3.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 dark:bg-white dark:text-slate-950 cursor-pointer"
            >
              {buildingRoutine ? 'Building...' : 'Create Routine'}
            </button>
          </form>
        )}

        {briefing && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                  {briefing.headline}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Generated {briefing.generatedAt} · {briefing.weatherSummary}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSpeakBriefing(briefing.spokenSummary)}
                className="inline-flex min-h-[32px] items-center gap-1.5 rounded-md border border-amber-500/40 bg-white px-2.5 py-1 text-xs font-medium text-amber-800 hover:bg-amber-50 dark:bg-[#12151C] dark:text-amber-300 cursor-pointer"
              >
                <Volume2 className="h-3.5 w-3.5" />
                <span>Read Aloud</span>
              </button>
            </div>
            <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-200">
              {briefing.spokenSummary}
            </p>
            {briefing.priorities.length > 0 && (
              <ul className="space-y-1 pt-1 text-xs text-slate-700 dark:text-slate-300">
                {briefing.priorities.map((item, i) => (
                  <li key={i} className="flex items-start gap-2">
                    <span className="font-mono text-amber-600 dark:text-amber-400">·</span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {routines.map((rt) => (
            <div
              key={rt.id}
              className="flex flex-col justify-between gap-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.03]"
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-xs font-semibold text-slate-900 dark:text-white truncate">
                    {rt.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => onDeleteRoutine(rt.id)}
                    aria-label={`Remove ${rt.name}`}
                    className="rounded p-1 text-slate-400 hover:text-red-500 cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
                <p className="text-[11px] leading-snug text-slate-600 dark:text-slate-400 line-clamp-2">
                  {rt.description}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onRunRoutine(rt)}
                className="inline-flex min-h-[32px] items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:border-amber-500/50 hover:text-amber-700 dark:border-white/10 dark:bg-[#12151C] dark:text-slate-200 dark:hover:text-amber-300 cursor-pointer"
              >
                <Play className="h-3 w-3" />
                <span>Run Routine</span>
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Recent Operations Log */}
      <div className="rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-[#12151C]">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-white/10">
          <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            Recent Operations
          </h2>
          <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {actionLog.length} total
          </span>
        </div>

        {actionLog.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
            No autonomous operations recorded yet. Issue a command to TOSH to see live execution traces.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-white/10 dark:text-slate-400">
                  <th className="px-4 py-2.5 font-medium">Time</th>
                  <th className="px-4 py-2.5 font-medium">Module</th>
                  <th className="px-4 py-2.5 font-medium">Operation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-white/10">
                {actionLog.slice(0, 6).map((entry) => (
                  <tr key={entry.id} className="hover:bg-slate-50 dark:hover:bg-white/[0.02]">
                    <td className="px-4 py-2.5 font-mono text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                      {entry.timestamp}
                    </td>
                    <td className="px-4 py-2.5 capitalize text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {entry.appId}
                    </td>
                    <td className="px-4 py-2.5 text-slate-900 dark:text-slate-100">{entry.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
