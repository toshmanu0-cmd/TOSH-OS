import { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FolderCheck,
  Laptop,
  Link2,
  Play,
  Smartphone,
  Unplug,
} from 'lucide-react';
import { HostTelemetry, PcStorageInfo, RunningPcApp, VirtualFile } from '../types/tosh';
import { PWAInstallButton } from './PWAInstallButton';

export interface BridgePairingState {
  pairId: string;
  token: string;
}

export interface BridgeStatusInfo {
  connected: boolean;
  lastSeen?: string;
  agentPlatform?: string;
  agentHostname?: string;
  allowedFolders?: string[];
  pcFiles?: VirtualFile[];
  storageInfo?: PcStorageInfo;
  runningApps?: RunningPcApp[];
  hostTelemetry?: HostTelemetry;
  pendingCount: number;
  recentExecutions: Array<{
    id: string;
    summary: string;
    ok: boolean;
    at: string;
    output?: string;
    data?: Record<string, unknown>;
  }>;
}

export interface PhoneBridgeConfig {
  iosShortcutEnabled: boolean;
  iosShortcutName: string;
  androidWebhookUrl: string;
}

interface DeviceBridgeCardProps {
  pairing: BridgePairingState | null;
  bridgeStatus: BridgeStatusInfo | null;
  onGeneratePairing: () => Promise<void>;
  onDisconnectPairing: () => Promise<void>;
  phoneBridge: PhoneBridgeConfig;
  onUpdatePhoneBridge: (patch: Partial<PhoneBridgeConfig>) => void;
  onTestPhoneShortcut: () => void;
}

const FOLDER_OPTIONS = [
  { id: 'downloads', label: 'Downloads' },
  { id: 'documents', label: 'Documents' },
  { id: 'desktop', label: 'Desktop' },
  { id: 'pictures', label: 'Pictures' },
] as const;

export function DeviceBridgeCard({
  pairing,
  bridgeStatus,
  onGeneratePairing,
  onDisconnectPairing,
  phoneBridge,
  onUpdatePhoneBridge,
  onTestPhoneShortcut,
}: DeviceBridgeCardProps) {
  const [busy, setBusy] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [allowedAliases, setAllowedAliases] = useState<string[]>(['downloads', 'documents', 'desktop']);

  const serverOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';

  const allowFlag = allowedAliases.length > 0 ? ` --allow="${allowedAliases.join(',')}"` : '';

  const hasInlineToken = Boolean(pairing?.token);

  const runCommand = pairing && hasInlineToken
    ? `node tosh-pc-agent.mjs --server="${serverOrigin}" --pair="${pairing.pairId}" --token="${pairing.token}"${allowFlag}`
    : '';

  const launcherDownloadUrl = pairing
    ? `/api/bridge/launcher.cmd?pairId=${encodeURIComponent(pairing.pairId)}&server=${encodeURIComponent(serverOrigin)}&allow=${encodeURIComponent(allowedAliases.join(','))}`
    : '';

  const toggleFolderAlias = (id: string) => {
    setAllowedAliases((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handlePair = async () => {
    setBusy(true);
    try {
      await onGeneratePairing();
    } finally {
      setBusy(false);
    }
  };

  const handleCopyCommand = async () => {
    if (!runCommand) return;
    await navigator.clipboard.writeText(runCommand);
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 2000);
  };

  const handleDownloadSilentLauncher = () => {
    if (!pairing) return;
    if (!pairing.token && launcherDownloadUrl) {
      const a = document.createElement('a');
      a.href = launcherDownloadUrl;
      a.download = 'tosh-agent-launcher.cmd';
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }
    const cleanServer = serverOrigin.replace(/[^a-zA-Z0-9:/._-]/g, '');
    const cleanPair = pairing.pairId.replace(/[^a-zA-Z0-9_-]/g, '');
    const cleanToken = pairing.token.replace(/[^a-zA-Z0-9_.-]/g, '');
    const cleanAllow = allowedAliases
      .map((a) => a.replace(/[^a-z]/g, ''))
      .filter(Boolean)
      .join(',');
    const argList = [
      `(([char]34)+$env:TOSH_AGENT_PATH+([char]34))`,
      `'--server=${cleanServer}'`,
      `'--pair=${cleanPair}'`,
      `'--token=${cleanToken}'`,
      ...(cleanAllow ? [`'--allow=${cleanAllow}'`] : []),
    ].join(', ');

    const cmdContent = [
      '@echo off',
      'cd /d "%~dp0"',
      'where node >nul 2>nul',
      'if errorlevel 1 (',
      '  echo Node.js was not found. Please install Node.js 22+ from https://nodejs.org',
      '  pause',
      '  exit /b 1',
      ')',
      'set "TOSH_AGENT_PATH=%~dp0tosh-pc-agent.mjs"',
      'if not exist "%TOSH_AGENT_PATH%" if exist "%USERPROFILE%\\Downloads\\tosh-pc-agent.mjs" set "TOSH_AGENT_PATH=%USERPROFILE%\\Downloads\\tosh-pc-agent.mjs"',
      'if not exist "%TOSH_AGENT_PATH%" if exist "%USERPROFILE%\\Desktop\\tosh-pc-agent.mjs" set "TOSH_AGENT_PATH=%USERPROFILE%\\Desktop\\tosh-pc-agent.mjs"',
      'if not exist "%TOSH_AGENT_PATH%" if exist "%USERPROFILE%\\Documents\\tosh-pc-agent.mjs" set "TOSH_AGENT_PATH=%USERPROFILE%\\Documents\\tosh-pc-agent.mjs"',
      'if not exist "%TOSH_AGENT_PATH%" (',
      '  echo Put tosh-pc-agent.mjs in this folder or your Downloads folder first ^(Step 1^).',
      '  pause',
      '  exit /b 1',
      ')',
      `powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "Start-Process -WindowStyle Hidden -FilePath 'node' -ArgumentList @(${argList})"`,
      '',
    ].join('\r\n');

    const blob = new Blob([cmdContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'tosh-agent-launcher.cmd';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-6 dark:border-white/10 dark:bg-[#12151C] md:col-span-2">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            Native Device Bridge (Real PC & Phone Control)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Pair a lightweight PC Companion Agent for real desktop control, Wi-Fi/Bluetooth toggles, permitted folder access, and terminal diagnostics—even remotely from your phone.
          </p>
        </div>
        <PWAInstallButton />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* PC Companion Agent */}
        <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-3.5 dark:border-white/10 dark:bg-white/[0.02]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Laptop className="h-4 w-4 text-amber-500" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                PC Companion Agent
              </h3>
            </div>
            <span
              className={`font-mono text-[11px] font-medium ${
                bridgeStatus?.connected
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : pairing
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {bridgeStatus?.connected
                ? `Connected · ${bridgeStatus.agentHostname || bridgeStatus.agentPlatform || 'PC'}`
                : pairing
                ? 'Waiting for agent'
                : 'Not paired'}
            </span>
          </div>

          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            Executes real volume, brightness, Wi-Fi, Bluetooth, dark mode, screen lock, app launch, terminal diagnostics, and permitted folder file operations on Windows, macOS, or Linux.
          </p>

          {!pairing ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handlePair()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50 dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400 transition-colors cursor-pointer"
            >
              <Link2 className="h-3.5 w-3.5" />
              <span>{busy ? 'Generating Pair Token...' : 'Pair Real PC'}</span>
            </button>
          ) : (
            <div className="space-y-3">
              {/* Permitted PC Folders selector */}
              <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2 dark:border-white/10 dark:bg-[#0B0D11]">
                <div className="flex items-center gap-1.5 text-xs font-medium text-slate-800 dark:text-slate-200">
                  <FolderCheck className="h-3.5 w-3.5 text-amber-500" />
                  <span>Permitted PC Folders (included in launcher)</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {FOLDER_OPTIONS.map((f) => {
                    const checked = allowedAliases.includes(f.id);
                    return (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => toggleFolderAlias(f.id)}
                        className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                          checked
                            ? 'border-amber-500/60 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                            : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-400'
                        }`}
                      >
                        {checked ? '✓ ' : '+ '}
                        {f.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={`/api/bridge/agent.mjs?server=${encodeURIComponent(serverOrigin)}`}
                  download="tosh-pc-agent.mjs"
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 transition-colors"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>1. Download tosh-pc-agent.mjs</span>
                </a>
                <button
                  type="button"
                  onClick={handleDownloadSilentLauncher}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400 transition-colors cursor-pointer"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>2. Windows Launcher (.cmd)</span>
                </button>
                {hasInlineToken && (
                  <button
                    type="button"
                    onClick={() => void handleCopyCommand()}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/15 dark:bg-transparent dark:text-slate-200 dark:hover:bg-white/5 transition-colors cursor-pointer"
                  >
                    {copiedCmd ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>{copiedCmd ? 'Copied Command' : 'Copy CLI Command'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void onDisconnectPairing()}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-red-600 dark:border-white/15 dark:text-slate-400 dark:hover:text-red-400 transition-colors cursor-pointer"
                >
                  <Unplug className="h-3.5 w-3.5" />
                  <span>Unpair</span>
                </button>
              </div>

              <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
                <strong>Stays paired across shutdowns:</strong> Your browser remembers this pairing permanently until you click <strong>Unpair</strong>. To auto-connect whenever your PC turns on, press <code className="font-mono">Win+R</code>, run <code className="font-mono">shell:startup</code>, and drop <code className="font-mono">tosh-agent-launcher.cmd</code> inside (keeping <code className="font-mono">tosh-pc-agent.mjs</code> in the same folder or in <code className="font-mono">Downloads</code>).
              </p>

              <div className="rounded-md border border-slate-200 bg-white p-2.5 font-mono text-[11px] text-slate-700 break-all dark:border-white/10 dark:bg-[#0B0D11] dark:text-slate-300">
                {runCommand || `Paired permanently (${pairing.pairId}) · Re-download Windows Launcher anytime without re-pairing.`}
              </div>

              {bridgeStatus?.allowedFolders && bridgeStatus.allowedFolders.length > 0 && (
                <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
                  Active permitted folders: {bridgeStatus.allowedFolders.join(', ')}
                </p>
              )}

              {bridgeStatus && bridgeStatus.recentExecutions.length > 0 && (
                <div className="space-y-1 pt-1">
                  <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Recent PC Agent Executions
                  </p>
                  {bridgeStatus.recentExecutions.slice(0, 4).map((ex) => (
                    <div
                      key={ex.id}
                      className="flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300"
                    >
                      <span className="truncate">{ex.summary}</span>
                      <span className={ex.ok ? 'text-emerald-500 font-mono shrink-0' : 'text-amber-500 font-mono shrink-0'}>
                        {ex.ok ? 'OK' : 'WARN'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Phone Automation Bridge (iOS Shortcuts + Android Webhook) */}
        <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-3.5 dark:border-white/10 dark:bg-white/[0.02]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Smartphone className="h-4 w-4 text-sky-500" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Phone Native Bridge (iOS & Android)
              </h3>
            </div>
            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
              {phoneBridge.iosShortcutEnabled ? 'Shortcuts Active' : 'Standby'}
            </span>
          </div>

          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            Mobile browsers sandbox device settings. Enable <strong>Apple Shortcuts</strong> (iPhone) or a <strong>Tasker / MacroDroid</strong> webhook (Android) so phone commands adjust real Brightness, Volume, Focus, Wi-Fi, and apps.
          </p>

          <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-[#0B0D11]">
            <div>
              <p className="text-xs font-medium text-slate-900 dark:text-white">
                iOS Apple Shortcuts Bridge
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Offers 1-tap <code className="font-mono">shortcuts://</code> launch on phone actions
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                onUpdatePhoneBridge({ iosShortcutEnabled: !phoneBridge.iosShortcutEnabled })
              }
              className={`min-h-[32px] rounded-md px-3 py-1 text-xs font-medium cursor-pointer ${
                phoneBridge.iosShortcutEnabled
                  ? 'bg-amber-600 text-white dark:bg-amber-500 dark:text-slate-950'
                  : 'bg-slate-100 text-slate-700 dark:bg-white/[0.06] dark:text-slate-300'
              }`}
            >
              {phoneBridge.iosShortcutEnabled ? 'Enabled' : 'Disabled'}
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <label
                htmlFor="ios-shortcut-name"
                className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
              >
                iOS Shortcut Name
              </label>
              <input
                id="ios-shortcut-name"
                type="text"
                value={phoneBridge.iosShortcutName}
                onChange={(e) => onUpdatePhoneBridge({ iosShortcutName: e.target.value })}
                placeholder="TOSH-Action"
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 dark:border-white/10 dark:bg-[#0B0D11] dark:text-white"
              />
            </div>

            <div>
              <label
                htmlFor="android-webhook-url"
                className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
              >
                Android Tasker / MacroDroid URL
              </label>
              <input
                id="android-webhook-url"
                type="url"
                value={phoneBridge.androidWebhookUrl}
                onChange={(e) => onUpdatePhoneBridge({ androidWebhookUrl: e.target.value })}
                placeholder="https://trigger.macrodroid.com/..."
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 dark:border-white/10 dark:bg-[#0B0D11] dark:text-white"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              In Apple Shortcuts, create a Shortcut named <strong className="font-mono">{phoneBridge.iosShortcutName || 'TOSH-Action'}</strong> that reads <em>Shortcut Input</em> JSON.
            </p>
            <button
              type="button"
              onClick={onTestPhoneShortcut}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/15 dark:bg-transparent dark:text-slate-200 dark:hover:bg-white/5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Play className="h-3 w-3" />
              <span>Test iOS Shortcut</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
