interface SparklineProps {
  values: number[];
  color: string;
  width?: number;
  height?: number;
}

export default function Sparkline({ values, color, width = 160, height = 40 }: SparklineProps) {
  if (values.length === 0) {
    return (
      <svg width={width} height={height} className="sparkline" aria-hidden="true">
        <line x1="0" y1={height - 1} x2={width} y2={height - 1} stroke={color} strokeOpacity="0.18" />
      </svg>
    );
  }

  const series = values.length === 1 ? [values[0], values[0]] : values;
  const max = Math.max(...series, 1);
  const pad = 4;
  const innerWidth = width - pad * 2;
  const innerHeight = height - pad;
  const stepX = innerWidth / Math.max(series.length - 1, 1);

  const points = series.map((value, index) => {
    const x = pad + index * stepX;
    const y = innerHeight - (value / max) * (innerHeight - 4);
    return [x, y] as const;
  });

  const line = points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = `${line} L${width - pad},${height} L${pad},${height} Z`;
  const gradientId = `spark-${color.replace(/[^a-z0-9]/gi, "")}`;

  return (
    <svg width={width} height={height} className="sparkline" aria-hidden="true">
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.35" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gradientId})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={points[points.length - 1][0]} cy={points[points.length - 1][1]} r="2.6" fill={color} />
    </svg>
  );
}
