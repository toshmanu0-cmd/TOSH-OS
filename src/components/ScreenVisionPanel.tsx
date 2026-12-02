import { useEffect, useRef, useState } from 'react';
import { Camera, Monitor, MonitorStop, ScanEye, Video } from 'lucide-react';
import { ScreenSnapshot } from '../types/tosh';

interface ScreenVisionPanelProps {
  snapshots: ScreenSnapshot[];
  onAnalyzeFrame: (dataUrl: string, prompt: string, source: ScreenSnapshot['source']) => Promise<void>;
  onCaptureViewport: () => string | null;
  isProcessing: boolean;
}

export function ScreenVisionPanel({
  snapshots,
  onAnalyzeFrame,
  onCaptureViewport,
  isProcessing,
}: ScreenVisionPanelProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [streamMode, setStreamMode] = useState<'none' | 'screen' | 'camera'>('none');
  const [streamError, setStreamError] = useState<string | null>(null);
  const [visionPrompt, setVisionPrompt] = useState(
    'Inspect what is currently visible on screen and tell me if anything needs attention.'
  );
  const [autoWatch, setAutoWatch] = useState(false);

  const stopStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setStreamMode('none');
    setAutoWatch(false);
  };

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const startScreenShare = async () => {
    setStreamError(null);
    stopStream();
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 10, max: 15 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setStreamMode('screen');
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        stopStream();
      });
    } catch (err) {
      setStreamError(
        err instanceof Error
          ? `Screen share unavailable: ${err.message}`
          : 'Screen share was cancelled or blocked by the browser.'
      );
    }
  };

  const startCameraFeed = async () => {
    setStreamError(null);
    stopStream();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setStreamMode('camera');
    } catch (err) {
      setStreamError(
        err instanceof Error
          ? `Camera feed unavailable: ${err.message}`
          : 'Camera permission was denied.'
      );
    }
  };

  const captureVideoFrame = (): string | null => {
    const video = videoRef.current;
    if (!video || video.readyState < 2) return null;
    const canvas = document.createElement('canvas');
    const maxW = 1024;
    const scale = Math.min(1, maxW / (video.videoWidth || 1024));
    canvas.width = Math.round((video.videoWidth || 1024) * scale);
    canvas.height = Math.round((video.videoHeight || 576) * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.8);
  };

  const handleAnalyzeLive = async () => {
    const frame = captureVideoFrame();
    if (frame) {
      await onAnalyzeFrame(
        frame,
        visionPrompt,
        streamMode === 'camera' ? 'camera' : 'screen'
      );
      return;
    }
    const fallback = onCaptureViewport();
    if (fallback) {
      await onAnalyzeFrame(fallback, visionPrompt, 'viewport');
    } else {
      setStreamError('Start a screen share, camera feed, or switch to the Device Command Center first.');
    }
  };

  useEffect(() => {
    if (!autoWatch || streamMode === 'none') return;
    const interval = setInterval(() => {
      if (!isProcessing) {
        const frame = captureVideoFrame();
        if (frame) {
          void onAnalyzeFrame(
            frame,
            visionPrompt,
            streamMode === 'camera' ? 'camera' : 'screen'
          );
        }
      }
    }, 15000);
    return () => clearInterval(interval);
  }, [autoWatch, streamMode, isProcessing, visionPrompt, onAnalyzeFrame]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-[#F3F5F8]">
            Real-Time Screen Vision
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Share your screen or camera so TOSH can see your active context and execute tasks visually.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={startScreenShare}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-amber-700 dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400 cursor-pointer whitespace-nowrap"
          >
            <Monitor className="h-3.5 w-3.5" />
            <span>Share Screen</span>
          </button>

          <button
            type="button"
            onClick={startCameraFeed}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:bg-[#12151C] dark:text-slate-200 dark:hover:bg-white/[0.05] cursor-pointer whitespace-nowrap"
          >
            <Video className="h-3.5 w-3.5" />
            <span>Use Camera</span>
          </button>

          {streamMode !== 'none' && (
            <button
              type="button"
              onClick={stopStream}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2 text-xs font-medium text-red-600 hover:bg-red-500/20 dark:text-red-400 cursor-pointer whitespace-nowrap"
            >
              <MonitorStop className="h-3.5 w-3.5" />
              <span>Stop Feed</span>
            </button>
          )}
        </div>
      </div>

      {streamError && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-300">
          {streamError}
        </div>
      )}

      {/* Live Video Surface */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-950 dark:border-white/10">
        <div className="relative aspect-video w-full bg-slate-950 flex items-center justify-center">
          <video
            ref={videoRef}
            muted
            playsInline
            className={`h-full w-full object-contain ${streamMode === 'none' ? 'hidden' : 'block'}`}
          />
          {streamMode === 'none' && (
            <div className="px-6 text-center space-y-2.5 max-w-md">
              <ScanEye className="mx-auto h-9 w-9 text-slate-500" />
              <p className="text-sm font-medium text-slate-200">No live video stream active</p>
              <p className="text-xs text-slate-400 leading-relaxed">
                Click Share Screen to stream a desktop window or tab to TOSH, or analyze the built-in Device Viewport directly below.
              </p>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 border-t border-white/10 bg-[#12151C] p-3">
          <input
            type="text"
            value={visionPrompt}
            onChange={(e) => setVisionPrompt(e.target.value)}
            placeholder="Ask TOSH about what is on your screen..."
            className="h-9 flex-1 min-w-[220px] rounded-lg border border-white/10 bg-[#0B0D11] px-3 text-xs text-white placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
          />

          {streamMode !== 'none' && (
            <button
              type="button"
              onClick={() => setAutoWatch((v) => !v)}
              className={`h-9 rounded-lg border px-3 text-xs font-medium cursor-pointer whitespace-nowrap ${
                autoWatch
                  ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                  : 'border-white/10 text-slate-300 hover:bg-white/5'
              }`}
            >
              {autoWatch ? 'Auto-Watch: On (15s)' : 'Auto-Watch: Off'}
            </button>
          )}

          <button
            type="button"
            onClick={handleAnalyzeLive}
            disabled={isProcessing}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-500 px-4 text-xs font-medium text-slate-950 hover:bg-amber-400 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <Camera className="h-3.5 w-3.5" />
            <span>{isProcessing ? 'Analyzing...' : 'Analyze Frame'}</span>
          </button>
        </div>
      </div>

      {/* Snapshot History */}
      <div className="space-y-3">
        <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
          Inspected Frames
        </h2>

        {snapshots.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-8 text-center text-xs text-slate-500 dark:border-white/10 dark:bg-[#12151C] dark:text-slate-400">
            Captured screen analyses will appear here with TOSH&apos;s visual summary.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {snapshots.map((snap) => (
              <div
                key={snap.id}
                className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-[#12151C]"
              >
                <img
                  src={snap.imageDataUrl}
                  alt={`Captured ${snap.source} frame`}
                  referrerPolicy="no-referrer"
                  className="h-40 w-full object-cover border-b border-slate-200 dark:border-white/10"
                />
                <div className="p-3.5 space-y-1.5">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    {snap.source.toUpperCase()} · {snap.timestamp}
                  </p>
                  <p className="text-xs leading-relaxed text-slate-800 dark:text-slate-200">
                    {snap.analysis}
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
