interface SparklineProps {
  values: number[];
  color: string;
  width?: number;
  height?: number;
  strokeWidth?: number;
  fillOpacity?: number;
  showDot?: boolean;
}

export default function Sparkline({
  values,
  color,
  width = 160,
  height = 40,
  strokeWidth = 1.6,
  fillOpacity = 0.35,
  showDot = true,
}: SparklineProps) {
  if (values.length === 0) {
    return (
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="sparkline"
        aria-hidden="true"
      >
        <line x1="0" y1={height - 1} x2={width} y2={height - 1} stroke={color} strokeOpacity="0.18" />
      </svg>
    );
  }

  const series = values.length === 1 ? [values[0], values[0]] : values;
  const max = Math.max(...series, 1);
  const pad = 2;
  const innerWidth = width - pad * 2;
  const innerHeight = height - pad * 2;
  const stepX = innerWidth / Math.max(series.length - 1, 1);

  const points = series.map((value, index) => {
    const x = pad + index * stepX;
    const y = pad + innerHeight - (value / max) * (innerHeight - 2);
    return [x, y] as const;
  });

  const line = points
    .map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`)
    .join(" ");
  const area = `${line} L${width - pad},${height} L${pad},${height} Z`;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="sparkline"
      aria-hidden="true"
    >
      <path d={area} fill={color} fillOpacity={fillOpacity} />
      <path
        d={line}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      {showDot && (
        <circle
          cx={points[points.length - 1][0]}
          cy={points[points.length - 1][1]}
          r="2.2"
          fill={color}
        />
      )}
    </svg>
  );
}
