export type DeviceTarget = 'pc' | 'phone';

export type WorkspaceTab = 'command' | 'files' | 'settings' | 'apps' | 'screen';

export type PowerMode = 'efficiency' | 'balanced' | 'performance';

export type AppId =
  | 'settings'
  | 'files'
  | 'vision'
  | 'terminal'
  | 'browser'
  | 'calendar'
  | 'media'
  | 'mail'
  | 'notes'
  | 'phone'
  | 'pc_app';

export interface SystemSettings {
  brightness: number; // 15 - 100
  volume: number; // 0 - 100
  nightShift: boolean;
  darkMode: boolean;
  doNotDisturb: boolean;
  wifi: boolean;
  bluetooth: boolean;
  powerMode: PowerMode;
  screenLock: boolean;
  voiceMuted: boolean;
  voiceName: 'Charon' | 'Fenrir' | 'Kore' | 'Puck' | 'Zephyr';
  replyStyle?: 'concise' | 'detailed';
  wakeWordEnabled?: boolean;
  batteryPct: number;
  activeWindow: AppId;
}

export type FileFolder = 'Downloads' | 'Desktop' | 'Documents' | 'Media' | 'Projects';

export type FileCategory = 'document' | 'image' | 'code' | 'archive' | 'spreadsheet' | 'audio' | 'folder';

export interface VirtualFile {
  id: string;
  name: string;
  folder: FileFolder;
  subPath?: string;
  category: FileCategory;
  sizeBytes: number;
  modifiedAt: string;
  previewText?: string;
  content?: string;
  imageUrl?: string;
  source?: 'virtual' | 'local' | 'pc';
  pcPath?: string;
}

export interface EmailMessage {
  id: string;
  from: string;
  to: string;
  subject: string;
  preview: string;
  timestamp: string;
  unread: boolean;
  status: 'inbox' | 'draft' | 'sent';
}

export interface CalendarEvent {
  id: string;
  title: string;
  time: string;
  date: string;
  location: string;
}

export interface TaskItem {
  id: string;
  title: string;
  done: boolean;
  priority: 'high' | 'normal';
}

export interface NoteItem {
  id: string;
  title: string;
  content: string;
  updatedAt: string;
}

export interface MemoryFact {
  id: string;
  key: string;
  value: string;
  category: 'preference' | 'contact' | 'location' | 'fact';
  updatedAt: string;
}

export interface AutomationRoutine {
  id: string;
  name: string;
  description: string;
  prompt: string;
}

export interface DailyBriefingData {
  headline: string;
  spokenSummary: string;
  weatherSummary: string;
  priorities: string[];
  generatedAt: string;
  modelUsed?: string;
}

export interface TimerAlarmItem {
  id: string;
  kind: 'timer' | 'alarm';
  label: string;
  totalSeconds: number;
  remainingSeconds: number;
  targetTimeStr?: string;
  running: boolean;
  completed: boolean;
  createdAt: string;
}

export interface ActionLink {
  label: string;
  url: string;
  kind: 'maps' | 'call' | 'sms' | 'whatsapp' | 'web' | 'mail';
}

export interface MediaTrack {
  id: string;
  title: string;
  artist: string;
  duration: string;
}

export interface AppModule {
  id: AppId;
  name: string;
  category: string;
  description: string;
  platforms: ('PC' | 'Phone')[];
  authorized: boolean;
  scopes: string[];
  lastAccessed: string | null;
}

export interface ExecutedAction {
  id: string;
  tool: string;
  appId: AppId;
  summary: string;
  status?: 'executed' | 'failed' | 'queued';
  reason?: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

export interface AuthorizationRequest {
  id: string;
  appId: AppId;
  appName: string;
  reason: string;
  pendingPrompt: string;
  resolved?: 'granted' | 'denied';
}

export interface Citation {
  title: string;
  uri: string;
}

export interface ConversationTurn {
  id: string;
  role: 'user' | 'tosh';
  text: string;
  timestamp: string;
  deviceTarget: DeviceTarget;
  screenThumbnail?: string;
  executedActions?: ExecutedAction[];
  authorizationRequests?: AuthorizationRequest[];
  citations?: Citation[];
  actionLinks?: ActionLink[];
  suggestions?: string[];
  needsClarification?: boolean;
  error?: string;
}

export interface ScreenSnapshot {
  id: string;
  timestamp: string;
  source: 'screen' | 'camera' | 'viewport';
  imageDataUrl: string;
  analysis: string;
}

export interface PcStorageInfo {
  freeBytes: number;
  totalBytes: number;
  usedByAllowedBytes: number;
  fileCount: number;
  updatedAt?: string;
}

export interface RunningPcApp {
  processName: string;
  title: string;
}

export interface Contact {
  id: string;
  name: string;
  phone: string;
  relation?: string;
  email?: string;
  favorite?: boolean;
  lastCalled?: string;
}

export interface CallLogEntry {
  id: string;
  contactId?: string;
  name: string;
  phone: string;
  timestamp: string;
  targetDevice: DeviceTarget;
}

export interface HostTelemetry {
  batteryPct?: number | null;
  charging?: boolean | null;
  estimatedMinutes?: number | null;
  powerSource?: 'AC' | 'Battery' | 'Unknown';
  brightnessPct?: number | null;
  volumePct?: number | null;
  volumeMuted?: boolean | null;
  wifiConnected?: boolean;
  wifiSsid?: string;
  wifiSignalPct?: number | null;
  wifiStandard?: string;
  ethernetConnected?: boolean;
  bluetoothEnabled?: boolean | null;
  ipv4Addresses?: Array<{ iface: string; address: string }>;
  hostTimeIso?: string;
  hostTimezone?: string;
  uptimeSeconds?: number;
  collectedAt?: string;
}

export interface SynchronizedDeviceTelemetry {
  // Active inspected device battery
  batteryPct: number | null;
  batterySupported: boolean;
  charging: boolean | null;
  batteryLifeLabel: string;
  batterySource: 'pc-bridge' | 'browser' | 'profile';
  // Display & Audio synchronization
  brightnessPct: number;
  brightnessSource: 'pc-bridge' | 'profile';
  volumePct: number;
  volumeMuted: boolean;
  volumeSource: 'pc-bridge' | 'profile';
  // Browser-specific battery
  browserBatteryPct: number | null;
  browserCharging: boolean | null;
  browserBatterySupported: boolean;
  browserBatteryLifeLabel: string;
  // Connections
  online: boolean;
  wifiEnabled: boolean;
  wifiConnected: boolean;
  wifiSsid: string;
  wifiSignalPct: number | null;
  networkType: string;
  effectiveType: string;
  downlinkMbps: number | null;
  rttMs: number | null;
  saveData: boolean;
  ethernetConnected: boolean;
  bluetoothEnabled: boolean;
  bridgeConnected: boolean;
  bridgeHost: string;
  bridgePlatform: string;
  ipv4Summary: string;
  serverReachable: boolean;
  serverLatencyMs: number | null;
  // Synchronized time
  timeString: string;
  shortTimeString: string;
  dateString: string;
  timezone: string;
  utcOffsetLabel: string;
  hostTimeDeltaLabel: string;
  timestampIso: string;
}
