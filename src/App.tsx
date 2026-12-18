import { useCallback, useEffect, useRef, useState } from 'react';
import { AppVault } from './components/AppVault';
import { CoreState } from './components/AcousticCore';
import {
  BridgePairingState,
  BridgeStatusInfo,
  PhoneBridgeConfig,
} from './components/DeviceBridgeCard';
import { FileOrganizer, LocalFileHandleEntry } from './components/FileOrganizer';
import { LiveTalkModal } from './components/LiveTalkModal';
import { OverviewWorkspace } from './components/OverviewWorkspace';
import { OfflineIndicator } from './components/PWAInstallButton';
import { ScreenVisionPanel } from './components/ScreenVisionPanel';
import { SystemSettingsPanel } from './components/SystemSettingsPanel';
import { TopBar } from './components/TopBar';
import { ToshConsole } from './components/ToshConsole';
import { ToshVoiceHud } from './components/ToshVoiceHud';
import { useDeviceTelemetry } from './hooks/useDeviceTelemetry';
import {
  INITIAL_APPS,
  INITIAL_CONTACTS,
  INITIAL_EMAILS,
  INITIAL_EVENTS,
  INITIAL_FILES,
  INITIAL_MEDIA,
  INITIAL_MEMORY,
  INITIAL_NOTES,
  INITIAL_ROUTINES,
  INITIAL_SETTINGS,
  INITIAL_TASKS,
} from './data/initialState';
import {
  ActionLink,
  AppId,
  AppModule,
  AutomationRoutine,
  CalendarEvent,
  CallLogEntry,
  Contact,
  ConversationTurn,
  DailyBriefingData,
  DeviceTarget,
  EmailMessage,
  ExecutedAction,
  FileFolder,
  MediaTrack,
  MemoryFact,
  NoteItem,
  PowerMode,
  ScreenSnapshot,
  SystemSettings,
  TaskItem,
  TimerAlarmItem,
  VirtualFile,
  WorkspaceTab,
} from './types/tosh';
import {
  formatCountdown,
  inferFileCategory,
  parseDurationToSeconds,
  playTimerChime,
  sanitizeActionUrl,
} from './utils/assistantHelpers';

const STORAGE_KEY = 'tosh_os_workspace_v1';

interface PersistedWorkspace {
  deviceTarget: DeviceTarget;
  settingsByDevice: Record<DeviceTarget, SystemSettings>;
  files: VirtualFile[];
  apps: AppModule[];
  emails: EmailMessage[];
  events: CalendarEvent[];
  tasks: TaskItem[];
  notes: NoteItem[];
  contacts: Contact[];
  callHistory: CallLogEntry[];
  memoryFacts: MemoryFact[];
  routines: AutomationRoutine[];
  terminalLines: string[];
  actionLog: ExecutedAction[];
}

function mergeApps(saved?: AppModule[]): AppModule[] {
  if (!saved || saved.length === 0) return INITIAL_APPS;
  const existingIds = new Set(saved.map((a) => a.id));
  const missing = INITIAL_APPS.filter((a) => !existingIds.has(a.id));
  return missing.length > 0 ? [...saved, ...missing] : saved;
}

function loadInitialWorkspace(): PersistedWorkspace {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedWorkspace>;
      if (parsed.settingsByDevice && parsed.files && parsed.apps) {
        return {
          deviceTarget: parsed.deviceTarget === 'phone' ? 'phone' : 'pc',
          settingsByDevice: parsed.settingsByDevice,
          files: parsed.files,
          apps: mergeApps(parsed.apps),
          emails: parsed.emails || INITIAL_EMAILS,
          events: parsed.events || INITIAL_EVENTS,
          tasks: parsed.tasks || INITIAL_TASKS,
          notes: parsed.notes || INITIAL_NOTES,
          contacts: parsed.contacts || INITIAL_CONTACTS,
          callHistory: parsed.callHistory || [],
          memoryFacts: parsed.memoryFacts || INITIAL_MEMORY,
          routines: parsed.routines || INITIAL_ROUTINES,
          terminalLines: parsed.terminalLines || [
            'TOSH Interactive Shell ready. Type "help" for commands.',
          ],
          actionLog: parsed.actionLog || [],
        };
      }
    }
  } catch {
    // Ignore malformed local storage
  }
  return {
    deviceTarget: 'pc',
    settingsByDevice: INITIAL_SETTINGS,
    files: INITIAL_FILES,
    apps: INITIAL_APPS,
    emails: INITIAL_EMAILS,
    events: INITIAL_EVENTS,
    tasks: INITIAL_TASKS,
    notes: INITIAL_NOTES,
    contacts: INITIAL_CONTACTS,
    callHistory: [],
    memoryFacts: INITIAL_MEMORY,
    routines: INITIAL_ROUTINES,
    terminalLines: [
      'TOSH Interactive Shell ready. Type "help" for commands.',
    ],
    actionLog: [],
  };
}

function nowTimeStr(): string {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

async function parseApiJson<T>(res: Response): Promise<T> {
  const raw = await res.text();
  try {
    return JSON.parse(raw) as T;
  } catch {
    if (raw.trim().startsWith('<')) {
      throw new Error('TOSH server is warming up or temporarily busy. Please retry in a moment.');
    }
    throw new Error(raw.slice(0, 180) || `Server returned ${res.status}`);
  }
}

export default function App() {
  const initial = useRef(loadInitialWorkspace()).current;

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('command');
  const [deviceTarget, setDeviceTarget] = useState<DeviceTarget>(initial.deviceTarget);
  const [settingsByDevice, setSettingsByDevice] = useState<Record<DeviceTarget, SystemSettings>>(
    initial.settingsByDevice
  );
  const [files, setFiles] = useState<VirtualFile[]>(initial.files);
  const [apps, setApps] = useState<AppModule[]>(initial.apps);
  const [emails, setEmails] = useState<EmailMessage[]>(initial.emails);
  const [events, setEvents] = useState<CalendarEvent[]>(initial.events);
  const [tasks, setTasks] = useState<TaskItem[]>(initial.tasks);
  const [notes, setNotes] = useState<NoteItem[]>(initial.notes);
  const [contacts, setContacts] = useState<Contact[]>(initial.contacts);
  const [callHistory, setCallHistory] = useState<CallLogEntry[]>(initial.callHistory);
  const [memoryFacts, setMemoryFacts] = useState<MemoryFact[]>(initial.memoryFacts);
  const [routines, setRoutines] = useState<AutomationRoutine[]>(initial.routines);
  const [briefing, setBriefing] = useState<DailyBriefingData | null>(null);
  const [briefingLoading, setBriefingLoading] = useState(false);
  const [timers, setTimers] = useState<TimerAlarmItem[]>([]);
  const [mediaTracks] = useState<MediaTrack[]>(INITIAL_MEDIA);
  const [activeTrackIndex, setActiveTrackIndex] = useState(0);
  const [isMediaPlaying, setIsMediaPlaying] = useState(false);
  const [terminalLines, setTerminalLines] = useState<string[]>(initial.terminalLines);
  const [actionLog, setActionLog] = useState<ExecutedAction[]>(initial.actionLog);

  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [inputValue, setInputValue] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [liveTalkOpen, setLiveTalkOpen] = useState(false);
  const [liveHandsFree, setLiveHandsFree] = useState(true);
  const [lastSpokenText, setLastSpokenText] = useState('');
  const [amplitude, setAmplitude] = useState(0);
  const [attachedScreenFrame, setAttachedScreenFrame] = useState<string | null>(null);
  const [snapshots, setSnapshots] = useState<ScreenSnapshot[]>([]);
  const [pairing, setPairing] = useState<BridgePairingState | null>(null);
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatusInfo | null>(null);
  const [phoneBridge, setPhoneBridge] = useState<PhoneBridgeConfig>(() => {
    try {
      const saved = localStorage.getItem('tosh_phone_bridge_v1');
      if (saved) return JSON.parse(saved) as PhoneBridgeConfig;
    } catch {
      // Ignore storage read errors
    }
    return {
      iosShortcutEnabled: true,
      iosShortcutName: 'TOSH-Action',
      androidWebhookUrl: '',
    };
  });

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);
  const recognitionRestartTimerRef = useRef<number | null>(null);
  const keepListeningRef = useRef(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const analyserRafRef = useRef<number>(0);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const speakAnimRef = useRef<number>(0);
  const speakGenRef = useRef(0);
  const speakAbortRef = useRef<AbortController | null>(null);
  const isSpeakingRef = useRef(false);
  const isProcessingRef = useRef(false);
  const lastSpokenTextRef = useRef('');
  const speechEndGraceUntilRef = useRef(0);
  const sendCommandRef = useRef<
    ((overrideText?: string, overrideApps?: AppModule[], screenFrameOverride?: string | null, voiceConfidence?: number) => Promise<void>) | null
  >(null);
  const speakTextRef = useRef<((text: string, voiceOverride?: SystemSettings['voiceName']) => Promise<void>) | null>(null);
  const stopSpeakingRef = useRef<(() => void) | null>(null);
  const pollBridgeNowRef = useRef<(() => void) | null>(null);
  const bridgePatchQueueRef = useRef<Record<string, unknown>>({});
  const bridgePatchTimerRef = useRef<number | null>(null);
  const lastHardwarePushAtRef = useRef<Partial<Record<keyof SystemSettings, number>>>({});
  const localFileHandlesRef = useRef<Map<string, LocalFileHandleEntry>>(new Map());
  const localRootHandleRef = useRef<FileSystemDirectoryHandle | null>(null);
  const seenBridgeExecIdsRef = useRef<Set<string>>(new Set());
  const filesRef = useRef<VirtualFile[]>(files);
  filesRef.current = files;

  const activeSettings = settingsByDevice[deviceTarget];
  const filesAuthorized = apps.find((a) => a.id === 'files')?.authorized ?? true;
  const telemetry = useDeviceTelemetry({
    deviceTarget,
    settings: activeSettings,
    bridgeStatus,
  });

  // Live volume sync for active spoken audio playback
  useEffect(() => {
    if (audioPlayerRef.current) {
      audioPlayerRef.current.volume = activeSettings.voiceMuted
        ? 0
        : Math.min(1, Math.max(0, activeSettings.volume / 100));
    }
  }, [activeSettings.voiceMuted, activeSettings.volume]);

  // Keep persisted device battery / radio indicators synchronized with real OS sensors
  useEffect(() => {
    if (telemetry.browserBatterySupported && telemetry.browserBatteryPct !== null) {
      setSettingsByDevice((prev) => {
        const phoneSame = prev.phone.batteryPct === telemetry.browserBatteryPct;
        const pcSame = bridgeStatus?.connected || prev.pc.batteryPct === telemetry.browserBatteryPct;
        if (phoneSame && pcSame) return prev;
        return {
          ...prev,
          phone: { ...prev.phone, batteryPct: telemetry.browserBatteryPct! },
          ...(bridgeStatus?.connected
            ? {}
            : { pc: { ...prev.pc, batteryPct: telemetry.browserBatteryPct! } }),
        };
      });
    }
  }, [bridgeStatus?.connected, telemetry.browserBatteryPct, telemetry.browserBatterySupported]);

  useEffect(() => {
    const host = bridgeStatus?.connected ? bridgeStatus.hostTelemetry : undefined;
    if (!host) return;
    const now = Date.now();
    const isCooling = (key: keyof SystemSettings) =>
      now - (lastHardwarePushAtRef.current[key] || 0) < 4500;

    setSettingsByDevice((prev) => {
      const nextPc = { ...prev.pc };
      let changed = false;
      if (typeof host.batteryPct === 'number' && nextPc.batteryPct !== host.batteryPct) {
        nextPc.batteryPct = host.batteryPct;
        changed = true;
      }
      if (
        typeof host.wifiConnected === 'boolean' &&
        !isCooling('wifi') &&
        nextPc.wifi !== host.wifiConnected
      ) {
        nextPc.wifi = host.wifiConnected;
        changed = true;
      }
      if (
        typeof host.bluetoothEnabled === 'boolean' &&
        !isCooling('bluetooth') &&
        nextPc.bluetooth !== host.bluetoothEnabled
      ) {
        nextPc.bluetooth = host.bluetoothEnabled;
        changed = true;
      }
      if (typeof host.brightnessPct === 'number' && !isCooling('brightness')) {
        const clampedBrightness = Math.min(100, Math.max(15, Math.round(host.brightnessPct)));
        if (nextPc.brightness !== clampedBrightness) {
          nextPc.brightness = clampedBrightness;
          changed = true;
        }
      }
      if (typeof host.volumePct === 'number' && !isCooling('volume')) {
        const clampedVolume = Math.min(100, Math.max(0, Math.round(host.volumePct)));
        if (nextPc.volume !== clampedVolume) {
          nextPc.volume = clampedVolume;
          changed = true;
        }
      }
      return changed ? { ...prev, pc: nextPc } : prev;
    });
  }, [bridgeStatus?.connected, bridgeStatus?.hostTelemetry]);

  useEffect(() => {
    try {
      localStorage.setItem('tosh_phone_bridge_v1', JSON.stringify(phoneBridge));
    } catch {
      // Ignore storage write errors
    }
  }, [phoneBridge]);

  useEffect(() => {
    let cancelled = false;
    const restoreBridgeSession = async () => {
      try {
        const res = await fetch('/api/bridge/session', { credentials: 'same-origin' });
        if (!res.ok || cancelled) return;
        const data = await parseApiJson<{
          paired?: boolean;
          pairId?: string;
          status?: BridgeStatusInfo;
        }>(res);
        if (cancelled) return;
        if (data.paired && data.pairId) {
          setPairing((prev) => prev ?? { pairId: data.pairId!, token: '' });
          if (data.status) setBridgeStatus(data.status);
        }
      } catch {
        // Ignore transient network errors while server wakes up
      }
    };
    void restoreBridgeSession();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!pairing) {
      setBridgeStatus(null);
      pollBridgeNowRef.current = null;
      return;
    }
    let cancelled = false;
    const pollStatus = async () => {
      try {
        const res = await fetch(
          `/api/bridge/status?pairId=${encodeURIComponent(pairing.pairId)}`,
          {
            credentials: 'same-origin',
            headers: {
              ...(pairing.token ? { 'X-Bridge-Token': pairing.token } : {}),
            },
          }
        );
        if (res.status === 401) {
          if (!cancelled) {
            setPairing(null);
            setBridgeStatus(null);
          }
          return;
        }
        if (!res.ok) return;
        const data = await parseApiJson<BridgeStatusInfo>(res);
        if (cancelled) return;
        setBridgeStatus(data);

        // Append newly arrived PC execution outputs to the terminal & surface failures to conversation
        if (Array.isArray(data.recentExecutions)) {
          const fresh = [...data.recentExecutions]
            .reverse()
            .filter((ex) => !seenBridgeExecIdsRef.current.has(ex.id));
          if (fresh.length > 0) {
            const newLines: string[] = [];
            const failedAlerts: string[] = [];
            for (const ex of fresh) {
              seenBridgeExecIdsRef.current.add(ex.id);
              if (!ex.ok) {
                failedAlerts.push(ex.summary || 'PC command could not complete.');
              }
              if (ex.output || !ex.ok || ex.summary.startsWith('Host ') || ex.summary.startsWith('Network ')) {
                newLines.push(`${ex.ok ? '[pc]' : '[warn]'} ${ex.summary}`);
                if (ex.output) {
                  newLines.push(ex.output);
                }
              }
            }
            if (newLines.length > 0) {
              setTerminalLines((prev) => [...prev, ...newLines].slice(-120));
            }
            if (failedAlerts.length > 0) {
              const alertMsg = failedAlerts.join(' ');
              setTurns((prev) => [
                ...prev,
                {
                  id: `pc-warn-${Date.now()}`,
                  role: 'tosh',
                  text: alertMsg,
                  timestamp: nowTimeStr(),
                  deviceTarget: 'pc',
                  needsClarification: true,
                },
              ]);
              void speakTextRef.current?.(alertMsg);
            }
          }
        }

        // Sync permitted PC files if Files module is authorized
        if (filesAuthorized && Array.isArray(data.pcFiles) && data.pcFiles.length > 0) {
          setFiles((prev) => {
            const nonPc = prev.filter((f) => f.source !== 'pc');
            return [...data.pcFiles!, ...nonPc];
          });
        }
      } catch {
        // Ignore transient poll errors
      }
    };
    pollBridgeNowRef.current = () => {
      void pollStatus();
    };
    void pollStatus();
    const id = setInterval(() => void pollStatus(), 3000);
    return () => {
      cancelled = true;
      pollBridgeNowRef.current = null;
      clearInterval(id);
    };
  }, [filesAuthorized, pairing]);

  // Persist state (avoid persisting massive raw binary/object URLs if needed; keep clean metadata)
  useEffect(() => {
    try {
      const payload: PersistedWorkspace = {
        deviceTarget,
        settingsByDevice,
        files: files.filter((f) => f.source !== 'local').slice(0, 120),
        apps,
        emails,
        events,
        tasks,
        notes,
        contacts,
        callHistory: callHistory.slice(0, 40),
        memoryFacts,
        routines,
        terminalLines: terminalLines.slice(-80),
        actionLog,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }, [deviceTarget, settingsByDevice, files, apps, emails, events, tasks, notes, contacts, callHistory, memoryFacts, routines, terminalLines, actionLog]);

  const handleCallContact = useCallback(
    (target: { id?: string; name: string; phone: string }, triggerDialer = false) => {
      const nowStamp = nowTimeStr();
      const digits = target.phone.replace(/[^\d+]/g, '');
      setCallHistory((prev) => [
        {
          id: `call-${Date.now()}`,
          contactId: target.id,
          name: target.name || target.phone,
          phone: target.phone,
          timestamp: nowStamp,
          targetDevice: deviceTarget,
        },
        ...prev.slice(0, 29),
      ]);
      if (target.id) {
        setContacts((prev) =>
          prev.map((c) => (c.id === target.id ? { ...c, lastCalled: nowStamp } : c))
        );
      }
      setTerminalLines((prev) => [
        ...prev,
        `[phone] Calling ${target.name} (${target.phone})`,
      ]);
      if (triggerDialer && digits) {
        const safeTel = sanitizeActionUrl(`tel:${digits}`);
        if (safeTel && typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
          const link = document.createElement('a');
          link.href = safeTel;
          link.style.display = 'none';
          document.body.appendChild(link);
          link.click();
          link.remove();
        }
      }
    },
    [deviceTarget]
  );

  const handleAddContact = useCallback((contact: Omit<Contact, 'id'>) => {
    setContacts((prev) => [
      { id: `c-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, ...contact },
      ...prev,
    ]);
  }, []);

  const handleUpdateContact = useCallback((contactId: string, patch: Partial<Contact>) => {
    setContacts((prev) => prev.map((c) => (c.id === contactId ? { ...c, ...patch } : c)));
  }, []);

  const handleDeleteContact = useCallback((contactId: string) => {
    setContacts((prev) => prev.filter((c) => c.id !== contactId));
  }, []);

  const handleImportContacts = useCallback((imported: Array<Omit<Contact, 'id'>>) => {
    if (imported.length === 0) return;
    setContacts((prev) => {
      const existingPhones = new Set(prev.map((c) => c.phone.replace(/[^\d+]/g, '')));
      const fresh = imported
        .filter((item) => {
          const norm = item.phone.replace(/[^\d+]/g, '');
          if (!norm || existingPhones.has(norm)) return false;
          existingPhones.add(norm);
          return true;
        })
        .map((item, idx) => ({
          id: `c-imp-${Date.now()}-${idx}`,
          ...item,
        }));
      return [...fresh, ...prev];
    });
  }, []);

  // Sync Tailwind .dark class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', activeSettings.darkMode);
  }, [activeSettings.darkMode]);

  const updateSettings = useCallback(
    (
      patch: Partial<SystemSettings>,
      target: DeviceTarget = deviceTarget,
      options?: { skipBridgeSync?: boolean }
    ) => {
      setSettingsByDevice((prev) => ({
        ...prev,
        [target]: { ...prev[target], ...patch },
      }));

      if (!options?.skipBridgeSync && pairing && target === 'pc') {
        const hardwareKeys: Array<keyof SystemSettings> = [
          'brightness',
          'volume',
          'darkMode',
          'nightShift',
          'doNotDisturb',
          'wifi',
          'bluetooth',
          'powerMode',
          'screenLock',
        ];
        let hasHardwareChange = false;
        const pushNow = Date.now();
        for (const k of hardwareKeys) {
          if (patch[k] !== undefined) {
            bridgePatchQueueRef.current[k] = patch[k];
            lastHardwarePushAtRef.current[k] = pushNow;
            hasHardwareChange = true;
          }
        }
        if (hasHardwareChange) {
          if (bridgePatchTimerRef.current) {
            window.clearTimeout(bridgePatchTimerRef.current);
          }
          const activePairing = pairing;
          bridgePatchTimerRef.current = window.setTimeout(() => {
            const payload = { ...bridgePatchQueueRef.current, targetDevice: 'pc' };
            bridgePatchQueueRef.current = {};
            bridgePatchTimerRef.current = null;
            void fetch(`/api/bridge/enqueue?pairId=${encodeURIComponent(activePairing.pairId)}`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: {
                'Content-Type': 'application/json',
                'X-Requested-With': 'TOSH-App',
                ...(activePairing.token ? { 'X-Bridge-Token': activePairing.token } : {}),
              },
              body: JSON.stringify({
                actions: [
                  {
                    id: `ui-${Date.now()}`,
                    tool: 'update_system_setting',
                    appId: 'settings',
                    summary: `Sync ${Object.keys(payload).filter((k) => k !== 'targetDevice').join(', ')} on PC`,
                    payload,
                  },
                ],
              }),
            }).catch(() => {});
          }, 250);
        }
      }
    },
    [deviceTarget, pairing]
  );

  const stopSpeaking = useCallback(() => {
    speakGenRef.current += 1;
    if (speakAbortRef.current) {
      speakAbortRef.current.abort();
      speakAbortRef.current = null;
    }
    if (audioPlayerRef.current) {
      audioPlayerRef.current.pause();
      audioPlayerRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    cancelAnimationFrame(speakAnimRef.current);
    if (isSpeakingRef.current) {
      speechEndGraceUntilRef.current = Date.now() + 550;
    }
    isSpeakingRef.current = false;
    setIsSpeaking(false);
    setAmplitude(0);
  }, []);
  stopSpeakingRef.current = stopSpeaking;

  // Speak via Gemini TTS (/api/tosh/speak) with reliable browser SpeechSynthesis fallback
  const speakText = useCallback(
    async (text: string, voiceOverride?: SystemSettings['voiceName']) => {
      const clean = text.trim();
      if (!clean) return;
      if (activeSettings.voiceMuted && !voiceOverride) return;

      stopSpeaking();
      const myGen = ++speakGenRef.current;
      lastSpokenTextRef.current = clean;
      setLastSpokenText(clean);

      const finishSpeech = () => {
        if (speakGenRef.current !== myGen) return;
        cancelAnimationFrame(speakAnimRef.current);
        speechEndGraceUntilRef.current = Date.now() + 550;
        isSpeakingRef.current = false;
        setIsSpeaking(false);
        setAmplitude(0);
      };

      const speakWithBrowserFallback = () => {
        if (speakGenRef.current !== myGen) return;
        if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
          finishSpeech();
          return;
        }
        try {
          const utt = new SpeechSynthesisUtterance(clean.slice(0, 500));
          utt.volume = activeSettings.voiceMuted ? 0 : Math.min(1, Math.max(0, activeSettings.volume / 100));
          utt.rate = 1.02;
          let tick = 0;
          const anim = () => {
            if (speakGenRef.current !== myGen || !window.speechSynthesis.speaking) return;
            tick += 0.25;
            setAmplitude(0.3 + Math.abs(Math.sin(tick)) * 0.5);
            speakAnimRef.current = requestAnimationFrame(anim);
          };
          utt.onstart = () => {
            if (speakGenRef.current !== myGen) return;
            isSpeakingRef.current = true;
            setIsSpeaking(true);
            anim();
          };
          utt.onend = finishSpeech;
          utt.onerror = finishSpeech;
          isSpeakingRef.current = true;
          setIsSpeaking(true);
          window.speechSynthesis.speak(utt);
        } catch {
          finishSpeech();
        }
      };

      const controller = new AbortController();
      speakAbortRef.current = controller;
      const timeoutId = setTimeout(() => controller.abort(), 9000);

      try {
        isSpeakingRef.current = true;
        setIsSpeaking(true);
        const res = await fetch('/api/tosh/speak', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            text: clean,
            voiceName: voiceOverride || activeSettings.voiceName,
          }),
        });
        clearTimeout(timeoutId);
        if (speakGenRef.current !== myGen) return;
        if (!res.ok) {
          speakWithBrowserFallback();
          return;
        }
        const data = await parseApiJson<{ audioBase64?: string }>(res);
        if (speakGenRef.current !== myGen) return;
        if (!data.audioBase64) {
          speakWithBrowserFallback();
          return;
        }

        const audio = new Audio(`data:audio/wav;base64,${data.audioBase64}`);
        audio.volume = activeSettings.voiceMuted
          ? 0
          : Math.min(1, Math.max(0, activeSettings.volume / 100));
        audioPlayerRef.current = audio;

        let tick = 0;
        const animateVoice = () => {
          if (speakGenRef.current !== myGen || !audioPlayerRef.current || audioPlayerRef.current.paused) return;
          tick += 0.25;
          setAmplitude(0.35 + Math.abs(Math.sin(tick)) * 0.55);
          speakAnimRef.current = requestAnimationFrame(animateVoice);
        };

        audio.onplay = () => {
          if (speakGenRef.current !== myGen) return;
          isSpeakingRef.current = true;
          animateVoice();
        };
        audio.onended = finishSpeech;
        audio.onerror = () => {
          if (speakGenRef.current !== myGen) return;
          speakWithBrowserFallback();
        };
        await audio.play();
      } catch {
        clearTimeout(timeoutId);
        if (speakGenRef.current === myGen) {
          speakWithBrowserFallback();
        }
      }
    },
    [activeSettings.voiceMuted, activeSettings.voiceName, activeSettings.volume, stopSpeaking]
  );
  speakTextRef.current = speakText;

  // Render clean state-aware viewport snapshot onto a canvas as fallback or direct screen capture
  const captureDeviceViewportFrame = useCallback((): string | null => {
    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = 540;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = activeSettings.darkMode ? '#0B0D11' : '#F6F7F9';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = activeSettings.darkMode ? '#12151C' : '#FFFFFF';
    ctx.fillRect(36, 36, 888, 468);
    ctx.strokeStyle = activeSettings.darkMode ? '#272D3A' : '#CBD5E1';
    ctx.lineWidth = 2;
    ctx.strokeRect(36, 36, 888, 468);

    ctx.fillStyle = activeSettings.darkMode ? '#F3F5F8' : '#0F172A';
    ctx.font = '600 24px sans-serif';
    ctx.fillText(
      `TOSH ${deviceTarget === 'pc' ? 'Workstation PC' : 'Mobile Phone'} · Active Window: ${activeSettings.activeWindow.toUpperCase()}`,
      64,
      86
    );

    ctx.fillStyle = '#E59A3C';
    ctx.font = '500 16px monospace';
    ctx.fillText(
      `${telemetry.timeString} | Battery: ${telemetry.batteryPct ?? activeSettings.batteryPct}% (${telemetry.batteryLifeLabel}) | Wi-Fi: ${telemetry.wifiSsid} | Brightness: ${activeSettings.brightness}%`,
      64,
      124
    );

    ctx.fillStyle = activeSettings.darkMode ? '#94A3B8' : '#475569';
    ctx.font = '400 15px monospace';
    const previewLines = [
      `Files in Downloads: ${files.filter((f) => f.folder === 'Downloads').map((f) => f.name).join(', ') || 'None'}`,
      `Unread Emails: ${emails.filter((m) => m.unread).length} | Open Tasks: ${tasks.filter((t) => !t.done).length}`,
      `Latest Terminal: ${terminalLines[terminalLines.length - 1] || 'idle'}`,
    ];
    previewLines.forEach((line, idx) => {
      ctx.fillText(line.slice(0, 96), 64, 180 + idx * 34);
    });

    return canvas.toDataURL('image/jpeg', 0.85);
  }, [activeSettings, deviceTarget, emails, files, tasks, telemetry, terminalLines]);

  const applyExecutedActions = useCallback(
    (actions: ExecutedAction[]) => {
      if (!actions || actions.length === 0) return;
      const nowStamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
      const accessedIds = new Set<AppId>();

      for (const act of actions) {
        if (act.status === 'failed') {
          continue;
        }
        accessedIds.add(act.appId);
        const p = act.payload;

        if (act.tool === 'update_system_setting') {
          const target: DeviceTarget = p.targetDevice === 'phone' ? 'phone' : p.targetDevice === 'pc' ? 'pc' : deviceTarget;
          if (p.targetDevice === 'phone' || p.targetDevice === 'pc') {
            setDeviceTarget(target);
          }
          const patch: Partial<SystemSettings> = {};
          if (typeof p.brightness === 'number') patch.brightness = Math.min(100, Math.max(15, p.brightness));
          if (typeof p.volume === 'number') patch.volume = Math.min(100, Math.max(0, p.volume));
          if (typeof p.nightShift === 'boolean') patch.nightShift = p.nightShift;
          if (typeof p.darkMode === 'boolean') patch.darkMode = p.darkMode;
          if (typeof p.doNotDisturb === 'boolean') patch.doNotDisturb = p.doNotDisturb;
          if (typeof p.wifi === 'boolean') patch.wifi = p.wifi;
          if (typeof p.bluetooth === 'boolean') patch.bluetooth = p.bluetooth;
          if (typeof p.screenLock === 'boolean') patch.screenLock = p.screenLock;
          if (
            p.powerMode === 'efficiency' ||
            p.powerMode === 'balanced' ||
            p.powerMode === 'performance'
          ) {
            patch.powerMode = p.powerMode as PowerMode;
          }
          if (typeof p.activeWindow === 'string') {
            patch.activeWindow = p.activeWindow as AppId;
          }
          if (target === 'pc') {
            const pushNow = Date.now();
            (['brightness', 'volume', 'wifi', 'bluetooth'] as const).forEach((k) => {
              if (patch[k] !== undefined) lastHardwarePushAtRef.current[k] = pushNow;
            });
          }
          updateSettings(patch, target, { skipBridgeSync: true });
        } else if (act.tool === 'organize_files') {
          const actionType = String(p.action || '');
          if (actionType === 'batch_move' || actionType === 'rename') {
            const ops = Array.isArray(p.operations)
              ? (p.operations as Array<{
                  fileId: string;
                  targetFolder: FileFolder;
                  subPath?: string;
                  newName?: string;
                }>)
              : [];
            if (ops.length > 0) {
              setFiles((prev) =>
                prev.map((file) => {
                  const match = ops.find((o) => o.fileId === file.id);
                  if (!match) return file;
                  return {
                    ...file,
                    folder: match.targetFolder || file.folder,
                    subPath: match.subPath ?? file.subPath,
                    name: match.newName || file.name,
                    modifiedAt: nowStamp,
                  };
                })
              );
            }
          } else if (actionType === 'create_file' && typeof p.fileName === 'string') {
            const folder = (p.folder as FileFolder) || 'Documents';
            const content = typeof p.content === 'string' ? p.content : '';
            setFiles((prev) => [
              {
                id: `f-${Date.now()}`,
                name: p.fileName as string,
                folder,
                category: inferFileCategory(p.fileName as string),
                sizeBytes: Math.max(256, content.length * 2),
                modifiedAt: nowStamp,
                previewText: content || 'Created by TOSH.',
                content,
              },
              ...prev,
            ]);
          } else if (actionType === 'delete') {
            const targetId = typeof p.deleteFileId === 'string' ? p.deleteFileId : typeof p.fileId === 'string' ? p.fileId : '';
            const targetName = typeof p.fileName === 'string' ? p.fileName.toLowerCase() : '';
            const targetPcPath = typeof p.pcPath === 'string' ? p.pcPath : '';
            const matched = filesRef.current.find(
              (f) =>
                (targetId && f.id === targetId) ||
                (targetPcPath && f.pcPath === targetPcPath) ||
                (targetName && f.name.toLowerCase() === targetName)
            );
            if (matched) {
              const handleEntry = localFileHandlesRef.current.get(matched.id);
              if (handleEntry) {
                void handleEntry.dirHandle
                  .removeEntry(handleEntry.fileHandle.name)
                  .then(() => {
                    localFileHandlesRef.current.delete(matched.id);
                  })
                  .catch(() => {});
              }
              setFiles((prev) => prev.filter((f) => f.id !== matched.id));
            } else if (targetId) {
              setFiles((prev) => prev.filter((f) => f.id !== targetId));
            }
          } else if (actionType === 'update_file') {
            const targetId = typeof p.fileId === 'string' ? p.fileId : '';
            const targetName = typeof p.fileName === 'string' ? p.fileName.toLowerCase() : '';
            const targetPcPath = typeof p.pcPath === 'string' ? p.pcPath : '';
            const matched = filesRef.current.find(
              (f) =>
                (targetId && f.id === targetId) ||
                (targetPcPath && f.pcPath === targetPcPath) ||
                (targetName && f.name.toLowerCase() === targetName)
            );
            if (matched) {
              const incomingText = typeof p.content === 'string' ? p.content : '';
              const findText = typeof p.findText === 'string' ? p.findText : '';
              const appendMode = Boolean(p.append);
              const existing = matched.content ?? matched.previewText ?? '';
              const nextContent = findText
                ? existing.split(findText).join(incomingText)
                : appendMode
                ? `${existing}${existing.endsWith('\n') || !existing ? '' : '\n'}${incomingText}`
                : incomingText;

              const handleEntry = localFileHandlesRef.current.get(matched.id);
              if (handleEntry) {
                void (async () => {
                  try {
                    const writable = await handleEntry.fileHandle.createWritable();
                    await writable.write(nextContent);
                    await writable.close();
                  } catch {
                    // Ignore write errors
                  }
                })();
              }
              setFiles((prev) =>
                prev.map((f) =>
                  f.id === matched.id
                    ? {
                        ...f,
                        content: nextContent,
                        previewText: nextContent.slice(0, 1200) || '(Empty file)',
                        sizeBytes: nextContent.length,
                        modifiedAt: nowStamp,
                      }
                    : f
                )
              );
            }
          }
          updateSettings({ activeWindow: 'files' });
        } else if (act.tool === 'manage_timer_alarm') {
          const actionType = String(p.action || 'set_timer');
          const label = String(p.label || (actionType === 'set_alarm' ? 'Alarm' : 'Timer'));
          if (actionType === 'set_timer') {
            const totalSeconds = Math.max(
              1,
              Math.round(
                Number(p.hours || 0) * 3600 + Number(p.minutes || 0) * 60 + Number(p.seconds || 0)
              )
            );
            setTimers((prev) => [
              {
                id: `tm-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                kind: 'timer',
                label,
                totalSeconds,
                remainingSeconds: totalSeconds,
                running: true,
                completed: false,
                createdAt: nowTimeStr(),
              },
              ...prev,
            ]);
          } else if (actionType === 'set_alarm') {
            const alarmStr = String(p.alarmTime || '07:00').trim();
            const m = alarmStr.match(/^(\d{1,2}):(\d{2})(?:\s*(am|pm))?$/i);
            let targetSec = 60;
            if (m) {
              let hr = Number(m[1]);
              const min = Number(m[2]);
              const ampm = m[3]?.toLowerCase();
              if (ampm === 'pm' && hr < 12) hr += 12;
              if (ampm === 'am' && hr === 12) hr = 0;
              const nowDate = new Date();
              const targetDate = new Date(nowDate);
              targetDate.setHours(hr, min, 0, 0);
              if (targetDate.getTime() <= nowDate.getTime()) {
                targetDate.setDate(targetDate.getDate() + 1);
              }
              targetSec = Math.max(1, Math.round((targetDate.getTime() - nowDate.getTime()) / 1000));
            }
            setTimers((prev) => [
              {
                id: `al-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                kind: 'alarm',
                label: `${label} (${alarmStr})`,
                totalSeconds: targetSec,
                remainingSeconds: targetSec,
                targetTimeStr: alarmStr,
                running: true,
                completed: false,
                createdAt: nowTimeStr(),
              },
              ...prev,
            ]);
          } else if (actionType === 'cancel_timer') {
            const q = String(p.label || '').toLowerCase();
            setTimers((prev) =>
              p.timerId
                ? prev.filter((t) => t.id !== p.timerId)
                : q
                ? prev.filter((t) => !t.label.toLowerCase().includes(q))
                : []
            );
          }
        } else if (act.tool === 'manage_notes') {
          const actionType = String(p.action || 'create_note');
          const title = String(p.title || 'Quick Note');
          const content = String(p.content || '');
          if (actionType === 'create_note') {
            setNotes((prev) => [
              { id: `n-${Date.now()}`, title, content, updatedAt: nowTimeStr() },
              ...prev,
            ]);
          } else if (actionType === 'append_note') {
            setNotes((prev) => {
              const idx = prev.findIndex((n) => n.title.toLowerCase().includes(title.toLowerCase()));
              if (idx < 0) {
                return [{ id: `n-${Date.now()}`, title, content, updatedAt: nowTimeStr() }, ...prev];
              }
              return prev.map((n, i) =>
                i === idx
                  ? { ...n, content: `${n.content}\n• ${content}`.trim(), updatedAt: nowTimeStr() }
                  : n
              );
            });
          } else if (actionType === 'delete_note') {
            setNotes((prev) =>
              prev.filter((n) => n.id !== p.noteId && !n.title.toLowerCase().includes(title.toLowerCase()))
            );
          }
          updateSettings({ activeWindow: 'notes' });
        } else if (act.tool === 'manage_memory') {
          const actionType = String(p.action || 'remember');
          const key = String(p.key || '').trim();
          const value = String(p.value || '').trim();
          const catRaw = String(p.category || 'preference');
          const category: MemoryFact['category'] =
            catRaw === 'contact' || catRaw === 'location' || catRaw === 'fact' ? catRaw : 'preference';
          if (actionType === 'remember' && key && value) {
            setMemoryFacts((prev) => {
              const filtered = prev.filter((m) => m.key.toLowerCase() !== key.toLowerCase());
              return [
                { id: `mem-${Date.now()}`, key, value, category, updatedAt: nowTimeStr() },
                ...filtered,
              ];
            });
          } else if (actionType === 'forget' && key) {
            setMemoryFacts((prev) => prev.filter((m) => !m.key.toLowerCase().includes(key.toLowerCase())));
          }
        } else if (act.tool === 'manage_routines') {
          const actionType = String(p.action || 'run_routine');
          const name = String(p.name || '').trim();
          if (actionType === 'create_routine' && name) {
            setRoutines((prev) => [
              {
                id: `rt-${Date.now()}`,
                name,
                description: String(p.description || name),
                prompt: String(p.prompt || name),
              },
              ...prev,
            ]);
          }
        } else if (act.tool === 'manage_contacts') {
          const cAction = String(p.action || 'list');
          const name = String(p.name || '').trim();
          const phone = String(p.phone || '').trim();
          if (cAction === 'add' && name && phone) {
            handleAddContact({
              name,
              phone,
              relation: typeof p.relation === 'string' ? p.relation : undefined,
              email: typeof p.email === 'string' ? p.email : undefined,
              favorite: typeof p.favorite === 'boolean' ? p.favorite : undefined,
            });
          } else if (cAction === 'update') {
            const qName = name.toLowerCase();
            setContacts((prev) =>
              prev.map((c) =>
                c.id === p.contactId || (qName && c.name.toLowerCase().includes(qName))
                  ? {
                      ...c,
                      ...(name ? { name } : {}),
                      ...(phone ? { phone } : {}),
                      ...(typeof p.relation === 'string' ? { relation: p.relation } : {}),
                      ...(typeof p.email === 'string' ? { email: p.email } : {}),
                      ...(typeof p.favorite === 'boolean' ? { favorite: p.favorite } : {}),
                    }
                  : c
              )
            );
          } else if (cAction === 'delete') {
            const qName = name.toLowerCase();
            setContacts((prev) =>
              prev.filter(
                (c) => c.id !== p.contactId && (!qName || !c.name.toLowerCase().includes(qName))
              )
            );
          }
          setDeviceTarget('phone');
          updateSettings({ activeWindow: 'phone' }, 'phone');
        } else if (act.tool === 'launch_shortcut_action') {
          const actType = String(p.action || '');
          const target = String(p.target || '').toLowerCase();
          if (actType === 'open_app') {
            if (
              ['terminal', 'files', 'calendar', 'notes', 'mail', 'media', 'settings', 'browser', 'vision', 'phone', 'pc_app'].includes(
                target
              )
            ) {
              updateSettings({ activeWindow: target as AppId });
            }
          } else if (actType === 'call_phone' && typeof p.phone === 'string' && p.phone) {
            handleCallContact(
              {
                id: typeof p.contactId === 'string' ? p.contactId : undefined,
                name: typeof p.contactName === 'string' ? p.contactName : String(p.target || p.phone),
                phone: p.phone,
              },
              true
            );
            setDeviceTarget('phone');
            updateSettings({ activeWindow: 'phone' }, 'phone');
          } else if (actType === 'send_sms' || actType === 'send_whatsapp') {
            setDeviceTarget('phone');
            updateSettings({ activeWindow: 'phone' }, 'phone');
          }
        } else if (act.tool === 'control_app') {
          const appId = String(p.appId || '');
          const cmd = String(p.command || '');

          if (appId === 'mail') {
            if (cmd === 'draft_email' || cmd === 'send_email') {
              setEmails((prev) => [
                {
                  id: `m-${Date.now()}`,
                  from: 'toshmanu0@gmail.com',
                  to: String(p.to || 'alex@titanprecision.io'),
                  subject: String(p.subject || 'Re: Follow-up'),
                  preview: String(p.body || 'Draft prepared by TOSH.'),
                  timestamp: nowTimeStr(),
                  unread: false,
                  status: cmd === 'send_email' ? 'sent' : 'draft',
                },
                ...prev,
              ]);
            } else if (cmd === 'edit_draft') {
              const qSub = String(p.subject || '').toLowerCase();
              setEmails((prev) => {
                const targetIdx = prev.findIndex(
                  (m) => m.id === p.taskId || (m.status === 'draft' && (!qSub || m.subject.toLowerCase().includes(qSub)))
                );
                if (targetIdx < 0) return prev;
                return prev.map((m, idx) =>
                  idx === targetIdx
                    ? {
                        ...m,
                        to: typeof p.to === 'string' && p.to ? p.to : m.to,
                        subject: typeof p.subject === 'string' && p.subject ? p.subject : m.subject,
                        preview: typeof p.body === 'string' && p.body ? p.body : m.preview,
                        timestamp: nowTimeStr(),
                      }
                    : m
                );
              });
            } else if (cmd === 'delete_email') {
              const qSub = String(p.subject || '').toLowerCase();
              setEmails((prev) =>
                prev.filter(
                  (m) => m.id !== p.taskId && (!qSub || !m.subject.toLowerCase().includes(qSub))
                )
              );
            } else if (cmd === 'mark_all_read') {
              setEmails((prev) => prev.map((m) => ({ ...m, unread: false })));
            }
            updateSettings({ activeWindow: 'mail' });
          } else if (appId === 'calendar') {
            if (cmd === 'create_event') {
              setEvents((prev) => [
                {
                  id: `e-${Date.now()}`,
                  title: String(p.subject || 'Scheduled Meeting'),
                  time: String(p.time || '16:00 – 16:30'),
                  date: new Date().toISOString().slice(0, 10),
                  location: String(p.location || 'Workstation'),
                },
                ...prev,
              ]);
            } else if (cmd === 'update_event') {
              const qSub = String(p.subject || '').toLowerCase();
              setEvents((prev) =>
                prev.map((ev) =>
                  ev.id === p.taskId || (qSub && ev.title.toLowerCase().includes(qSub))
                    ? {
                        ...ev,
                        title: typeof p.body === 'string' && p.body ? p.body : ev.title,
                        time: typeof p.time === 'string' && p.time ? p.time : ev.time,
                        location: typeof p.location === 'string' && p.location ? p.location : ev.location,
                      }
                    : ev
                )
              );
            } else if (cmd === 'delete_event') {
              const qSub = String(p.subject || '').toLowerCase();
              setEvents((prev) =>
                prev.filter((ev) => ev.id !== p.taskId && (!qSub || !ev.title.toLowerCase().includes(qSub)))
              );
            } else if (cmd === 'add_task') {
              setTasks((prev) => [
                {
                  id: `t-${Date.now()}`,
                  title: String(p.subject || p.body || 'New Task'),
                  done: false,
                  priority: 'high',
                },
                ...prev,
              ]);
            } else if (cmd === 'complete_task' && p.taskId) {
              setTasks((prev) =>
                prev.map((t) => (t.id === p.taskId ? { ...t, done: true } : t))
              );
            } else if (cmd === 'update_task') {
              const qSub = String(p.subject || '').toLowerCase();
              setTasks((prev) =>
                prev.map((t) =>
                  t.id === p.taskId || (qSub && t.title.toLowerCase().includes(qSub))
                    ? { ...t, title: typeof p.body === 'string' && p.body ? p.body : t.title }
                    : t
                )
              );
            } else if (cmd === 'delete_task') {
              const qSub = String(p.subject || '').toLowerCase();
              setTasks((prev) =>
                prev.filter((t) => t.id !== p.taskId && (!qSub || !t.title.toLowerCase().includes(qSub)))
              );
            }
            updateSettings({ activeWindow: 'calendar' });
          } else if (appId === 'notes') {
            const title = String(p.subject || 'Quick Note');
            const body = String(p.body || '');
            if (cmd === 'create_note') {
              setNotes((prev) => [
                { id: `n-${Date.now()}`, title, content: body, updatedAt: nowTimeStr() },
                ...prev,
              ]);
            } else if (cmd === 'update_note') {
              const qTitle = title.toLowerCase();
              setNotes((prev) =>
                prev.map((n) =>
                  n.id === p.taskId || n.title.toLowerCase().includes(qTitle)
                    ? { ...n, content: body || n.content, updatedAt: nowTimeStr() }
                    : n
                )
              );
            } else if (cmd === 'append_note') {
              const qTitle = title.toLowerCase();
              setNotes((prev) =>
                prev.map((n) =>
                  n.id === p.taskId || n.title.toLowerCase().includes(qTitle)
                    ? { ...n, content: `${n.content}\n• ${body}`.trim(), updatedAt: nowTimeStr() }
                    : n
                )
              );
            } else if (cmd === 'delete_note') {
              const qTitle = title.toLowerCase();
              setNotes((prev) =>
                prev.filter((n) => n.id !== p.taskId && !n.title.toLowerCase().includes(qTitle))
              );
            }
            updateSettings({ activeWindow: 'notes' });
          } else if (appId === 'media') {
            if (cmd === 'play') setIsMediaPlaying(true);
            else if (cmd === 'pause') setIsMediaPlaying(false);
            else if (cmd === 'next_track') {
              setActiveTrackIndex((i) => (i + 1) % mediaTracks.length);
              setIsMediaPlaying(true);
            } else if (cmd === 'previous_track') {
              setActiveTrackIndex((i) => (i - 1 + mediaTracks.length) % mediaTracks.length);
              setIsMediaPlaying(true);
            } else if (cmd === 'mute') {
              updateSettings({ volume: 0 }, deviceTarget);
            } else if (cmd === 'select_track') {
              const q = String(p.trackQuery || '').toLowerCase();
              const idx = mediaTracks.findIndex((tr) => tr.title.toLowerCase().includes(q));
              setActiveTrackIndex(idx >= 0 ? idx : 0);
              setIsMediaPlaying(true);
            }
            updateSettings({ activeWindow: 'media' });
          } else if (appId === 'terminal') {
            const shellCmd = String(p.body || 'status');
            setTerminalLines((prev) => [
              ...prev,
              `tosh@workstation:~$ ${shellCmd}`,
              ...(pairing ? [`[queued to PC agent] ${shellCmd}`] : [`host: virtual · target: ${deviceTarget} · modules: ${apps.filter((a) => a.authorized).length}/${apps.length} authorized`]),
            ]);
            updateSettings({ activeWindow: 'terminal' });
          } else if (appId === 'pc_app') {
            updateSettings({ activeWindow: 'pc_app' });
          }
        }
      }

      setApps((prev) =>
        prev.map((a) => (accessedIds.has(a.id) ? { ...a, lastAccessed: nowStamp } : a))
      );
      setActionLog((prev) => [...actions, ...prev].slice(0, 40));

      // Forward PC actions to paired PC Companion Agent (even if initiated from Phone PWA)
      if (pairing) {
        const pcActions = actions.filter(
          (a) => a.status !== 'failed' && a.payload.targetDevice !== 'phone'
        );
        if (pcActions.length > 0) {
          void fetch(`/api/bridge/enqueue?pairId=${encodeURIComponent(pairing.pairId)}`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'TOSH-App',
              ...(pairing.token ? { 'X-Bridge-Token': pairing.token } : {}),
            },
            body: JSON.stringify({ actions: pcActions }),
          })
            .then((r) => {
              if (r.ok) {
                window.setTimeout(() => pollBridgeNowRef.current?.(), 750);
                window.setTimeout(() => pollBridgeNowRef.current?.(), 1750);
              }
            })
            .catch(() => {});
        }
      }

      // Forward Phone actions to configured Android Tasker/MacroDroid webhook if provided
      const phoneActions = actions.filter(
        (a) => a.status !== 'failed' && a.payload.targetDevice === 'phone'
      );
      if (phoneActions.length > 0 && /^https?:\/\//i.test(phoneBridge.androidWebhookUrl.trim())) {
        void fetch(phoneBridge.androidWebhookUrl.trim(), {
          method: 'POST',
          mode: 'no-cors',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ source: 'tosh', actions: phoneActions }),
        }).catch(() => {});
      }
    },
    [apps, deviceTarget, handleAddContact, handleCallContact, mediaTracks, pairing, phoneBridge.androidWebhookUrl, updateSettings]
  );

  const sendCommand = useCallback(
    async (
      overrideText?: string,
      overrideApps?: AppModule[],
      screenFrameOverride?: string | null,
      voiceConfidence?: number
    ) => {
      const prompt = (overrideText ?? inputValue).trim();
      const frameToSend = screenFrameOverride !== undefined ? screenFrameOverride : attachedScreenFrame;

      if (!prompt && !frameToSend) return;
      if (isProcessing) return;

      const userTurn: ConversationTurn = {
        id: `u-${Date.now()}`,
        role: 'user',
        text: prompt || 'Inspect attached screen frame',
        timestamp: nowTimeStr(),
        deviceTarget,
        screenThumbnail: frameToSend || undefined,
      };

      setTurns((prev) => [...prev, userTurn]);
      if (!overrideText) setInputValue('');
      setAttachedScreenFrame(null);
      setIsProcessing(true);

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 40000);

      try {
        const res = await fetch('/api/tosh/command', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'TOSH-App',
            ...(pairing?.token ? { 'X-Bridge-Token': pairing.token } : {}),
          },
          signal: controller.signal,
          body: JSON.stringify({
            prompt,
            history: turns.slice(-6).map((t) => ({ role: t.role, text: t.text })),
            deviceTarget,
            systemState: activeSettings,
            files: files.map((f) => ({
              id: f.id,
              name: f.name,
              folder: f.folder,
              subPath: f.subPath,
              category: f.category,
              sizeBytes: f.sizeBytes,
              source: f.source,
              pcPath: f.pcPath,
              ...(filesAuthorized ? { previewText: (f.content || f.previewText || '').slice(0, 800) } : {}),
            })),
            apps: (overrideApps || apps).map((a) => ({
              id: a.id,
              name: a.name,
              authorized: a.authorized,
            })),
            contacts: contacts.map((c) => ({
              id: c.id,
              name: c.name,
              phone: c.phone,
              relation: c.relation,
              email: c.email,
              favorite: c.favorite,
            })),
            appContext: {
              unreadEmails: emails.filter((e) => e.unread).map((e) => ({
                from: e.from,
                subject: e.subject,
                preview: e.preview,
              })),
              upcomingEvents: events.slice(0, 4),
              openTasks: tasks.filter((t) => !t.done),
              notes: notes.slice(0, 8),
              activeTimers: timers.map((tm) => ({
                id: tm.id,
                label: tm.label,
                remaining: formatCountdown(tm.remainingSeconds),
                running: tm.running,
              })),
              savedRoutines: routines.map((r) => ({ name: r.name, prompt: r.prompt })),
              currentTrack: mediaTracks[activeTrackIndex]?.title,
            },
            userMemory: memoryFacts.map((m) => ({
              key: m.key,
              value: m.value,
              category: m.category,
            })),
            replyStyle: activeSettings.replyStyle || 'concise',
            deviceTelemetry: telemetry,
            pcBridgeConnected: Boolean(bridgeStatus?.connected),
            pairId: pairing?.pairId,
            bridgeToken: pairing?.token,
            allowedPcFolders: bridgeStatus?.allowedFolders || [],
            runningApps: bridgeStatus?.runningApps || [],
            ...(typeof voiceConfidence === 'number' ? { voiceConfidence } : {}),
            screenFrame: frameToSend || undefined,
          }),
        });

        const data = await parseApiJson<{
          replyText?: string;
          executedActions?: ExecutedAction[];
          authorizationRequests?: Array<{
            id: string;
            appId: AppId;
            appName: string;
            reason: string;
            pendingPrompt: string;
          }>;
          citations?: Array<{ title: string; uri: string }>;
          actionLinks?: ActionLink[];
          suggestions?: string[];
          needsClarification?: boolean;
          error?: string;
        }>(res);

        if (!res.ok) {
          throw new Error(data.error || `Server returned ${res.status}`);
        }

        if (data.executedActions && data.executedActions.length > 0) {
          applyExecutedActions(data.executedActions);
        }

        const replyText =
          data.replyText ||
          "I didn't catch a clear action from that — could you repeat what you'd like me to do?";

        const toshTurn: ConversationTurn = {
          id: `t-${Date.now()}`,
          role: 'tosh',
          text: replyText,
          timestamp: nowTimeStr(),
          deviceTarget,
          executedActions: data.executedActions,
          authorizationRequests: data.authorizationRequests,
          citations: data.citations,
          actionLinks: data.actionLinks,
          suggestions: data.suggestions,
          needsClarification: data.needsClarification,
        };

        setTurns((prev) => [...prev, toshTurn]);

        if (replyText) {
          void speakText(replyText);
        }
      } catch (err) {
        const isTimeout = err instanceof Error && err.name === 'AbortError';
        const message = isTimeout
          ? 'Request timed out after 30s. Please retry your command.'
          : err instanceof Error
          ? err.message
          : 'Unable to reach TOSH core.';
        setTurns((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: 'tosh',
            text: message,
            error: message,
            timestamp: nowTimeStr(),
            deviceTarget,
          },
        ]);
      } finally {
        clearTimeout(timeoutId);
        setIsProcessing(false);
      }
    },
    [
      activeSettings,
      activeTrackIndex,
      applyExecutedActions,
      apps,
      attachedScreenFrame,
      bridgeStatus?.allowedFolders,
      bridgeStatus?.connected,
      bridgeStatus?.runningApps,
      contacts,
      deviceTarget,
      emails,
      events,
      files,
      filesAuthorized,
      inputValue,
      isProcessing,
      mediaTracks,
      memoryFacts,
      notes,
      pairing?.pairId,
      pairing?.token,
      routines,
      speakText,
      tasks,
      telemetry,
      timers,
      turns,
    ]
  );

  sendCommandRef.current = sendCommand;
  isProcessingRef.current = isProcessing;
  isSpeakingRef.current = isSpeaking;

  const isLikelySelfEcho = useCallback((candidate: string) => {
    if (!isSpeakingRef.current && Date.now() >= speechEndGraceUntilRef.current) return false;
    const norm = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const cand = norm(candidate);
    const spoken = norm(lastSpokenTextRef.current);
    if (!cand || !spoken) return false;
    if (/^(?:stop|stop talking|quiet|be quiet|silence|shut up|hold on|pause|cancel|hey tosh|tosh)$/.test(cand)) {
      return false;
    }
    if (cand.length >= 4 && spoken.includes(cand)) return true;
    const candWords = cand.split(' ').filter(Boolean);
    if (candWords.length < 2) return false;
    const spokenSet = new Set(spoken.split(' ').filter(Boolean));
    const hits = candWords.filter((w) => spokenSet.has(w)).length;
    return hits / candWords.length >= 0.72;
  }, []);

  // Stop voice helper (explicitly ends continuous listening mode)
  const stopVoiceCapture = useCallback(() => {
    keepListeningRef.current = false;
    if (recognitionRestartTimerRef.current !== null) {
      window.clearTimeout(recognitionRestartTimerRef.current);
      recognitionRestartTimerRef.current = null;
    }
    cancelAnimationFrame(analyserRafRef.current);
    if (!isSpeakingRef.current) setAmplitude(0);
    setIsListening(false);

    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore stop errors
      }
      recognitionRef.current = null;
    }

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    mediaRecorderRef.current = null;

    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      stopVoiceCapture();
    };
  }, [stopVoiceCapture]);

  const toggleVoiceCapture = useCallback(async () => {
    if (isListening || keepListeningRef.current) {
      stopVoiceCapture();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      micStreamRef.current = stream;
      keepListeningRef.current = true;
      setIsListening(true);

      // Real-time Web Audio amplitude meter for AcousticCore
      try {
        const audioCtx = new AudioContext();
        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 64;
        source.connect(analyser);
        const buf = new Uint8Array(analyser.frequencyBinCount);

        const sample = () => {
          if (!micStreamRef.current || !keepListeningRef.current) {
            void audioCtx.close();
            return;
          }
          analyser.getByteFrequencyData(buf);
          const avg = buf.reduce((acc, v) => acc + v, 0) / buf.length;
          if (!isSpeakingRef.current) {
            setAmplitude(Math.min(1, avg / 110));
          }
          analyserRafRef.current = requestAnimationFrame(sample);
        };
        sample();
      } catch {
        // Visualizer optional
      }

      const SpeechRec =
        (window as unknown as { SpeechRecognition?: new () => unknown }).SpeechRecognition ||
        (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

      if (SpeechRec) {
        const spawnRecognizer = () => {
          if (!keepListeningRef.current) return;

          const rec = new SpeechRec() as {
            lang: string;
            interimResults: boolean;
            continuous: boolean;
            onresult: (ev: {
              resultIndex: number;
              results: ArrayLike<{ isFinal: boolean; 0: { transcript: string; confidence?: number } }>;
            }) => void;
            onnomatch?: () => void;
            onerror: (ev?: { error?: string }) => void;
            onend: () => void;
            start: () => void;
            stop: () => void;
          };
          rec.lang = 'en-US';
          rec.interimResults = true;
          rec.continuous = true;

          rec.onresult = (ev) => {
            if (!keepListeningRef.current) return;
            let interim = '';
            const startIdx = typeof ev.resultIndex === 'number' ? ev.resultIndex : 0;

            for (let i = startIdx; i < ev.results.length; i++) {
              const res = ev.results[i];
              const chunk = (res[0]?.transcript || '').trim();
              const confidence = typeof res[0]?.confidence === 'number' ? res[0].confidence : undefined;
              if (!chunk) continue;

              if (res.isFinal) {
                if (isLikelySelfEcho(chunk)) {
                  setInputValue('');
                  continue;
                }
                const stopOnly =
                  isSpeakingRef.current &&
                  /^(?:stop|stop talking|quiet|be quiet|silence|shut up|hold on|pause)$/i.test(chunk);
                stopSpeakingRef.current?.();
                setInputValue('');
                if (!stopOnly) {
                  void sendCommandRef.current?.(chunk, undefined, undefined, confidence);
                }
              } else {
                interim += (interim ? ' ' : '') + chunk;
              }
            }

            if (interim && !isLikelySelfEcho(interim)) {
              setInputValue(interim);
              if (
                isSpeakingRef.current &&
                interim.split(/\s+/).filter(Boolean).length >= 2 &&
                interim.length >= 6
              ) {
                stopSpeakingRef.current?.();
              }
            }
          };

          rec.onnomatch = () => {
            if (!keepListeningRef.current || isSpeakingRef.current || isProcessingRef.current) return;
            const promptMsg = "I didn't catch that clearly — please repeat your command.";
            setTurns((prev) => [
              ...prev,
              {
                id: `clarify-${Date.now()}`,
                role: 'tosh',
                text: promptMsg,
                timestamp: nowTimeStr(),
                deviceTarget,
                needsClarification: true,
              },
            ]);
            void speakTextRef.current?.(promptMsg);
          };

          rec.onerror = (ev) => {
            const errCode = ev?.error || '';
            if (errCode === 'not-allowed' || errCode === 'service-not-allowed' || errCode === 'audio-capture') {
              stopVoiceCapture();
            }
          };

          rec.onend = () => {
            if (recognitionRef.current === rec) {
              recognitionRef.current = null;
            }
            // Browser continuous speech sessions auto-close periodically; keep listening until stopped
            if (keepListeningRef.current) {
              recognitionRestartTimerRef.current = window.setTimeout(() => {
                recognitionRestartTimerRef.current = null;
                spawnRecognizer();
              }, 220);
            }
          };

          recognitionRef.current = rec;
          try {
            rec.start();
          } catch {
            if (keepListeningRef.current) {
              recognitionRestartTimerRef.current = window.setTimeout(() => {
                recognitionRestartTimerRef.current = null;
                spawnRecognizer();
              }, 450);
            }
          }
        };

        spawnRecognizer();
      } else {
        // Fallback: segmented MediaRecorder -> /api/tosh/transcribe
        const startSegmentRecorder = () => {
          if (!keepListeningRef.current || !micStreamRef.current) return;
          const recorder = new MediaRecorder(micStreamRef.current);
          const chunks: BlobPart[] = [];
          recorder.ondataavailable = (e) => {
            if (e.data.size > 0) chunks.push(e.data);
          };
          recorder.onstop = () => {
            const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
            if (blob.size < 400) {
              if (keepListeningRef.current) startSegmentRecorder();
              return;
            }
            const reader = new FileReader();
            reader.onloadend = async () => {
              const base64 = String(reader.result || '');
              if (base64) {
                setIsProcessing(true);
                try {
                  const resp = await fetch('/api/tosh/transcribe', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ audioBase64: base64, mimeType: blob.type }),
                  });
                  const data = await parseApiJson<{ transcript?: string }>(resp);
                  setIsProcessing(false);
                  const tx = (data.transcript || '').trim();
                  if (tx && !isLikelySelfEcho(tx)) {
                    stopSpeakingRef.current?.();
                    setInputValue('');
                    void sendCommandRef.current?.(tx);
                  }
                } catch {
                  setIsProcessing(false);
                }
              }
              if (keepListeningRef.current) {
                startSegmentRecorder();
              }
            };
            reader.readAsDataURL(blob);
          };
          mediaRecorderRef.current = recorder;
          recorder.start();
        };
        startSegmentRecorder();
      }
    } catch (err) {
      stopVoiceCapture();
      const message =
        err instanceof Error ? err.message : 'Microphone access is required for voice commands.';
      setTurns((prev) => [
        ...prev,
        {
          id: `mic-err-${Date.now()}`,
          role: 'tosh',
          text: message,
          error: message,
          timestamp: nowTimeStr(),
          deviceTarget,
        },
      ]);
    }
  }, [deviceTarget, isLikelySelfEcho, isListening, stopVoiceCapture]);

  const handleResolveAuth = useCallback(
    (turnId: string, reqId: string, appId: AppId, granted: boolean, pendingPrompt: string) => {
      setTurns((prev) =>
        prev.map((t) =>
          t.id === turnId && t.authorizationRequests
            ? {
                ...t,
                authorizationRequests: t.authorizationRequests.map((r) =>
                  r.id === reqId ? { ...r, resolved: granted ? 'granted' : 'denied' } : r
                ),
              }
            : t
        )
      );

      if (granted) {
        const updatedApps = apps.map((a) =>
          a.id === appId ? { ...a, authorized: true } : a
        );
        setApps(updatedApps);
        if (pendingPrompt) {
          void sendCommand(pendingPrompt, updatedApps);
        }
      }
    },
    [apps, sendCommand]
  );

  const handleAnalyzeFrame = useCallback(
    async (dataUrl: string, prompt: string, source: ScreenSnapshot['source']) => {
      setIsProcessing(true);
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 40000);
      try {
        const res = await fetch('/api/tosh/command', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'TOSH-App',
            ...(pairing?.token ? { 'X-Bridge-Token': pairing.token } : {}),
          },
          signal: controller.signal,
          body: JSON.stringify({
            prompt,
            deviceTarget,
            systemState: activeSettings,
            apps: apps.map((a) => ({ id: a.id, name: a.name, authorized: a.authorized })),
            pcBridgeConnected: Boolean(bridgeStatus?.connected),
            pairId: pairing?.pairId,
            bridgeToken: pairing?.token,
            allowedPcFolders: bridgeStatus?.allowedFolders || [],
            runningApps: bridgeStatus?.runningApps || [],
            screenFrame: dataUrl,
          }),
        });
        const data = await parseApiJson<{
          replyText?: string;
          executedActions?: ExecutedAction[];
          error?: string;
        }>(res);
        if (!res.ok) throw new Error(data.error || 'Vision analysis failed.');

        if (data.executedActions && data.executedActions.length > 0) {
          applyExecutedActions(data.executedActions);
        }

        const analysis = data.replyText || 'Screen frame analyzed.';
        setSnapshots((prev) => [
          {
            id: `snap-${Date.now()}`,
            timestamp: nowTimeStr(),
            source,
            imageDataUrl: dataUrl,
            analysis,
          },
          ...prev,
        ]);

        setTurns((prev) => [
          ...prev,
          {
            id: `vis-${Date.now()}`,
            role: 'tosh',
            text: analysis,
            timestamp: nowTimeStr(),
            deviceTarget,
            screenThumbnail: dataUrl,
            executedActions: data.executedActions,
          },
        ]);

        void speakText(analysis);
      } catch (err) {
        const isTimeout = err instanceof Error && err.name === 'AbortError';
        const msg = isTimeout
          ? 'Screen analysis timed out after 30s.'
          : err instanceof Error
          ? err.message
          : 'Screen analysis error.';
        setTurns((prev) => [
          ...prev,
          {
            id: `vis-err-${Date.now()}`,
            role: 'tosh',
            text: msg,
            error: msg,
            timestamp: nowTimeStr(),
            deviceTarget,
          },
        ]);
      } finally {
        clearTimeout(timeoutId);
        setIsProcessing(false);
      }
    },
    [activeSettings, applyExecutedActions, apps, bridgeStatus?.allowedFolders, bridgeStatus?.connected, bridgeStatus?.runningApps, deviceTarget, pairing?.pairId, pairing?.token, speakText]
  );

  const coreState: CoreState = isProcessing
    ? 'processing'
    : isSpeaking
    ? 'speaking'
    : isListening
    ? 'listening'
    : 'standby';

  const handleOpenLiveTalk = useCallback(() => {
    setLiveTalkOpen(true);
    if (!isListening && !keepListeningRef.current) {
      void toggleVoiceCapture();
    }
  }, [isListening, toggleVoiceCapture]);

  const handleCloseLiveTalk = useCallback(() => {
    setLiveTalkOpen(false);
    stopVoiceCapture();
    stopSpeaking();
  }, [stopSpeaking, stopVoiceCapture]);

  const handleGeneratePairing = useCallback(async () => {
    const res = await fetch('/api/bridge/pair', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Requested-With': 'TOSH-App' },
    });
    if (!res.ok) return;
    const data = await parseApiJson<BridgePairingState>(res);
    setPairing(data);
  }, []);

  const handleDisconnectPairing = useCallback(async () => {
    if (!pairing) return;
    try {
      await fetch(`/api/bridge/unpair?pairId=${encodeURIComponent(pairing.pairId)}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'X-Requested-With': 'TOSH-App',
          ...(pairing.token ? { 'X-Bridge-Token': pairing.token } : {}),
        },
      });
    } catch {
      // Ignore network errors on unpair
    }
    setPairing(null);
    setBridgeStatus(null);
  }, [pairing]);

  const handleTestPhoneShortcut = useCallback(() => {
    const name = encodeURIComponent(phoneBridge.iosShortcutName.trim() || 'TOSH-Action');
    const sample = encodeURIComponent(
      JSON.stringify([{ tool: 'update_system_setting', appId: 'settings', payload: { brightness: activeSettings.brightness, volume: activeSettings.volume } }])
    );
    window.location.href = `shortcuts://run-shortcut?name=${name}&input=text&text=${sample}`;
  }, [activeSettings.brightness, activeSettings.volume, phoneBridge.iosShortcutName]);

  // 1-second timer countdown tick + chime
  useEffect(() => {
    const hasRunning = timers.some((t) => t.running && !t.completed);
    if (!hasRunning) return;
    const interval = window.setInterval(() => {
      setTimers((prev) =>
        prev.map((tm) => {
          if (!tm.running || tm.completed) return tm;
          const nextSec = tm.remainingSeconds - 1;
          if (nextSec <= 0) {
            playTimerChime(activeSettings.volume);
            void speakText(`${tm.kind === 'alarm' ? 'Alarm' : 'Timer'} finished: ${tm.label}`);
            return { ...tm, remainingSeconds: 0, running: false, completed: true };
          }
          return { ...tm, remainingSeconds: nextSec };
        })
      );
    }, 1000);
    return () => window.clearInterval(interval);
  }, [activeSettings.volume, speakText, timers]);

  const enqueuePcBridgeAction = useCallback(
    async (action: { tool: string; appId: AppId; summary: string; payload: Record<string, unknown> }) => {
      if (!pairing) return false;
      try {
        const res = await fetch(`/api/bridge/enqueue?pairId=${encodeURIComponent(pairing.pairId)}`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'TOSH-App',
            ...(pairing.token ? { 'X-Bridge-Token': pairing.token } : {}),
          },
          body: JSON.stringify({
            actions: [{ id: `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, ...action }],
          }),
        });
        return res.ok;
      } catch {
        return false;
      }
    },
    [pairing]
  );

  const runTerminalCommand = useCallback(
    (rawCmd: string) => {
      const cmd = rawCmd.trim();
      if (!cmd) return;
      const lower = cmd.toLowerCase();

      if (lower === 'clear' || lower === 'cls') {
        setTerminalLines([]);
        return;
      }

      const appendLines = (lines: string[]) => {
        setTerminalLines((prev) => [...prev, `tosh:~$ ${cmd}`, ...lines].slice(-120));
      };

      if (lower === 'help' || lower === '?') {
        appendLines([
          'Available commands:',
          '  help              Show this command list',
          '  status            Show device telemetry, radios, & permissions',
          '  ls [folder]       List files in workspace / permitted folders',
          '  cat <filename>    Read text content of a permitted file',
          '  wifi on|off       Toggle Wi-Fi radio',
          '  bluetooth on|off  Toggle Bluetooth radio',
          '  dark on|off       Toggle dark/light mode',
          '  brightness <n>    Set brightness (15-100)',
          '  volume <n>        Set volume (0-100)',
          '  timer <dur> [lbl] Start countdown timer (e.g., timer 5m Tea)',
          '  sysinfo | ip      Query real paired PC host info',
          '  scan              Scan permitted PC folders',
          '  weather <city>    Check live weather via TOSH',
          '  clear             Clear terminal output',
        ]);
        return;
      }

      if (lower === 'date' || lower === 'time') {
        appendLines([
          `${telemetry.timeString} · ${telemetry.dateString} (${telemetry.timezone}, ${telemetry.utcOffsetLabel})`,
          telemetry.hostTimeDeltaLabel,
        ]);
        return;
      }

      if (lower === 'status' || lower === 'battery' || lower === 'connections' || lower === 'wifi') {
        const authCount = apps.filter((a) => a.authorized).length;
        appendLines([
          `time: ${telemetry.timeString} (${telemetry.timezone}, ${telemetry.utcOffsetLabel}) | ${telemetry.hostTimeDeltaLabel}`,
          `battery: ${telemetry.batteryPct ?? activeSettings.batteryPct}% (${telemetry.batteryLifeLabel}, source: ${telemetry.batterySource}) | power: ${activeSettings.powerMode}`,
          `connections: WAN=${telemetry.online ? 'ONLINE' : 'OFFLINE'} | Wi-Fi=${telemetry.wifiEnabled ? telemetry.wifiSsid : 'OFF'}${telemetry.wifiSignalPct !== null ? ` (${telemetry.wifiSignalPct}%)` : ''} | BT=${telemetry.bluetoothEnabled ? 'ON' : 'OFF'} | Bridge=${telemetry.bridgeConnected ? telemetry.bridgeHost : 'standby'} | API=${telemetry.serverReachable ? `${telemetry.serverLatencyMs ?? '?'}ms` : 'down'}`,
          `target: ${deviceTarget.toUpperCase()} | brightness: ${activeSettings.brightness}% | volume: ${activeSettings.volume}% | modules: ${authCount}/${apps.length} | files: ${files.length}`,
        ]);
        return;
      }

      if (lower === 'ls' || lower.startsWith('ls ') || lower === 'dir' || lower.startsWith('dir ')) {
        if (!filesAuthorized) {
          appendLines(['[warn] File Explorer is restricted. Authorize Files in App Vault or Files tab.']);
          return;
        }
        const arg = cmd.slice(cmd.indexOf(' ') + 1).trim();
        const filterFolder = cmd.includes(' ') && arg ? arg.toLowerCase() : '';
        const matched = files.filter((f) => !filterFolder || f.folder.toLowerCase().includes(filterFolder));
        if (matched.length === 0) {
          appendLines(['(no files matched)']);
        } else {
          appendLines(
            matched.slice(0, 20).map(
              (f) => `[${f.folder}${f.source && f.source !== 'virtual' ? `:${f.source}` : ''}] ${f.name} (${f.sizeBytes} B)`
            )
          );
        }
        if (bridgeStatus?.connected && pairing) {
          void enqueuePcBridgeAction({
            tool: 'control_app',
            appId: 'terminal',
            summary: `PC terminal: ${cmd}`,
            payload: { appId: 'terminal', command: 'run_shell', body: cmd, targetDevice: 'pc' },
          });
        }
        return;
      }

      if (lower.startsWith('cat ') || lower.startsWith('read ')) {
        if (!filesAuthorized) {
          appendLines(['[warn] File Explorer permission required to read files.']);
          return;
        }
        const fname = cmd.slice(cmd.indexOf(' ') + 1).trim().toLowerCase();
        const match = files.find((f) => f.name.toLowerCase() === fname || f.name.toLowerCase().includes(fname));
        if (match) {
          appendLines([`--- ${match.name} (${match.folder}) ---`, match.content || match.previewText || '[binary file]']);
        } else if (bridgeStatus?.connected && pairing) {
          appendLines([`Querying PC agent for "${fname}"...`]);
          void enqueuePcBridgeAction({
            tool: 'control_app',
            appId: 'terminal',
            summary: `PC terminal: ${cmd}`,
            payload: { appId: 'terminal', command: 'run_shell', body: cmd, targetDevice: 'pc' },
          });
        } else {
          appendLines([`cat: ${fname}: No such file in permitted workspace`]);
        }
        return;
      }

      if (lower === 'wifi on' || lower === 'wifi off') {
        const next = lower === 'wifi on';
        updateSettings({ wifi: next });
        appendLines([`Wi-Fi set to ${next ? 'ON' : 'OFF'}`]);
        return;
      }
      if (lower === 'bluetooth on' || lower === 'bluetooth off') {
        const next = lower === 'bluetooth on';
        updateSettings({ bluetooth: next });
        appendLines([`Bluetooth set to ${next ? 'ON' : 'OFF'}`]);
        return;
      }
      if (lower === 'dark on' || lower === 'dark off') {
        const next = lower === 'dark on';
        updateSettings({ darkMode: next });
        appendLines([`Theme set to ${next ? 'dark' : 'light'} mode`]);
        return;
      }
      if (lower === 'night on' || lower === 'night off') {
        const next = lower === 'night on';
        updateSettings({ nightShift: next });
        appendLines([`Night Shift ${next ? 'ON' : 'OFF'}`]);
        return;
      }
      if (lower === 'dnd on' || lower === 'dnd off') {
        const next = lower === 'dnd on';
        updateSettings({ doNotDisturb: next });
        appendLines([`Do Not Disturb ${next ? 'ON' : 'OFF'}`]);
        return;
      }

      const brightMatch = lower.match(/^brightness\s+(\d{1,3})$/);
      if (brightMatch) {
        const val = Math.min(100, Math.max(15, Number(brightMatch[1])));
        updateSettings({ brightness: val });
        appendLines([`Brightness set to ${val}%`]);
        return;
      }
      const volMatch = lower.match(/^volume\s+(\d{1,3})$/);
      if (volMatch) {
        const val = Math.min(100, Math.max(0, Number(volMatch[1])));
        updateSettings({ volume: val });
        appendLines([`Volume set to ${val}%`]);
        return;
      }

      if (lower.startsWith('timer ')) {
        const rest = cmd.slice(6).trim().split(/\s+/);
        const sec = parseDurationToSeconds(rest[0] || '');
        if (sec) {
          const label = rest.slice(1).join(' ') || 'Terminal Timer';
          setTimers((prev) => [
            {
              id: `tm-${Date.now()}`,
              kind: 'timer',
              label,
              totalSeconds: sec,
              remainingSeconds: sec,
              running: true,
              completed: false,
              createdAt: nowTimeStr(),
            },
            ...prev,
          ]);
          appendLines([`Started timer "${label}" (${formatCountdown(sec)})`]);
          return;
        }
      }

      if (lower === 'scan' || lower === 'scan_files') {
        if (!bridgeStatus?.connected || !pairing) {
          appendLines(['[warn] Connect the PC Companion Agent in Settings to scan desktop folders.']);
          return;
        }
        appendLines(['Scanning permitted PC folders...']);
        void enqueuePcBridgeAction({
          tool: 'organize_files',
          appId: 'files',
          summary: 'Scan permitted PC folders',
          payload: { action: 'scan_files', targetDevice: 'pc' },
        });
        return;
      }

      if (['sysinfo', 'ip', 'ipconfig', 'ifconfig', 'pwd', 'whoami'].includes(lower)) {
        if (bridgeStatus?.connected && pairing) {
          appendLines([`[pc] Running "${cmd}" on ${bridgeStatus.agentHostname || 'PC'}...`]);
          void enqueuePcBridgeAction({
            tool: 'control_app',
            appId: 'terminal',
            summary: `PC terminal: ${cmd}`,
            payload: { appId: 'terminal', command: 'run_shell', body: cmd, targetDevice: 'pc' },
          });
        } else {
          appendLines([
            `browser-session | userAgent: ${navigator.platform || 'Web'} | pair PC Agent in Settings for host ${cmd}`,
          ]);
        }
        return;
      }

      // Route natural language or "ask ..." / "weather ..." directly to TOSH AI
      appendLines([`[tosh] Dispatching: "${cmd}"`]);
      void sendCommand(lower.startsWith('ask ') ? cmd.slice(4) : cmd);
    },
    [
      activeSettings,
      apps,
      bridgeStatus,
      deviceTarget,
      enqueuePcBridgeAction,
      files,
      filesAuthorized,
      pairing,
      sendCommand,
      telemetry,
      timers.length,
      updateSettings,
    ]
  );

  // Continuous hands-free "Hey TOSH" wake-word listener (stays active even while speaking)
  useEffect(() => {
    if (!activeSettings.wakeWordEnabled || isListening) return;
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;
    if (!SpeechRec) return;

    let cancelled = false;
    const rec = new SpeechRec() as {
      lang: string;
      interimResults: boolean;
      continuous: boolean;
      onresult: (ev: {
        resultIndex: number;
        results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
      }) => void;
      onend: () => void;
      onerror: () => void;
      start: () => void;
      stop: () => void;
    };
    rec.lang = 'en-US';
    rec.interimResults = true;
    rec.continuous = true;

    rec.onresult = (ev) => {
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const res = ev.results[i];
        const transcript = res[0].transcript.trim();
        if (isLikelySelfEcho(transcript)) continue;
        const wakeMatch = transcript.match(/\b(?:hey|okay|ok|hi)?\s*tosh[\s,.:!]*(.*)$/i);
        if (wakeMatch) {
          const remainder = (wakeMatch[1] || '').trim();
          if (remainder.length >= 3 && res.isFinal) {
            stopSpeakingRef.current?.();
            playTimerChime(Math.min(50, activeSettings.volume));
            try { rec.stop(); } catch { /* ignore */ }
            void sendCommandRef.current?.(remainder);
            break;
          } else if (res.isFinal && remainder.length < 3) {
            stopSpeakingRef.current?.();
            playTimerChime(Math.min(50, activeSettings.volume));
            try { rec.stop(); } catch { /* ignore */ }
            void toggleVoiceCapture();
            break;
          }
        }
      }
    };
    rec.onerror = () => {
      // Quietly avoid spin loop on permission denial
    };
    rec.onend = () => {
      if (!cancelled && activeSettings.wakeWordEnabled) {
        setTimeout(() => {
          if (!cancelled) {
            try { rec.start(); } catch { /* ignore */ }
          }
        }, 500);
      }
    };

    try {
      rec.start();
    } catch {
      // Ignore browser autoplay block
    }

    return () => {
      cancelled = true;
      try {
        rec.stop();
      } catch {
        // Ignore cleanup stop errors
      }
    };
  }, [activeSettings.volume, activeSettings.wakeWordEnabled, isLikelySelfEcho, isListening, toggleVoiceCapture]);

  const handleGenerateBriefing = useCallback(async () => {
    setBriefingLoading(true);
    try {
      const res = await fetch('/api/tosh/briefing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          unreadEmails: emails.filter((e) => e.unread),
          events: events.slice(0, 5),
          openTasks: tasks.filter((t) => !t.done),
          notes: notes.slice(0, 4),
          userMemory: memoryFacts.map((m) => ({ key: m.key, value: m.value })),
        }),
      });
      const data = await parseApiJson<DailyBriefingData & { error?: string }>(res);
      if (!res.ok) throw new Error(data.error || 'Failed to generate daily briefing.');
      setBriefing(data);
      setTurns((prev) => [
        ...prev,
        {
          id: `brief-${Date.now()}`,
          role: 'tosh',
          text: `${data.headline} — ${data.spokenSummary}`,
          timestamp: nowTimeStr(),
          deviceTarget,
          suggestions: ['Start Deep Focus routine', 'Mark all emails read'],
        },
      ]);
      void speakText(data.spokenSummary);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to generate daily briefing.';
      setTurns((prev) => [
        ...prev,
        { id: `brief-err-${Date.now()}`, role: 'tosh', text: msg, error: msg, timestamp: nowTimeStr(), deviceTarget },
      ]);
    } finally {
      setBriefingLoading(false);
    }
  }, [deviceTarget, emails, events, memoryFacts, notes, speakText, tasks]);

  const handleBuildRoutine = useCallback(async (goal: string) => {
    const res = await fetch('/api/tosh/routine-builder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ goal }),
    });
    const data = await parseApiJson<{ name: string; description: string; prompt: string; error?: string }>(res);
    if (!res.ok) throw new Error(data.error || 'Failed to build routine.');
    setRoutines((prev) => [
      { id: `rt-${Date.now()}`, name: data.name, description: data.description, prompt: data.prompt },
      ...prev,
    ]);
  }, []);

  const handleExtractTasksFromText = useCallback(
    async (title: string, content: string) => {
      const res = await fetch('/api/tosh/ai-assist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'extract_tasks', title, content }),
      });
      const data = await parseApiJson<{ resultText: string; extractedTasks?: string[]; error?: string }>(res);
      if (!res.ok) throw new Error(data.error || 'Task extraction failed.');
      const items = data.extractedTasks || [];
      if (items.length > 0) {
        setTasks((prev) => [
          ...items.map((t, i) => ({
            id: `t-ai-${Date.now()}-${i}`,
            title: t,
            done: false,
            priority: 'high' as const,
          })),
          ...prev,
        ]);
      }
      const msg = items.length > 0 ? `Extracted ${items.length} action item(s) from "${title}" into Tasks.` : data.resultText;
      setTurns((prev) => [
        ...prev,
        { id: `ai-ext-${Date.now()}`, role: 'tosh', text: msg, timestamp: nowTimeStr(), deviceTarget },
      ]);
      return msg;
    },
    [deviceTarget]
  );

  const handleAiAssistEmail = useCallback(
    async (email: EmailMessage, mode: 'draft_reply' | 'extract_tasks') => {
      if (mode === 'extract_tasks') {
        await handleExtractTasksFromText(email.subject, `From: ${email.from}\n${email.preview}`);
        return;
      }
      const res = await fetch('/api/tosh/ai-assist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'draft_reply',
          title: email.subject,
          sender: email.from,
          content: email.preview,
        }),
      });
      const data = await parseApiJson<{ subject?: string; resultText: string; error?: string }>(res);
      if (!res.ok) throw new Error(data.error || 'Failed to draft reply.');
      setEmails((prev) => [
        {
          id: `m-draft-${Date.now()}`,
          from: 'toshmanu0@gmail.com',
          to: email.from,
          subject: data.subject || `Re: ${email.subject}`,
          preview: data.resultText,
          timestamp: nowTimeStr(),
          unread: false,
          status: 'draft',
        },
        ...prev,
      ]);
      setTurns((prev) => [
        ...prev,
        {
          id: `ai-draft-${Date.now()}`,
          role: 'tosh',
          text: `Prepared AI reply draft for "${email.subject}".`,
          timestamp: nowTimeStr(),
          deviceTarget,
        },
      ]);
    },
    [deviceTarget, handleExtractTasksFromText]
  );

  const handleAiSummarizeInbox = useCallback(async () => {
    const content = emails
      .filter((e) => e.status === 'inbox')
      .map((e) => `From: ${e.from} | Subject: ${e.subject} | Unread: ${e.unread} | ${e.preview}`)
      .join('\n');
    const res = await fetch('/api/tosh/ai-assist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'summarize', title: 'Inbox Summary', content }),
    });
    const data = await parseApiJson<{ resultText: string }>(res);
    return data.resultText || null;
  }, [emails]);

  const handleAiAssistNotes = useCallback(
    async (mode: 'summarize' | 'extract_tasks') => {
      const content = notes.map((n) => `# ${n.title}\n${n.content}`).join('\n\n');
      if (mode === 'extract_tasks') {
        return handleExtractTasksFromText('Personal Notes', content);
      }
      const res = await fetch('/api/tosh/ai-assist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'summarize', title: 'Personal Notes', content }),
      });
      const data = await parseApiJson<{ resultText: string }>(res);
      return data.resultText || null;
    },
    [handleExtractTasksFromText, notes]
  );

  const handleResetWorkspace = () => {
    localStorage.removeItem(STORAGE_KEY);
    setDeviceTarget('pc');
    setSettingsByDevice(INITIAL_SETTINGS);
    setFiles(INITIAL_FILES);
    setApps(INITIAL_APPS);
    setEmails(INITIAL_EMAILS);
    setEvents(INITIAL_EVENTS);
    setTasks(INITIAL_TASKS);
    setNotes(INITIAL_NOTES);
    setContacts(INITIAL_CONTACTS);
    setCallHistory([]);
    setMemoryFacts(INITIAL_MEMORY);
    setRoutines(INITIAL_ROUTINES);
    setBriefing(null);
    setTimers([]);
    setActionLog([]);
    setTurns([]);
  };

  return (
    <div className="min-h-screen bg-[#F6F7F9] text-slate-900 transition-colors dark:bg-[#0B0D11] dark:text-[#F3F5F8]">
      <OfflineIndicator />
      {/* Subtle Real-Time Display Brightness & Night Shift Overlay */}
      {telemetry.brightnessPct < 100 && (
        <div
          aria-hidden="true"
          style={{ opacity: Math.min(0.28, (100 - telemetry.brightnessPct) / 260) }}
          className="pointer-events-none fixed inset-0 z-40 bg-black transition-opacity duration-200"
        />
      )}
      {activeSettings.nightShift && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-40 bg-amber-500/[0.08] mix-blend-multiply"
        />
      )}

      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        isListening={isListening}
        onToggleVoice={toggleVoiceCapture}
        onOpenLiveTalk={handleOpenLiveTalk}
      />

      <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
          {/* Primary Workspace Viewport */}
          <div className="lg:col-span-7 xl:col-span-8">
            {activeTab === 'command' && (
              <OverviewWorkspace
                deviceTarget={deviceTarget}
                onChangeDevice={setDeviceTarget}
                settings={activeSettings}
                onUpdateSettings={(patch) => updateSettings(patch)}
                apps={apps}
                files={files}
                emails={emails}
                events={events}
                tasks={tasks}
                notes={notes}
                timers={timers}
                onToggleTimer={(id) =>
                  setTimers((prev) =>
                    prev.map((t) => (t.id === id ? { ...t, running: !t.running } : t))
                  )
                }
                onDismissTimer={(id) => setTimers((prev) => prev.filter((t) => t.id !== id))}
                mediaTracks={mediaTracks}
                activeTrackIndex={activeTrackIndex}
                isMediaPlaying={isMediaPlaying}
                onToggleMediaPlay={() => setIsMediaPlaying((p) => !p)}
                onNextTrack={() => {
                  setActiveTrackIndex((i) => (i + 1) % mediaTracks.length);
                  setIsMediaPlaying(true);
                }}
                terminalLines={terminalLines}
                onRunTerminalCmd={runTerminalCommand}
                onClearTerminal={() => setTerminalLines([])}
                bridgeStatus={bridgeStatus}
                actionLog={actionLog}
                onQuickCommand={(prompt) => void sendCommand(prompt)}
                routines={routines}
                onRunRoutine={(rt) => void sendCommand(rt.prompt)}
                onBuildRoutine={handleBuildRoutine}
                onDeleteRoutine={(id) => setRoutines((prev) => prev.filter((r) => r.id !== id))}
                briefing={briefing}
                briefingLoading={briefingLoading}
                onGenerateBriefing={handleGenerateBriefing}
                onSpeakBriefing={(text) => void speakText(text)}
                contacts={contacts}
                callHistory={callHistory}
                onCallContact={(target) => handleCallContact(target, false)}
                onAddContact={handleAddContact}
                telemetry={telemetry}
                viewportRef={viewportRef}
              />
            )}

            {activeTab === 'files' && (
              <FileOrganizer
                files={files}
                filesAuthorized={filesAuthorized}
                onRequestFilesAuth={() =>
                  setApps((prev) =>
                    prev.map((a) => (a.id === 'files' ? { ...a, authorized: true } : a))
                  )
                }
                onCreateFile={(name, folder, previewText) => {
                  const newId = `f-${Date.now()}`;
                  setFiles((prev) => [
                    {
                      id: newId,
                      name,
                      folder,
                      category: inferFileCategory(name),
                      sizeBytes: Math.max(128, previewText.length),
                      modifiedAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
                      previewText: previewText || 'Empty document.',
                      content: previewText,
                    },
                    ...prev,
                  ]);
                  // Write real file to mounted local directory handle if available
                  const rootDir = localRootHandleRef.current;
                  if (rootDir) {
                    void (async () => {
                      try {
                        const fh = await rootDir.getFileHandle(name, { create: true });
                        const writable = await fh.createWritable();
                        await writable.write(previewText || '');
                        await writable.close();
                        localFileHandlesRef.current.set(newId, {
                          id: newId,
                          fileHandle: fh,
                          dirHandle: rootDir,
                        });
                      } catch {
                        // Ignore write permission decline
                      }
                    })();
                  }
                  if (pairing && filesAuthorized) {
                    void enqueuePcBridgeAction({
                      tool: 'organize_files',
                      appId: 'files',
                      summary: `Create ${name} in ${folder}`,
                      payload: { action: 'create_file', fileName: name, folder, content: previewText },
                    });
                  }
                }}
                onMoveFile={(fileId, folder) => {
                  setFiles((prev) =>
                    prev.map((f) => (f.id === fileId ? { ...f, folder } : f))
                  );
                }}
                onDeleteFile={(fileId) => {
                  const target = files.find((f) => f.id === fileId);
                  const handleEntry = localFileHandlesRef.current.get(fileId);
                  if (handleEntry) {
                    void handleEntry.dirHandle
                      .removeEntry(handleEntry.fileHandle.name)
                      .then(() => {
                        localFileHandlesRef.current.delete(fileId);
                      })
                      .catch(() => {});
                  }
                  if (target?.source === 'pc' && pairing && filesAuthorized) {
                    void enqueuePcBridgeAction({
                      tool: 'organize_files',
                      appId: 'files',
                      summary: `Delete ${target.name} from PC storage`,
                      payload: {
                        action: 'delete',
                        deleteFileId: target.id,
                        fileName: target.name,
                        pcPath: target.pcPath,
                        targetDevice: 'pc',
                      },
                    });
                  }
                  setFiles((prev) => prev.filter((f) => f.id !== fileId));
                }}
                onUpdateFile={async (file, newContent) => {
                  const nowStamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
                  const handleEntry = localFileHandlesRef.current.get(file.id);
                  if (handleEntry) {
                    try {
                      const writable = await handleEntry.fileHandle.createWritable();
                      await writable.write(newContent);
                      await writable.close();
                    } catch {
                      // Ignore write permission errors
                    }
                  }
                  if (file.source === 'pc' && pairing && filesAuthorized) {
                    await enqueuePcBridgeAction({
                      tool: 'organize_files',
                      appId: 'files',
                      summary: `Edit ${file.name} on PC`,
                      payload: {
                        action: 'update_file',
                        fileId: file.id,
                        fileName: file.name,
                        pcPath: file.pcPath,
                        content: newContent,
                        targetDevice: 'pc',
                      },
                    });
                  }
                  setFiles((prev) =>
                    prev.map((f) =>
                      f.id === file.id
                        ? {
                            ...f,
                            content: newContent,
                            previewText: newContent.slice(0, 1200) || '(Empty file)',
                            sizeBytes: newContent.length,
                            modifiedAt: nowStamp,
                          }
                        : f
                    )
                  );
                }}
                onImportLocalFiles={(imported, handles, rootDir) => {
                  if (rootDir) localRootHandleRef.current = rootDir;
                  if (handles) {
                    for (const h of handles) {
                      localFileHandlesRef.current.set(h.id, h);
                    }
                  }
                  if (imported.length > 0) {
                    setFiles((prev) => [...imported, ...prev]);
                  }
                }}
                pcBridgeConnected={Boolean(bridgeStatus?.connected)}
                storageInfo={bridgeStatus?.storageInfo}
                onCheckPcStorage={() => {
                  void enqueuePcBridgeAction({
                    tool: 'organize_files',
                    appId: 'files',
                    summary: 'Inspect PC disk storage usage',
                    payload: { action: 'storage_info', targetDevice: 'pc' },
                  });
                }}
                onSyncPcFiles={() => {
                  void enqueuePcBridgeAction({
                    tool: 'organize_files',
                    appId: 'files',
                    summary: 'Sync permitted PC folders',
                    payload: { action: 'scan_files', targetDevice: 'pc' },
                  });
                }}
                onOpenPcFile={(file) => {
                  void enqueuePcBridgeAction({
                    tool: 'organize_files',
                    appId: 'files',
                    summary: `Open ${file.name} on PC`,
                    payload: {
                      action: 'open_file',
                      fileId: file.id,
                      fileName: file.name,
                      pcPath: file.pcPath,
                      targetDevice: 'pc',
                    },
                  });
                }}
                onAskToshAboutFile={(file) => {
                  void sendCommand(`Read my file "${file.name}" and summarize its contents cleanly.`);
                }}
                onExtractTasksFromFile={async (file) => {
                  await handleExtractTasksFromText(file.name, file.content || file.previewText || '');
                }}
                onAutoOrganize={(folder) => {
                  const target = folder === 'All' ? 'all folders' : `my ${folder} folder`;
                  void sendCommand(
                    `Organize ${target} cleanly by file type and project into Documents, Media, Projects, or logical subfolders.`
                  );
                }}
                isProcessing={isProcessing}
              />
            )}

            {activeTab === 'settings' && (
              <SystemSettingsPanel
                deviceTarget={deviceTarget}
                onChangeDevice={setDeviceTarget}
                settings={activeSettings}
                onUpdateSettings={(patch) => updateSettings(patch)}
                onResetWorkspace={handleResetWorkspace}
                onTestVoice={(voice) =>
                  speakText('TOSH audio subsystem calibrated and ready.', voice)
                }
                pairing={pairing}
                bridgeStatus={bridgeStatus}
                onGeneratePairing={handleGeneratePairing}
                onDisconnectPairing={handleDisconnectPairing}
                phoneBridge={phoneBridge}
                onUpdatePhoneBridge={(patch) =>
                  setPhoneBridge((prev) => ({ ...prev, ...patch }))
                }
                onTestPhoneShortcut={handleTestPhoneShortcut}
                memoryFacts={memoryFacts}
                onAddMemory={(key, value, category) =>
                  setMemoryFacts((prev) => [
                    { id: `mem-${Date.now()}`, key, value, category, updatedAt: nowTimeStr() },
                    ...prev.filter((m) => m.key.toLowerCase() !== key.toLowerCase()),
                  ])
                }
                onRemoveMemory={(id) => setMemoryFacts((prev) => prev.filter((m) => m.id !== id))}
                telemetry={telemetry}
              />
            )}

            {activeTab === 'apps' && (
              <AppVault
                apps={apps}
                onToggleAppAuth={(appId) => {
                  setApps((prev) =>
                    prev.map((a) =>
                      a.id === appId ? { ...a, authorized: !a.authorized } : a
                    )
                  );
                }}
                emails={emails}
                onMarkAllEmailsRead={() =>
                  setEmails((prev) => prev.map((m) => ({ ...m, unread: false })))
                }
                onDeleteEmail={(emailId) =>
                  setEmails((prev) => prev.filter((m) => m.id !== emailId))
                }
                events={events}
                onDeleteEvent={(eventId) =>
                  setEvents((prev) => prev.filter((ev) => ev.id !== eventId))
                }
                tasks={tasks}
                onToggleTask={(taskId) =>
                  setTasks((prev) =>
                    prev.map((t) => (t.id === taskId ? { ...t, done: !t.done } : t))
                  )
                }
                onDeleteTask={(taskId) =>
                  setTasks((prev) => prev.filter((t) => t.id !== taskId))
                }
                notes={notes}
                onEditNote={(noteId, title, content) =>
                  setNotes((prev) =>
                    prev.map((n) =>
                      n.id === noteId ? { ...n, title, content, updatedAt: nowTimeStr() } : n
                    )
                  )
                }
                onDeleteNote={(noteId) =>
                  setNotes((prev) => prev.filter((n) => n.id !== noteId))
                }
                mediaTracks={mediaTracks}
                activeTrackIndex={activeTrackIndex}
                isMediaPlaying={isMediaPlaying}
                onToggleMediaPlay={() => setIsMediaPlaying((p) => !p)}
                onNextTrack={() => {
                  setActiveTrackIndex((i) => (i + 1) % mediaTracks.length);
                  setIsMediaPlaying(true);
                }}
                terminalLines={terminalLines}
                onRunTerminalCmd={runTerminalCommand}
                pcBridgeConnected={Boolean(bridgeStatus?.connected)}
                runningApps={bridgeStatus?.runningApps}
                onRefreshRunningApps={() => {
                  void enqueuePcBridgeAction({
                    tool: 'control_app',
                    appId: 'pc_app',
                    summary: 'List open PC desktop software',
                    payload: { appId: 'pc_app', command: 'list_running_apps', targetDevice: 'pc' },
                  });
                }}
                onControlPcSoftware={async ({ command, targetApp, body, contentMode, saveChanges }) => {
                  await enqueuePcBridgeAction({
                    tool: 'control_app',
                    appId: 'pc_app',
                    summary: `${command} (${targetApp})`,
                    payload: {
                      appId: 'pc_app',
                      command,
                      targetApp,
                      body,
                      contentMode,
                      saveChanges,
                      targetDevice: 'pc',
                    },
                  });
                }}
                onAiAssistEmail={handleAiAssistEmail}
                onAiSummarizeInbox={handleAiSummarizeInbox}
                onAiAssistNotes={handleAiAssistNotes}
                contacts={contacts}
                callHistory={callHistory}
                onCallContact={(target) => handleCallContact(target, false)}
                onAddContact={handleAddContact}
                onUpdateContact={handleUpdateContact}
                onDeleteContact={handleDeleteContact}
                onImportContacts={handleImportContacts}
              />
            )}

            {activeTab === 'screen' && (
              <ScreenVisionPanel
                snapshots={snapshots}
                onAnalyzeFrame={handleAnalyzeFrame}
                onCaptureViewport={captureDeviceViewportFrame}
                isProcessing={isProcessing}
              />
            )}
          </div>

          {/* Persistent TOSH Console Dock */}
          <div className="lg:col-span-5 xl:col-span-4 lg:sticky lg:top-[76px] lg:h-[calc(100vh-100px)]">
            <ToshConsole
              coreState={coreState}
              amplitude={amplitude}
              voiceMuted={activeSettings.voiceMuted}
              onToggleMute={() => updateSettings({ voiceMuted: !activeSettings.voiceMuted })}
              wakeWordEnabled={Boolean(activeSettings.wakeWordEnabled)}
              onToggleWakeWord={() =>
                updateSettings({ wakeWordEnabled: !activeSettings.wakeWordEnabled })
              }
              onRequestDailyBriefing={() => void handleGenerateBriefing()}
              deviceTarget={deviceTarget}
              onChangeDevice={setDeviceTarget}
              turns={turns}
              inputValue={inputValue}
              onInputChange={setInputValue}
              onSubmitCommand={(text) => void sendCommand(text)}
              isListening={isListening}
              onToggleVoice={toggleVoiceCapture}
              onOpenLiveTalk={handleOpenLiveTalk}
              attachedScreenFrame={attachedScreenFrame}
              onAttachScreenFrame={() => {
                const frame = captureDeviceViewportFrame();
                if (frame) setAttachedScreenFrame(frame);
              }}
              onClearScreenFrame={() => setAttachedScreenFrame(null)}
              onResolveAuth={handleResolveAuth}
              isProcessing={isProcessing}
              phoneBridge={phoneBridge}
            />
          </div>
        </div>
      </main>

      <ToshVoiceHud
        hidden={liveTalkOpen}
        coreState={coreState}
        isListening={isListening}
        amplitude={amplitude}
        liveTranscript={inputValue}
        lastSpokenText={lastSpokenText}
        wakeWordEnabled={Boolean(activeSettings.wakeWordEnabled)}
        onStopListening={stopVoiceCapture}
        onStopSpeaking={stopSpeaking}
        onStartVoice={() => void toggleVoiceCapture()}
      />

      <LiveTalkModal
        open={liveTalkOpen}
        coreState={coreState}
        isListening={isListening}
        amplitude={amplitude}
        liveTranscript={inputValue}
        latestTurn={turns.length > 0 ? turns[turns.length - 1] : null}
        handsFreeLoop={liveHandsFree}
        onToggleHandsFreeLoop={() => {
          setLiveHandsFree((prev) => {
            const next = !prev;
            if (next && !isListening) void toggleVoiceCapture();
            if (!next && isListening) stopVoiceCapture();
            return next;
          });
        }}
        voiceMuted={activeSettings.voiceMuted}
        onToggleMute={() => updateSettings({ voiceMuted: !activeSettings.voiceMuted })}
        onStartListening={() => void toggleVoiceCapture()}
        onStopListening={stopVoiceCapture}
        onStopSpeaking={stopSpeaking}
        onAttachScreen={() => {
          const frame = captureDeviceViewportFrame();
          if (frame) setAttachedScreenFrame(frame);
        }}
        hasScreenAttached={Boolean(attachedScreenFrame)}
        telemetry={telemetry}
        onClose={handleCloseLiveTalk}
      />
    </div>
  );
}
