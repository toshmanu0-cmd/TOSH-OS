import { useEffect, useRef } from 'react';

export type CoreState = 'standby' | 'listening' | 'processing' | 'speaking';

interface AcousticCoreProps {
  state: CoreState;
  amplitude: number; // 0 - 1
}

export function ProteusEmblem({
  spinning,
  speed = 1,
  size = 44,
  activeColor = '#38BDF8',
  coreColor = '#F59E0B',
  className = '',
}: {
  spinning: boolean;
  speed?: number;
  size?: number;
  activeColor?: string;
  coreColor?: string;
  className?: string;
}) {
  const groupRef = useRef<SVGGElement | null>(null);
  const angleRef = useRef(0);
  const spinningRef = useRef(spinning);
  const speedRef = useRef(speed);

  useEffect(() => {
    spinningRef.current = spinning;
  }, [spinning]);

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) return;

    let rafId = 0;
    let last = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(50, now - last);
      last = now;
      const degPerMs = spinningRef.current ? 0.16 * speedRef.current : 0.018;
      angleRef.current = (angleRef.current + dt * degPerMs) % 360;
      if (groupRef.current) {
        groupRef.current.style.transform = `rotate(${angleRef.current.toFixed(2)}deg)`;
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []);

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`.trim()}
    >
      {/* Outer calibrated bezel */}
      <circle
        cx="32"
        cy="32"
        r="29"
        stroke="currentColor"
        strokeOpacity="0.2"
        strokeWidth="1.25"
      />
      {/* Static cardinal alignment ticks */}
      <path
        d="M32 3V7M32 57V61M3 32H7M57 32H61"
        stroke="currentColor"
        strokeOpacity="0.35"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      {/* Rotating gyroscopic orbital rings & aperture */}
      <g ref={groupRef} style={{ transformOrigin: '32px 32px' }}>
        <ellipse
          cx="32"
          cy="32"
          rx="23"
          ry="11"
          transform="rotate(-30 32 32)"
          stroke={activeColor}
          strokeOpacity="0.85"
          strokeWidth="1.75"
        />
        <ellipse
          cx="32"
          cy="32"
          rx="23"
          ry="11"
          transform="rotate(30 32 32)"
          stroke={activeColor}
          strokeOpacity="0.55"
          strokeWidth="1.5"
        />
        <circle
          cx="32"
          cy="32"
          r="15"
          stroke={coreColor}
          strokeOpacity="0.7"
          strokeWidth="1.4"
          strokeDasharray="14 8"
          strokeLinecap="round"
        />
        {/* Orbital telemetry nodes */}
        <circle cx="32" cy="9" r="2.4" fill={activeColor} />
        <circle cx="52" cy="43.5" r="2.2" fill={coreColor} />
        <circle cx="12" cy="43.5" r="2.2" fill={activeColor} fillOpacity="0.75" />
      </g>
      {/* Central precision optical aperture */}
      <circle cx="32" cy="32" r="6.5" fill={coreColor} fillOpacity="0.2" stroke={coreColor} strokeWidth="1.5" />
      <circle cx="32" cy="32" r="3" fill={coreColor} />
    </svg>
  );
}

export function AcousticCore({ state, amplitude }: AcousticCoreProps) {
  const isSpeaking = state === 'speaking';
  const isListening = state === 'listening';
  const isProcessing = state === 'processing';

  const activeColor = isSpeaking
    ? '#38BDF8'
    : isListening
    ? '#60A5FA'
    : isProcessing
    ? '#E59A3C'
    : '#64748B';

  const coreColor = isSpeaking || isListening || isProcessing ? '#F59E0B' : '#94A3B8';
  const speed = isSpeaking ? 1.8 + amplitude * 2.2 : isProcessing ? 2.4 : isListening ? 1.15 + amplitude : 0.6;
  const scale = isSpeaking || isListening ? 1 + amplitude * 0.08 : 1;

  return (
    <div
      className="relative flex h-16 w-16 items-center justify-center shrink-0 text-slate-700 dark:text-slate-200 transition-transform duration-150"
      style={{ transform: `scale(${scale.toFixed(3)})` }}
    >
      <ProteusEmblem
        spinning={state !== 'standby'}
        speed={speed}
        size={58}
        activeColor={activeColor}
        coreColor={coreColor}
      />
    </div>
  );
}
