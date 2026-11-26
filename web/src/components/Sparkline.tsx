interface Props {
  history: number[];
  threshold: number;
  color: string;
}

const W = 300;
const H = 72;

/** Motion-strength trace. The dashed line is the threshold; above it counts as moving. */
export function Sparkline({ history, threshold, color }: Props) {
  const top = Math.max(threshold * 3, ...history, 1e-6);
  const y = (v: number) => H - 4 - Math.min(v / top, 1) * (H - 8);
  const points = history
    .map((v, i) => `${(i / Math.max(history.length - 1, 1)) * W},${y(v)}`)
    .join(' ');
  const thresholdY = y(threshold);

  return (
    <svg className="ham-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img"
         aria-label="Motion strength over time">
      <line x1={0} y1={thresholdY} x2={W} y2={thresholdY}
            stroke="rgba(255,255,255,0.45)" strokeWidth={1} strokeDasharray="4 4" />
      {history.length > 1 && (
        <>
          <polyline points={`0,${H} ${points} ${W},${H}`} fill={color} opacity={0.12} stroke="none" />
          <polyline points={points} fill="none" stroke={color} strokeWidth={2}
                    strokeLinejoin="round" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}
