interface ThroughputGraphProps {
  values: number[];
  width?: number;
  height?: number;
}

const GRID_FRACTIONS = [1 / 3, 2 / 3];

/**
 * The header's aggregate throughput chart: a real area chart with a baseline,
 * hairline scale and a last-sample dot. Fixed pixel size so 1 Hz redraws can
 * never shift layout. Decorative - the stat strip carries the accessible values.
 */
export default function ThroughputGraph({
  values,
  width = 260,
  height = 44,
}: ThroughputGraphProps) {
  const top = 4;
  const baselineY = height - 1;
  const plotBottom = height - 4;
  const plotHeight = plotBottom - top;
  const max = Math.max(...values, 1);

  const series = values.length === 1 ? [values[0], values[0]] : values;
  const count = Math.max(series.length, 2);
  const stepX = (width - 4) / (count - 1);
  const points = series.map((value, index) => ({
    x: 2 + index * stepX,
    y: top + (1 - Math.max(0, value) / max) * plotHeight,
  }));

  // Quadratic curves through segment midpoints: smooth without overshoot.
  let line = "";
  if (series.length >= 2) {
    line = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
    for (let i = 1; i < points.length - 1; i += 1) {
      const midX = ((points[i].x + points[i + 1].x) / 2).toFixed(1);
      const midY = ((points[i].y + points[i + 1].y) / 2).toFixed(1);
      line += ` Q ${points[i].x.toFixed(1)} ${points[i].y.toFixed(1)} ${midX} ${midY}`;
    }
    const last = points[points.length - 1];
    line += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  }
  const area =
    line.length > 0
      ? `${line} L ${points[points.length - 1].x.toFixed(1)} ${baselineY} L ${points[0].x.toFixed(1)} ${baselineY} Z`
      : "";

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="net-graph-svg"
      aria-hidden="true"
    >
      {GRID_FRACTIONS.map((fraction) => {
        const y = (top + plotHeight * fraction).toFixed(1);
        return (
          <line
            key={fraction}
            className="net-graph-grid"
            x1="0"
            y1={y}
            x2={width}
            y2={y}
          />
        );
      })}
      {area && <path className="net-graph-area" d={area} />}
      {line && <path className="net-graph-line" d={line} />}
      <line
        className="net-graph-baseline"
        x1="0"
        y1={baselineY}
        x2={width}
        y2={baselineY}
      />
      {line && (
        <circle
          className="net-graph-dot"
          cx={points[points.length - 1].x}
          cy={points[points.length - 1].y}
          r="2.5"
        />
      )}
    </svg>
  );
}
