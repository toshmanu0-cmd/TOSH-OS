import { FileCategory } from '../types/tosh';

const SAFE_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:', 'sms:']);

export function sanitizeActionUrl(rawUrl: string): string | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (!SAFE_SCHEMES.has(parsed.protocol.toLowerCase())) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) return `${hrs}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}

export function playTimerChime(volumePct = 70): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const gainLevel = Math.min(0.35, Math.max(0.04, (volumePct / 100) * 0.28));
    const notes = [587.33, 783.99, 1046.5, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = ctx.currentTime + idx * 0.14;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(gainLevel, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.3);
    });
    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 1500);
  } catch {
    // Ignore audio context autoplay errors
  }
}

export function inferFileCategory(filename: string): FileCategory {
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp'].includes(ext)) return 'image';
  if (
    ['ts', 'tsx', 'js', 'jsx', 'mjs', 'py', 'json', 'css', 'html', 'yml', 'yaml', 'sh', 'cmd', 'ps1'].includes(ext)
  ) {
    return 'code';
  }
  if (['zip', 'pkg', 'dmg', 'tar', 'gz', 'rar', '7z', 'exe', 'msi'].includes(ext)) return 'archive';
  if (['csv', 'xlsx', 'xls', 'tsv'].includes(ext)) return 'spreadsheet';
  if (['mp3', 'wav', 'm4a', 'flac', 'ogg'].includes(ext)) return 'audio';
  return 'document';
}

export function isReadableTextFile(filename: string): boolean {
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  return [
    'txt',
    'md',
    'markdown',
    'json',
    'csv',
    'tsv',
    'log',
    'ts',
    'tsx',
    'js',
    'jsx',
    'mjs',
    'py',
    'css',
    'html',
    'xml',
    'yml',
    'yaml',
    'env',
    'ini',
    'cfg',
    'conf',
    'sh',
    'cmd',
    'ps1',
    'sql',
    'java',
    'c',
    'cpp',
    'h',
    'rs',
    'go',
  ].includes(ext);
}

export function parseDurationToSeconds(token: string): number | null {
  const clean = token.trim().toLowerCase();
  const match = clean.match(/^(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours)?$/);
  if (!match) return null;
  const val = Number(match[1]);
  if (!Number.isFinite(val) || val <= 0) return null;
  const unit = match[2] || 'm';
  if (unit.startsWith('h')) return Math.round(val * 3600);
  if (unit.startsWith('s')) return Math.round(val);
  return Math.round(val * 60);
}
