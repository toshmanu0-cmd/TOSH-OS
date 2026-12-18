import { useState } from 'react';
import { Brain, Plus, RotateCcw, Trash2, Volume2 } from 'lucide-react';
import { DeviceTarget, MemoryFact, PowerMode, SynchronizedDeviceTelemetry, SystemSettings } from '../types/tosh';
import {
  BridgePairingState,
  BridgeStatusInfo,
  DeviceBridgeCard,
  PhoneBridgeConfig,
} from './DeviceBridgeCard';

interface SystemSettingsPanelProps {
  deviceTarget: DeviceTarget;
  onChangeDevice: (target: DeviceTarget) => void;
  settings: SystemSettings;
  onUpdateSettings: (patch: Partial<SystemSettings>) => void;
  onResetWorkspace: () => void;
  onTestVoice: (voiceName: SystemSettings['voiceName']) => void;
  pairing: BridgePairingState | null;
  bridgeStatus: BridgeStatusInfo | null;
  onGeneratePairing: () => Promise<void>;
  onDisconnectPairing: () => Promise<void>;
  phoneBridge: PhoneBridgeConfig;
  onUpdatePhoneBridge: (patch: Partial<PhoneBridgeConfig>) => void;
  onTestPhoneShortcut: () => void;
  memoryFacts: MemoryFact[];
  onAddMemory: (key: string, value: string, category: MemoryFact['category']) => void;
  onRemoveMemory: (id: string) => void;
  telemetry?: SynchronizedDeviceTelemetry;
}

const VOICES: SystemSettings['voiceName'][] = ['Charon', 'Fenrir', 'Kore', 'Puck', 'Zephyr'];
const POWER_MODES: PowerMode[] = ['efficiency', 'balanced', 'performance'];

export function SystemSettingsPanel({
  deviceTarget,
  onChangeDevice,
  settings,
  onUpdateSettings,
  onResetWorkspace,
  onTestVoice,
  pairing,
  bridgeStatus,
  onGeneratePairing,
  onDisconnectPairing,
  phoneBridge,
  onUpdatePhoneBridge,
  onTestPhoneShortcut,
  memoryFacts,
  onAddMemory,
  onRemoveMemory,
  telemetry,
}: SystemSettingsPanelProps) {
  const [testingVoice, setTestingVoice] = useState(false);
  const [memKey, setMemKey] = useState('');
  const [memVal, setMemVal] = useState('');
  const [memCat, setMemCat] = useState<MemoryFact['category']>('preference');

  const handleVoiceTest = async () => {
    setTestingVoice(true);
    try {
      await onTestVoice(settings.voiceName);
    } finally {
      setTestingVoice(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-[#F3F5F8]">
            System Settings
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Configure display, audio, radios, and power profiles for {deviceTarget === 'pc' ? 'Workstation PC' : 'Mobile Phone'}.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1 dark:bg-white/[0.06]">
            <button
              type="button"
              onClick={() => onChangeDevice('pc')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer ${
                deviceTarget === 'pc'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E232E] dark:text-white'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              PC Profile
            </button>
            <button
              type="button"
              onClick={() => onChangeDevice('phone')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer ${
                deviceTarget === 'phone'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E232E] dark:text-white'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Phone Profile
            </button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* Display & Appearance */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-5 dark:border-white/10 dark:bg-[#12151C]">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            Display & Appearance
          </h2>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="settings-brightness" className="font-medium text-slate-700 dark:text-slate-300">
                Display Brightness
              </label>
              <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {telemetry?.brightnessSource === 'pc-bridge' ? 'PC Hardware · ' : ''}
                {telemetry?.brightnessPct ?? settings.brightness}%
              </span>
            </div>
            <input
              id="settings-brightness"
              type="range"
              min={15}
              max={100}
              value={telemetry?.brightnessPct ?? settings.brightness}
              onChange={(e) => onUpdateSettings({ brightness: Number(e.target.value) })}
              className="w-full accent-amber-500 cursor-pointer"
            />
          </div>

          <div className="flex items-center justify-between gap-4 pt-1">
            <div>
              <p className="text-sm font-medium text-slate-900 dark:text-white">Theme Mode</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Synchronized across console and device mirror
              </p>
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-white/[0.06]">
              <button
                type="button"
                onClick={() => onUpdateSettings({ darkMode: false })}
                className={`rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer ${
                  !settings.darkMode
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Light
              </button>
              <button
                type="button"
                onClick={() => onUpdateSettings({ darkMode: true })}
                className={`rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer ${
                  settings.darkMode
                    ? 'bg-[#1E232E] text-white shadow-sm'
                    : 'text-slate-600'
                }`}
              >
                Dark
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 border-t border-slate-200 pt-4 dark:border-white/10">
            <div>
              <p className="text-sm font-medium text-slate-900 dark:text-white">Night Shift</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Shift display color spectrum warmer for late sessions
              </p>
            </div>
            <button
              type="button"
              onClick={() => onUpdateSettings({ nightShift: !settings.nightShift })}
              className={`min-h-[36px] rounded-md px-3.5 py-1.5 text-xs font-medium cursor-pointer ${
                settings.nightShift
                  ? 'bg-amber-600 text-white dark:bg-amber-500 dark:text-slate-950'
                  : 'bg-slate-100 text-slate-700 dark:bg-white/[0.06] dark:text-slate-300'
              }`}
            >
              {settings.nightShift ? 'Enabled' : 'Disabled'}
            </button>
          </div>
        </section>

        {/* Audio & TOSH Voice */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-5 dark:border-white/10 dark:bg-[#12151C]">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            Audio & Voice Output
          </h2>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="settings-volume" className="font-medium text-slate-700 dark:text-slate-300">
                Master Volume
              </label>
              <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {telemetry?.volumeSource === 'pc-bridge' ? 'PC Hardware · ' : ''}
                {telemetry?.volumeMuted ? 'Muted' : `${telemetry?.volumePct ?? settings.volume}%`}
              </span>
            </div>
            <input
              id="settings-volume"
              type="range"
              min={0}
              max={100}
              value={telemetry?.volumePct ?? settings.volume}
              onChange={(e) =>
                onUpdateSettings({
                  volume: Number(e.target.value),
                  ...(Number(e.target.value) > 0 && settings.voiceMuted ? { voiceMuted: false } : {}),
                })
              }
              className="w-full accent-amber-500 cursor-pointer"
            />
          </div>

          <div className="space-y-2 pt-1">
            <label htmlFor="voice-persona" className="block text-sm font-medium text-slate-900 dark:text-white">
              TOSH Neural Voice
            </label>
            <div className="flex items-center gap-2">
              <select
                id="voice-persona"
                value={settings.voiceName}
                onChange={(e) =>
                  onUpdateSettings({ voiceName: e.target.value as SystemSettings['voiceName'] })
                }
                className="h-10 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 dark:border-white/10 dark:bg-[#0B0D11] dark:text-white cursor-pointer"
              >
                {VOICES.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={handleVoiceTest}
                disabled={testingVoice}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/[0.05] cursor-pointer whitespace-nowrap"
              >
                <Volume2 className="h-3.5 w-3.5" />
                <span>{testingVoice ? 'Playing...' : 'Test Voice'}</span>
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 border-t border-slate-200 pt-4 dark:border-white/10">
            <div>
              <p className="text-sm font-medium text-slate-900 dark:text-white">Spoken Responses</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Automatically speak confirmations aloud
              </p>
            </div>
            <button
              type="button"
              onClick={() => onUpdateSettings({ voiceMuted: !settings.voiceMuted })}
              className={`min-h-[36px] rounded-md px-3.5 py-1.5 text-xs font-medium cursor-pointer ${
                !settings.voiceMuted
                  ? 'bg-amber-600 text-white dark:bg-amber-500 dark:text-slate-950'
                  : 'bg-slate-100 text-slate-700 dark:bg-white/[0.06] dark:text-slate-300'
              }`}
            >
              {settings.voiceMuted ? 'Muted' : 'Active'}
            </button>
          </div>
        </section>

        {/* Connectivity & Power */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 dark:border-white/10 dark:bg-[#12151C]">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            Connectivity & Power
          </h2>

          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-slate-900 dark:text-white">Wi-Fi &amp; Network</p>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {!settings.wifi
                  ? 'Radio disabled'
                  : telemetry
                  ? `${telemetry.wifiSsid}${telemetry.wifiSignalPct !== null ? ` · ${telemetry.wifiSignalPct}%` : ''}${telemetry.downlinkMbps !== null ? ` · ${telemetry.downlinkMbps} Mbps` : ''}`
                  : 'Connected'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onUpdateSettings({ wifi: !settings.wifi })}
              className={`min-h-[36px] rounded-md px-3.5 py-1.5 text-xs font-medium cursor-pointer shrink-0 ${
                settings.wifi
                  ? 'bg-amber-600 text-white dark:bg-amber-500 dark:text-slate-950'
                  : 'bg-slate-100 text-slate-700 dark:bg-white/[0.06] dark:text-slate-300'
              }`}
            >
              {settings.wifi ? 'Connected' : 'Off'}
            </button>
          </div>

          <div className="flex items-center justify-between border-t border-slate-200 pt-4 dark:border-white/10">
            <div>
              <p className="text-sm font-medium text-slate-900 dark:text-white">Bluetooth</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {(telemetry?.bluetoothEnabled ?? settings.bluetooth) ? 'Radio Active' : 'Radio Off'}
                {telemetry ? ` · Battery ${telemetry.batteryPct ?? settings.batteryPct}% (${telemetry.batteryLifeLabel})` : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onUpdateSettings({ bluetooth: !settings.bluetooth })}
              className={`min-h-[36px] rounded-md px-3.5 py-1.5 text-xs font-medium cursor-pointer ${
                settings.bluetooth
                  ? 'bg-amber-600 text-white dark:bg-amber-500 dark:text-slate-950'
                  : 'bg-slate-100 text-slate-700 dark:bg-white/[0.06] dark:text-slate-300'
              }`}
            >
              {settings.bluetooth ? 'On' : 'Off'}
            </button>
          </div>

          {telemetry && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3 text-xs text-slate-600 dark:border-white/10 dark:text-slate-400">
              <span>Synchronized Clock</span>
              <span className="font-mono text-slate-900 dark:text-white tabular-nums">
                {telemetry.timeString} · {telemetry.utcOffsetLabel}
              </span>
            </div>
          )}

          {deviceTarget === 'pc' && bridgeStatus?.recentExecutions && bridgeStatus.recentExecutions[0] && (
            <div
              className={`rounded-lg border px-3 py-2 text-[11px] ${
                bridgeStatus.recentExecutions[0].ok
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                  : 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300'
              }`}
            >
              <span className="font-mono font-semibold mr-1.5">
                {bridgeStatus.recentExecutions[0].ok ? 'PC OK' : 'PC NOTICE'}
              </span>
              {bridgeStatus.recentExecutions[0].summary}
            </div>
          )}

          <div className="border-t border-slate-200 pt-4 space-y-2 dark:border-white/10">
            <p className="text-sm font-medium text-slate-900 dark:text-white">Power Profile</p>
            <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1 dark:bg-white/[0.06]">
              {POWER_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onUpdateSettings({ powerMode: mode })}
                  className={`rounded-md py-1.5 text-xs font-medium capitalize cursor-pointer ${
                    settings.powerMode === mode
                      ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E232E] dark:text-white'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* Focus & State Management */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 dark:border-white/10 dark:bg-[#12151C]">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            Focus & State
          </h2>

          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-slate-900 dark:text-white">Do Not Disturb</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">Suppress incoming notifications</p>
            </div>
            <button
              type="button"
              onClick={() => onUpdateSettings({ doNotDisturb: !settings.doNotDisturb })}
              className={`min-h-[36px] rounded-md px-3.5 py-1.5 text-xs font-medium cursor-pointer ${
                settings.doNotDisturb
                  ? 'bg-amber-600 text-white dark:bg-amber-500 dark:text-slate-950'
                  : 'bg-slate-100 text-slate-700 dark:bg-white/[0.06] dark:text-slate-300'
              }`}
            >
              {settings.doNotDisturb ? 'Active' : 'Off'}
            </button>
          </div>

          <div className="flex items-center justify-between border-t border-slate-200 pt-4 dark:border-white/10">
            <div>
              <p className="text-sm font-medium text-slate-900 dark:text-white">Screen Lock</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">Lock active device viewport</p>
            </div>
            <button
              type="button"
              onClick={() => onUpdateSettings({ screenLock: !settings.screenLock })}
              className={`min-h-[36px] rounded-md px-3.5 py-1.5 text-xs font-medium cursor-pointer ${
                settings.screenLock
                  ? 'bg-amber-600 text-white dark:bg-amber-500 dark:text-slate-950'
                  : 'bg-slate-100 text-slate-700 dark:bg-white/[0.06] dark:text-slate-300'
              }`}
            >
              {settings.screenLock ? 'Locked' : 'Unlocked'}
            </button>
          </div>

          <div className="border-t border-slate-200 pt-4 flex items-center justify-between dark:border-white/10">
            <div>
              <p className="text-sm font-medium text-slate-900 dark:text-white">Reset Workspace</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">Restore default files and permissions</p>
            </div>
            <button
              type="button"
              onClick={onResetWorkspace}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.05] cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset</span>
            </button>
          </div>
        </section>

        <DeviceBridgeCard
          pairing={pairing}
          bridgeStatus={bridgeStatus}
          onGeneratePairing={onGeneratePairing}
          onDisconnectPairing={onDisconnectPairing}
          phoneBridge={phoneBridge}
          onUpdatePhoneBridge={onUpdatePhoneBridge}
          onTestPhoneShortcut={onTestPhoneShortcut}
        />

        {/* TOSH Personal Memory & Intelligence */}
        <section className="md:col-span-2 rounded-xl border border-slate-200 bg-white p-5 space-y-4 dark:border-white/10 dark:bg-[#12151C]">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <Brain className="h-4 w-4 text-amber-500 shrink-0" />
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                  TOSH Intelligence & Personal Memory
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Facts, contacts, and preferences TOSH remembers across sessions.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-white/[0.06]">
                {(['concise', 'detailed'] as const).map((style) => (
                  <button
                    key={style}
                    type="button"
                    onClick={() => onUpdateSettings({ replyStyle: style })}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize cursor-pointer ${
                      (settings.replyStyle || 'concise') === style
                        ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E232E] dark:text-white'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {style} Replies
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => onUpdateSettings({ wakeWordEnabled: !settings.wakeWordEnabled })}
                className={`min-h-[34px] rounded-md px-3 py-1 text-xs font-medium cursor-pointer ${
                  settings.wakeWordEnabled
                    ? 'bg-sky-500/20 text-sky-700 dark:text-sky-300 border border-sky-500/40'
                    : 'bg-slate-100 text-slate-700 dark:bg-white/[0.06] dark:text-slate-300'
                }`}
              >
                {settings.wakeWordEnabled ? 'Hey TOSH Wake Word: On' : 'Hey TOSH Wake Word: Off'}
              </button>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!memKey.trim() || !memVal.trim()) return;
              onAddMemory(memKey.trim(), memVal.trim(), memCat);
              setMemKey('');
              setMemVal('');
            }}
            className="flex flex-wrap items-center gap-2"
          >
            <input
              type="text"
              value={memKey}
              onChange={(e) => setMemKey(e.target.value)}
              placeholder="Label (e.g. Home City, Sarah Phone)"
              className="h-9 flex-1 min-w-[160px] rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs text-slate-900 focus:border-amber-500 focus:outline-none dark:border-white/10 dark:bg-[#0B0D11] dark:text-white"
            />
            <input
              type="text"
              value={memVal}
              onChange={(e) => setMemVal(e.target.value)}
              placeholder="Value (e.g. Nairobi, +15550199)"
              className="h-9 flex-1 min-w-[180px] rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs text-slate-900 focus:border-amber-500 focus:outline-none dark:border-white/10 dark:bg-[#0B0D11] dark:text-white"
            />
            <select
              value={memCat}
              onChange={(e) => setMemCat(e.target.value as MemoryFact['category'])}
              className="h-9 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs text-slate-900 dark:border-white/10 dark:bg-[#0B0D11] dark:text-white cursor-pointer"
            >
              <option value="preference">Preference</option>
              <option value="location">Location</option>
              <option value="contact">Contact</option>
              <option value="fact">Fact</option>
            </select>
            <button
              type="submit"
              disabled={!memKey.trim() || !memVal.trim()}
              className="inline-flex h-9 items-center gap-1 rounded-lg bg-amber-600 px-3 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-40 dark:bg-amber-500 dark:text-slate-950 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Save Memory</span>
            </button>
          </form>

          {memoryFacts.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No personal memory saved yet. Tell TOSH &ldquo;Remember my home city is Tokyo&rdquo; or add one above.
            </p>
          ) : (
            <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 dark:divide-white/10 dark:border-white/10">
              {memoryFacts.map((mem) => (
                <div key={mem.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs">
                  <div className="min-w-0">
                    <span className="font-semibold text-slate-900 dark:text-white">{mem.key}: </span>
                    <span className="text-slate-700 dark:text-slate-300">{mem.value}</span>
                    <span className="ml-2 text-[11px] text-slate-400 capitalize">· {mem.category}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRemoveMemory(mem.id)}
                    aria-label={`Delete memory ${mem.key}`}
                    className="rounded p-1 text-slate-400 hover:text-red-500 cursor-pointer shrink-0"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
