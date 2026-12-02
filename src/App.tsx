import { useCallback, useEffect, useRef, useState } from 'react';
import { AppVault } from './components/AppVault';
import { CoreState } from './components/AcousticCore';
import {
  BridgePairingState,
  BridgeStatusInfo,
  PhoneBridgeConfig,
} from './components/DeviceBridgeCard';
import { FileOrganizer } from './components/FileOrganizer';
import { OverviewWorkspace } from './components/OverviewWorkspace';
import { OfflineIndicator } from './components/PWAInstallButton';
import { ScreenVisionPanel } from './components/ScreenVisionPanel';
import { SystemSettingsPanel } from './components/SystemSettingsPanel';
import { TopBar } from './components/TopBar';
import { ToshConsole } from './components/ToshConsole';
import {
  INITIAL_APPS,
  INITIAL_EMAILS,
  INITIAL_EVENTS,
  INITIAL_FILES,
  INITIAL_MEDIA,
  INITIAL_SETTINGS,
  INITIAL_TASKS,
} from './data/initialState';
import {
  AppId,
  AppModule,
  CalendarEvent,
  ConversationTurn,
  DeviceTarget,
  EmailMessage,
  ExecutedAction,
  FileFolder,
  MediaTrack,
  PowerMode,
  ScreenSnapshot,
  SystemSettings,
  TaskItem,
  VirtualFile,
  WorkspaceTab,
} from './types/tosh';

const STORAGE_KEY = 'tosh_os_workspace_v1';

interface PersistedWorkspace {
  deviceTarget: DeviceTarget;
  settingsByDevice: Record<DeviceTarget, SystemSettings>;
  files: VirtualFile[];
  apps: AppModule[];
  emails: EmailMessage[];
  events: CalendarEvent[];
  tasks: TaskItem[];
  terminalLines: string[];
  actionLog: ExecutedAction[];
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
          apps: parsed.apps,
          emails: parsed.emails || INITIAL_EMAILS,
          events: parsed.events || INITIAL_EVENTS,
          tasks: parsed.tasks || INITIAL_TASKS,
          terminalLines: parsed.terminalLines || [
            'tosh@workstation:~$ status --all',
            'core: nominal · radios: online · 7/8 modules authorized',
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
    terminalLines: [
      'tosh@workstation:~$ status --all',
      'core: nominal · radios: online · 7/8 modules authorized',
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
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const analyserRafRef = useRef<number>(0);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const speakAnimRef = useRef<number>(0);
  const bridgePatchQueueRef = useRef<Record<string, unknown>>({});
  const bridgePatchTimerRef = useRef<number | null>(null);

  const activeSettings = settingsByDevice[deviceTarget];

  useEffect(() => {
    try {
      localStorage.setItem('tosh_phone_bridge_v1', JSON.stringify(phoneBridge));
    } catch {
      // Ignore storage write errors
    }
  }, [phoneBridge]);

  useEffect(() => {
    if (!pairing) {
      setBridgeStatus(null);
      return;
    }
    let cancelled = false;
    const pollStatus = async () => {
      try {
        const res = await fetch(
          `/api/bridge/status?pairId=${encodeURIComponent(pairing.pairId)}`,
          {
            headers: { 'X-Bridge-Token': pairing.token },
          }
        );
        if (!res.ok) return;
        const data = await parseApiJson<BridgeStatusInfo>(res);
        if (!cancelled) setBridgeStatus(data);
      } catch {
        // Ignore transient poll errors
      }
    };
    void pollStatus();
    const id = setInterval(() => void pollStatus(), 4000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [pairing]);

  // Persist state
  useEffect(() => {
    try {
      const payload: PersistedWorkspace = {
        deviceTarget,
        settingsByDevice,
        files,
        apps,
        emails,
        events,
        tasks,
        terminalLines,
        actionLog,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }, [deviceTarget, settingsByDevice, files, apps, emails, events, tasks, terminalLines, actionLog]);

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
        for (const k of hardwareKeys) {
          if (patch[k] !== undefined) {
            bridgePatchQueueRef.current[k] = patch[k];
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
              headers: {
                'Content-Type': 'application/json',
                'X-Bridge-Token': activePairing.token,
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

  // Speak via Gemini TTS (/api/tosh/speak)
  const speakText = useCallback(
    async (text: string, voiceOverride?: SystemSettings['voiceName']) => {
      if (!text.trim()) return;
      if (activeSettings.voiceMuted && !voiceOverride) return;

      if (audioPlayerRef.current) {
        audioPlayerRef.current.pause();
        audioPlayerRef.current = null;
      }
      cancelAnimationFrame(speakAnimRef.current);

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);

      try {
        setIsSpeaking(true);
        const res = await fetch('/api/tosh/speak', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            text,
            voiceName: voiceOverride || activeSettings.voiceName,
          }),
        });
        clearTimeout(timeoutId);
        if (!res.ok) {
          setIsSpeaking(false);
          setAmplitude(0);
          return;
        }
        const data = await parseApiJson<{ audioBase64?: string }>(res);
        if (!data.audioBase64) {
          setIsSpeaking(false);
          setAmplitude(0);
          return;
        }

        const audio = new Audio(`data:audio/wav;base64,${data.audioBase64}`);
        audio.volume = Math.min(1, Math.max(0, activeSettings.volume / 100));
        audioPlayerRef.current = audio;

        let tick = 0;
        const animateVoice = () => {
          if (!audioPlayerRef.current || audioPlayerRef.current.paused) return;
          tick += 0.25;
          setAmplitude(0.35 + Math.abs(Math.sin(tick)) * 0.55);
          speakAnimRef.current = requestAnimationFrame(animateVoice);
        };

        audio.onplay = () => {
          animateVoice();
        };
        audio.onended = () => {
          cancelAnimationFrame(speakAnimRef.current);
          setIsSpeaking(false);
          setAmplitude(0);
        };
        audio.onerror = () => {
          cancelAnimationFrame(speakAnimRef.current);
          setIsSpeaking(false);
          setAmplitude(0);
        };
        await audio.play();
      } catch {
        clearTimeout(timeoutId);
        setIsSpeaking(false);
        setAmplitude(0);
      }
    },
    [activeSettings.voiceMuted, activeSettings.voiceName, activeSettings.volume]
  );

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
      `Brightness: ${activeSettings.brightness}% | Volume: ${activeSettings.volume}% | Night Shift: ${activeSettings.nightShift ? 'ON' : 'OFF'} | Power: ${activeSettings.powerMode}`,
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
  }, [activeSettings, deviceTarget, emails, files, tasks, terminalLines]);

  const applyExecutedActions = useCallback(
    (actions: ExecutedAction[]) => {
      if (!actions || actions.length === 0) return;
      const nowStamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
      const accessedIds = new Set<AppId>();

      for (const act of actions) {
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
                category: 'document',
                sizeBytes: Math.max(256, content.length * 2),
                modifiedAt: nowStamp,
                previewText: content || 'Created by TOSH.',
              },
              ...prev,
            ]);
          } else if (actionType === 'delete' && typeof p.deleteFileId === 'string') {
            setFiles((prev) => prev.filter((f) => f.id !== p.deleteFileId));
          }
          updateSettings({ activeWindow: 'files' });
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
                  date: '2026-11-21',
                  location: String(p.location || 'Workstation'),
                },
                ...prev,
              ]);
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
            }
            updateSettings({ activeWindow: 'calendar' });
          } else if (appId === 'media') {
            if (cmd === 'play') setIsMediaPlaying(true);
            else if (cmd === 'pause') setIsMediaPlaying(false);
            else if (cmd === 'next_track') {
              setActiveTrackIndex((i) => (i + 1) % mediaTracks.length);
              setIsMediaPlaying(true);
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
              `[ok] executed "${shellCmd}" at ${nowTimeStr()}`,
            ]);
            updateSettings({ activeWindow: 'terminal' });
          }
        }
      }

      setApps((prev) =>
        prev.map((a) => (accessedIds.has(a.id) ? { ...a, lastAccessed: nowStamp } : a))
      );
      setActionLog((prev) => [...actions, ...prev].slice(0, 40));

      // Forward PC actions to paired PC Companion Agent (even if initiated from Phone PWA)
      if (pairing) {
        const pcActions = actions.filter((a) => a.payload.targetDevice !== 'phone');
        if (pcActions.length > 0) {
          void fetch(`/api/bridge/enqueue?pairId=${encodeURIComponent(pairing.pairId)}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Bridge-Token': pairing.token,
            },
            body: JSON.stringify({ actions: pcActions }),
          }).catch(() => {});
        }
      }

      // Forward Phone actions to configured Android Tasker/MacroDroid webhook if provided
      const phoneActions = actions.filter((a) => a.payload.targetDevice === 'phone');
      if (phoneActions.length > 0 && /^https?:\/\//i.test(phoneBridge.androidWebhookUrl.trim())) {
        void fetch(phoneBridge.androidWebhookUrl.trim(), {
          method: 'POST',
          mode: 'no-cors',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ source: 'tosh', actions: phoneActions }),
        }).catch(() => {});
      }
    },
    [deviceTarget, mediaTracks, pairing, phoneBridge.androidWebhookUrl, updateSettings]
  );

  const sendCommand = useCallback(
    async (
      overrideText?: string,
      overrideApps?: AppModule[],
      screenFrameOverride?: string | null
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
          headers: { 'Content-Type': 'application/json' },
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
            })),
            apps: (overrideApps || apps).map((a) => ({
              id: a.id,
              name: a.name,
              authorized: a.authorized,
            })),
            appContext: {
              unreadEmails: emails.filter((e) => e.unread).map((e) => ({
                from: e.from,
                subject: e.subject,
                preview: e.preview,
              })),
              upcomingEvents: events.slice(0, 4),
              openTasks: tasks.filter((t) => !t.done),
              currentTrack: mediaTracks[activeTrackIndex]?.title,
            },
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
          error?: string;
        }>(res);

        if (!res.ok) {
          throw new Error(data.error || `Server returned ${res.status}`);
        }

        if (data.executedActions && data.executedActions.length > 0) {
          applyExecutedActions(data.executedActions);
        }

        const toshTurn: ConversationTurn = {
          id: `t-${Date.now()}`,
          role: 'tosh',
          text: data.replyText || 'Done.',
          timestamp: nowTimeStr(),
          deviceTarget,
          executedActions: data.executedActions,
          authorizationRequests: data.authorizationRequests,
          citations: data.citations,
        };

        setTurns((prev) => [...prev, toshTurn]);

        if (data.replyText) {
          void speakText(data.replyText);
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
      deviceTarget,
      emails,
      events,
      files,
      inputValue,
      isProcessing,
      mediaTracks,
      speakText,
      tasks,
      turns,
    ]
  );

  // Stop voice helper
  const stopVoiceCapture = useCallback(() => {
    cancelAnimationFrame(analyserRafRef.current);
    setAmplitude(0);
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
    if (isListening) {
      stopVoiceCapture();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micStreamRef.current = stream;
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
          if (!micStreamRef.current) {
            void audioCtx.close();
            return;
          }
          analyser.getByteFrequencyData(buf);
          const avg = buf.reduce((acc, v) => acc + v, 0) / buf.length;
          setAmplitude(Math.min(1, avg / 110));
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
        const rec = new SpeechRec() as {
          lang: string;
          interimResults: boolean;
          continuous: boolean;
          onresult: (ev: {
            results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
          }) => void;
          onerror: () => void;
          onend: () => void;
          start: () => void;
          stop: () => void;
        };
        rec.lang = 'en-US';
        rec.interimResults = true;
        rec.continuous = false;

        let finalTranscript = '';
        rec.onresult = (ev) => {
          let interim = '';
          for (let i = 0; i < ev.results.length; i++) {
            const res = ev.results[i];
            if (res.isFinal) finalTranscript += res[0].transcript;
            else interim += res[0].transcript;
          }
          setInputValue((finalTranscript + interim).trim());
        };
        rec.onerror = () => {
          stopVoiceCapture();
        };
        rec.onend = () => {
          stopVoiceCapture();
          if (finalTranscript.trim()) {
            void sendCommand(finalTranscript.trim());
          }
        };
        recognitionRef.current = rec;
        rec.start();
      } else {
        // Fallback: MediaRecorder -> /api/tosh/transcribe (gemini-3.5-transcribe)
        const recorder = new MediaRecorder(stream);
        const chunks: BlobPart[] = [];
        recorder.ondataavailable = (e) => {
          if (e.data.size > 0) chunks.push(e.data);
        };
        recorder.onstop = async () => {
          const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
          const reader = new FileReader();
          reader.onloadend = async () => {
            const base64 = String(reader.result || '');
            if (!base64) return;
            setIsProcessing(true);
            try {
              const resp = await fetch('/api/tosh/transcribe', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ audioBase64: base64, mimeType: blob.type }),
              });
              const data = await parseApiJson<{ transcript?: string }>(resp);
              setIsProcessing(false);
              if (data.transcript) {
                setInputValue(data.transcript);
                void sendCommand(data.transcript);
              }
            } catch {
              setIsProcessing(false);
            }
          };
          reader.readAsDataURL(blob);
        };
        mediaRecorderRef.current = recorder;
        recorder.start();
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
  }, [deviceTarget, isListening, sendCommand, stopVoiceCapture]);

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
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            prompt,
            deviceTarget,
            systemState: activeSettings,
            apps: apps.map((a) => ({ id: a.id, name: a.name, authorized: a.authorized })),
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
    [activeSettings, applyExecutedActions, apps, deviceTarget, speakText]
  );

  const coreState: CoreState = isListening
    ? 'listening'
    : isProcessing
    ? 'processing'
    : isSpeaking
    ? 'speaking'
    : 'standby';

  const handleGeneratePairing = useCallback(async () => {
    const res = await fetch('/api/bridge/pair', { method: 'POST' });
    if (!res.ok) return;
    const data = await parseApiJson<BridgePairingState>(res);
    setPairing(data);
  }, []);

  const handleDisconnectPairing = useCallback(async () => {
    if (!pairing) return;
    try {
      await fetch(`/api/bridge/unpair?pairId=${encodeURIComponent(pairing.pairId)}`, {
        method: 'POST',
        headers: { 'X-Bridge-Token': pairing.token },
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

  const handleResetWorkspace = () => {
    localStorage.removeItem(STORAGE_KEY);
    setDeviceTarget('pc');
    setSettingsByDevice(INITIAL_SETTINGS);
    setFiles(INITIAL_FILES);
    setApps(INITIAL_APPS);
    setEmails(INITIAL_EMAILS);
    setEvents(INITIAL_EVENTS);
    setTasks(INITIAL_TASKS);
    setActionLog([]);
    setTurns([]);
  };

  return (
    <div className="min-h-screen bg-[#F6F7F9] text-slate-900 transition-colors dark:bg-[#0B0D11] dark:text-[#F3F5F8]">
      <OfflineIndicator />
      {/* Subtle Real-Time Display Brightness & Night Shift Overlay */}
      {activeSettings.brightness < 100 && (
        <div
          aria-hidden="true"
          style={{ opacity: Math.min(0.55, (100 - activeSettings.brightness) / 140) }}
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
                mediaTracks={mediaTracks}
                activeTrackIndex={activeTrackIndex}
                isMediaPlaying={isMediaPlaying}
                onToggleMediaPlay={() => setIsMediaPlaying((p) => !p)}
                onNextTrack={() => {
                  setActiveTrackIndex((i) => (i + 1) % mediaTracks.length);
                  setIsMediaPlaying(true);
                }}
                terminalLines={terminalLines}
                actionLog={actionLog}
                onQuickCommand={(prompt) => void sendCommand(prompt)}
                viewportRef={viewportRef}
              />
            )}

            {activeTab === 'files' && (
              <FileOrganizer
                files={files}
                onCreateFile={(name, folder, previewText) => {
                  setFiles((prev) => [
                    {
                      id: `f-${Date.now()}`,
                      name,
                      folder,
                      category: 'document',
                      sizeBytes: Math.max(128, previewText.length),
                      modifiedAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
                      previewText: previewText || 'Empty document.',
                    },
                    ...prev,
                  ]);
                }}
                onMoveFile={(fileId, folder) => {
                  setFiles((prev) =>
                    prev.map((f) => (f.id === fileId ? { ...f, folder } : f))
                  );
                }}
                onDeleteFile={(fileId) => {
                  setFiles((prev) => prev.filter((f) => f.id !== fileId));
                }}
                onImportLocalFiles={(imported) => {
                  setFiles((prev) => [...imported, ...prev]);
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
                events={events}
                tasks={tasks}
                onToggleTask={(taskId) =>
                  setTasks((prev) =>
                    prev.map((t) => (t.id === taskId ? { ...t, done: !t.done } : t))
                  )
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
                onRunTerminalCmd={(cmd) => {
                  setTerminalLines((prev) => [
                    ...prev,
                    `tosh@workstation:~$ ${cmd}`,
                    cmd === 'df -h'
                      ? 'Filesystem   Size  Used  Avail  Use%  Mounted on\n/dev/nvme0   1.0T  342G   658G   34%  /'
                      : cmd === 'ls'
                      ? files.slice(0, 6).map((f) => f.name).join('   ')
                      : `[ok] "${cmd}" completed at ${nowTimeStr()}`,
                  ]);
                }}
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
              deviceTarget={deviceTarget}
              onChangeDevice={setDeviceTarget}
              turns={turns}
              inputValue={inputValue}
              onInputChange={setInputValue}
              onSubmitCommand={(text) => void sendCommand(text)}
              isListening={isListening}
              onToggleVoice={toggleVoiceCapture}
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
    </div>
  );
}
