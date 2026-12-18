import { useEffect, useMemo, useRef, useState } from 'react';
import { BridgeStatusInfo } from '../components/DeviceBridgeCard';
import { DeviceTarget, SynchronizedDeviceTelemetry, SystemSettings } from '../types/tosh';

interface BatteryManagerLike extends EventTarget {
  charging: boolean;
  chargingTime: number;
  dischargingTime: number;
  level: number;
}

interface NetworkInformationLike extends EventTarget {
  type?: string;
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  saveData?: boolean;
}

interface BrowserBatteryState {
  supported: boolean;
  levelPct: number | null;
  charging: boolean | null;
  chargingTime: number | null;
  dischargingTime: number | null;
}

interface BrowserNetworkState {
  online: boolean;
  type: string;
  effectiveType: string;
  downlinkMbps: number | null;
  rttMs: number | null;
  saveData: boolean;
}

function formatDurationSeconds(seconds: number | null | undefined, suffix: string): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0 || seconds > 86400 * 7) {
    return '';
  }
  const totalMin = Math.round(seconds / 60);
  if (totalMin < 1) return `<1m ${suffix}`;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hrs === 0) return `${mins}m ${suffix}`;
  if (mins === 0) return `${hrs}h ${suffix}`;
  return `${hrs}h ${mins}m ${suffix}`;
}

function formatMinutesRemaining(minutes: number | null | undefined): string {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0 || minutes > 60 * 72) {
    return '';
  }
  const hrs = Math.floor(minutes / 60);
  const mins = Math.round(minutes % 60);
  if (hrs === 0) return `${mins}m left`;
  if (mins === 0) return `${hrs}h left`;
  return `${hrs}h ${mins}m left`;
}

function formatUtcOffset(date: Date): string {
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const hrs = Math.floor(abs / 60);
  const mins = abs % 60;
  return mins === 0 ? `UTC${sign}${hrs}` : `UTC${sign}${hrs}:${String(mins).padStart(2, '0')}`;
}

function readBrowserNetwork(): BrowserNetworkState {
  if (typeof navigator === 'undefined') {
    return {
      online: true,
      type: 'unknown',
      effectiveType: '',
      downlinkMbps: null,
      rttMs: null,
      saveData: false,
    };
  }
  const nav = navigator as Navigator & {
    connection?: NetworkInformationLike;
    mozConnection?: NetworkInformationLike;
    webkitConnection?: NetworkInformationLike;
  };
  const conn = nav.connection || nav.mozConnection || nav.webkitConnection;
  return {
    online: nav.onLine,
    type: conn?.type ? String(conn.type) : nav.onLine ? 'wifi' : 'offline',
    effectiveType: conn?.effectiveType ? String(conn.effectiveType) : '',
    downlinkMbps: typeof conn?.downlink === 'number' ? Number(conn.downlink.toFixed(1)) : null,
    rttMs: typeof conn?.rtt === 'number' ? Math.round(conn.rtt) : null,
    saveData: Boolean(conn?.saveData),
  };
}

export function useDeviceTelemetry(params: {
  deviceTarget: DeviceTarget;
  settings: SystemSettings;
  bridgeStatus: BridgeStatusInfo | null;
}): SynchronizedDeviceTelemetry {
  const { deviceTarget, settings, bridgeStatus } = params;

  const [now, setNow] = useState<Date>(() => new Date());
  const [browserBattery, setBrowserBattery] = useState<BrowserBatteryState>({
    supported: false,
    levelPct: null,
    charging: null,
    chargingTime: null,
    dischargingTime: null,
  });
  const [browserNet, setBrowserNet] = useState<BrowserNetworkState>(readBrowserNetwork);
  const [serverReachable, setServerReachable] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [serverLatencyMs, setServerLatencyMs] = useState<number | null>(null);
  const healthTimerRef = useRef<number | null>(null);

  // Synchronized 1-second clock aligned closely to the second boundary
  useEffect(() => {
    let intervalId: number | null = null;
    const msToNextSecond = 1000 - (Date.now() % 1000) + 15;
    const alignTimer = window.setTimeout(() => {
      setNow(new Date());
      intervalId = window.setInterval(() => {
        setNow(new Date());
      }, 1000);
    }, msToNextSecond);

    return () => {
      window.clearTimeout(alignTimer);
      if (intervalId !== null) window.clearInterval(intervalId);
    };
  }, []);

  // Real Battery Status API (Chrome / Edge / Android PWA / Desktop)
  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryManagerLike> };
    if (typeof nav.getBattery !== 'function') return;

    let mounted = true;
    let manager: BatteryManagerLike | null = null;

    const syncBattery = () => {
      if (!mounted || !manager) return;
      setBrowserBattery({
        supported: true,
        levelPct: Math.round(manager.level * 100),
        charging: Boolean(manager.charging),
        chargingTime: Number.isFinite(manager.chargingTime) ? manager.chargingTime : null,
        dischargingTime: Number.isFinite(manager.dischargingTime) ? manager.dischargingTime : null,
      });
    };

    void nav
      .getBattery()
      .then((bat) => {
        if (!mounted) return;
        manager = bat;
        syncBattery();
        bat.addEventListener('levelchange', syncBattery);
        bat.addEventListener('chargingchange', syncBattery);
        bat.addEventListener('chargingtimechange', syncBattery);
        bat.addEventListener('dischargingtimechange', syncBattery);
      })
      .catch(() => {
        // Battery API unavailable or blocked by browser privacy sandbox
      });

    return () => {
      mounted = false;
      if (manager) {
        manager.removeEventListener('levelchange', syncBattery);
        manager.removeEventListener('chargingchange', syncBattery);
        manager.removeEventListener('chargingtimechange', syncBattery);
        manager.removeEventListener('dischargingtimechange', syncBattery);
      }
    };
  }, []);

  // Real Online / NetworkInformation API listener
  useEffect(() => {
    const refresh = () => setBrowserNet(readBrowserNetwork());
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);

    const nav = navigator as Navigator & {
      connection?: NetworkInformationLike;
      mozConnection?: NetworkInformationLike;
      webkitConnection?: NetworkInformationLike;
    };
    const conn = nav.connection || nav.mozConnection || nav.webkitConnection;
    conn?.addEventListener?.('change', refresh);

    return () => {
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
      conn?.removeEventListener?.('change', refresh);
    };
  }, []);

  // Lightweight live server latency / reachability probe (every 20s + on network change)
  useEffect(() => {
    let cancelled = false;
    const probeServer = async () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setServerReachable(false);
        setServerLatencyMs(null);
        return;
      }
      const started = performance.now();
      const ctrl = new AbortController();
      const t = window.setTimeout(() => ctrl.abort(), 5000);
      try {
        const res = await fetch('/api/health', { cache: 'no-store', signal: ctrl.signal });
        window.clearTimeout(t);
        if (cancelled) return;
        setServerReachable(res.ok);
        setServerLatencyMs(res.ok ? Math.max(1, Math.round(performance.now() - started)) : null);
      } catch {
        window.clearTimeout(t);
        if (cancelled) return;
        setServerReachable(false);
        setServerLatencyMs(null);
      }
    };

    void probeServer();
    healthTimerRef.current = window.setInterval(() => void probeServer(), 20000);
    return () => {
      cancelled = true;
      if (healthTimerRef.current !== null) window.clearInterval(healthTimerRef.current);
    };
  }, [browserNet.online]);

  return useMemo(() => {
    const host = bridgeStatus?.connected ? bridgeStatus.hostTelemetry : undefined;
    const usePcHost = deviceTarget === 'pc' && Boolean(bridgeStatus?.connected) && Boolean(host);

    const browserLifeLabel = browserBattery.supported
      ? browserBattery.charging
        ? browserBattery.levelPct === 100
          ? 'Fully charged'
          : formatDurationSeconds(browserBattery.chargingTime, 'to full') || 'Charging'
        : formatDurationSeconds(browserBattery.dischargingTime, 'left') || 'On battery'
      : 'Browser sandboxed';

    // Battery resolution: PC bridge host -> local browser hardware API -> profile value
    let batteryPct: number | null = settings.batteryPct;
    let batterySupported = false;
    let charging: boolean | null = null;
    let batteryLifeLabel = 'Profile baseline';
    let batterySource: SynchronizedDeviceTelemetry['batterySource'] = 'profile';

    if (usePcHost && host) {
      if (typeof host.batteryPct === 'number') {
        batteryPct = host.batteryPct;
        batterySupported = true;
        charging = typeof host.charging === 'boolean' ? host.charging : host.powerSource === 'AC';
        batterySource = 'pc-bridge';
        batteryLifeLabel = charging
          ? host.batteryPct === 100
            ? 'AC · Full'
            : 'Charging on AC'
          : formatMinutesRemaining(host.estimatedMinutes) || 'On battery';
      } else if (host.powerSource === 'AC') {
        batteryPct = 100;
        batterySupported = true;
        charging = true;
        batterySource = 'pc-bridge';
        batteryLifeLabel = 'AC Workstation Power';
      } else if (browserBattery.supported && browserBattery.levelPct !== null) {
        batteryPct = browserBattery.levelPct;
        batterySupported = true;
        charging = browserBattery.charging;
        batterySource = 'browser';
        batteryLifeLabel = browserLifeLabel;
      }
    } else if (browserBattery.supported && browserBattery.levelPct !== null) {
      batteryPct = browserBattery.levelPct;
      batterySupported = true;
      charging = browserBattery.charging;
      batterySource = 'browser';
      batteryLifeLabel = browserLifeLabel;
    }

    // Display brightness & Master volume resolution
    const brightnessPct =
      usePcHost && typeof host?.brightnessPct === 'number'
        ? Math.min(100, Math.max(15, Math.round(host.brightnessPct)))
        : settings.brightness;
    const brightnessSource: SynchronizedDeviceTelemetry['brightnessSource'] =
      usePcHost && typeof host?.brightnessPct === 'number' ? 'pc-bridge' : 'profile';

    const volumePct =
      usePcHost && typeof host?.volumePct === 'number'
        ? Math.min(100, Math.max(0, Math.round(host.volumePct)))
        : settings.volume;
    const volumeMuted =
      usePcHost && typeof host?.volumeMuted === 'boolean'
        ? host.volumeMuted || volumePct === 0
        : settings.voiceMuted || volumePct === 0;
    const volumeSource: SynchronizedDeviceTelemetry['volumeSource'] =
      usePcHost && typeof host?.volumePct === 'number' ? 'pc-bridge' : 'profile';

    // Connections resolution
    const wifiSsid =
      (usePcHost && host?.wifiSsid) ||
      (bridgeStatus?.connected && bridgeStatus.hostTelemetry?.wifiSsid) ||
      (browserNet.online && settings.wifi
        ? browserNet.type === 'cellular'
          ? 'Cellular Data'
          : 'Browser Wi-Fi / LAN'
        : 'Disconnected');

    const wifiSignalPct =
      usePcHost && typeof host?.wifiSignalPct === 'number'
        ? host.wifiSignalPct
        : bridgeStatus?.connected && typeof bridgeStatus.hostTelemetry?.wifiSignalPct === 'number'
        ? bridgeStatus.hostTelemetry.wifiSignalPct
        : null;

    const wifiConnected = usePcHost
      ? Boolean(host?.wifiConnected ?? settings.wifi)
      : browserNet.online && settings.wifi && browserNet.type !== 'cellular';

    const ethernetConnected = Boolean(
      (usePcHost ? host?.ethernetConnected : bridgeStatus?.hostTelemetry?.ethernetConnected) ||
        browserNet.type === 'ethernet'
    );

    const bluetoothEnabled =
      usePcHost && typeof host?.bluetoothEnabled === 'boolean'
        ? host.bluetoothEnabled
        : settings.bluetooth;

    const ipv4Summary =
      (host?.ipv4Addresses && host.ipv4Addresses.length > 0
        ? host.ipv4Addresses.map((ip) => `${ip.iface}: ${ip.address}`).slice(0, 2).join(' · ')
        : '') || (browserNet.online ? 'Local Web Session' : 'Offline');

    // Time resolution
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local';
    const utcOffsetLabel = formatUtcOffset(now);
    const timeString = now.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const shortTimeString = now.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
    const dateString = now.toLocaleDateString([], {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });

    let hostTimeDeltaLabel = 'Browser Local Clock';
    if (bridgeStatus?.connected && host?.hostTimeIso) {
      const hostMs = Date.parse(host.hostTimeIso);
      if (!Number.isNaN(hostMs)) {
        const diffSec = Math.round(Math.abs(now.getTime() - hostMs) / 1000);
        hostTimeDeltaLabel =
          diffSec <= 5
            ? `Synced with ${bridgeStatus.agentHostname || 'PC'} (±${diffSec}s)`
            : `${bridgeStatus.agentHostname || 'PC'} offset ${diffSec}s`;
      }
    }

    return {
      batteryPct,
      batterySupported,
      charging,
      batteryLifeLabel,
      batterySource,
      brightnessPct,
      brightnessSource,
      volumePct,
      volumeMuted,
      volumeSource,
      browserBatteryPct: browserBattery.levelPct,
      browserCharging: browserBattery.charging,
      browserBatterySupported: browserBattery.supported,
      browserBatteryLifeLabel: browserLifeLabel,
      online: browserNet.online,
      wifiEnabled: settings.wifi,
      wifiConnected,
      wifiSsid,
      wifiSignalPct,
      networkType: browserNet.type,
      effectiveType: browserNet.effectiveType,
      downlinkMbps: browserNet.downlinkMbps,
      rttMs: browserNet.rttMs,
      saveData: browserNet.saveData,
      ethernetConnected,
      bluetoothEnabled,
      bridgeConnected: Boolean(bridgeStatus?.connected),
      bridgeHost: bridgeStatus?.agentHostname || '',
      bridgePlatform: bridgeStatus?.agentPlatform || '',
      ipv4Summary,
      serverReachable,
      serverLatencyMs,
      timeString,
      shortTimeString,
      dateString,
      timezone,
      utcOffsetLabel,
      hostTimeDeltaLabel,
      timestampIso: now.toISOString(),
    };
  }, [
    bridgeStatus,
    browserBattery,
    browserNet,
    deviceTarget,
    now,
    serverLatencyMs,
    serverReachable,
    settings.batteryPct,
    settings.bluetooth,
    settings.brightness,
    settings.voiceMuted,
    settings.volume,
    settings.wifi,
  ]);
}
