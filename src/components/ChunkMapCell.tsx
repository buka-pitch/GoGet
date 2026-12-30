import { memo, useMemo, type CSSProperties } from "react";
import { buildChunkNodes, type ChunkNode } from "./ChunkNodeMap";
import type { DownloadRecord } from "../types";

/** Row-context cap: the inspector shows up to 48 nodes, a row stays compact. */
const ROW_MAX_NODES = 16;

/**
 * Stable per-chunk hue (golden-angle spread) so a chunk keeps its colour
 * across updates and can be tracked individually inside the strip.
 */
function hueOf(key: string): number {
  const id = Number(key.match(/\d+/)?.[0] ?? 0);
  return Math.round((id * 137.508) % 360);
}

interface ChunkMapCellProps {
  record: DownloadRecord;
}

function summarize(nodes: ChunkNode[]): string {
  let done = 0;
  let retrying = 0;
  let failed = 0;
  for (const node of nodes) {
    if (node.state === "done") done += 1;
    else if (node.state === "retrying") retrying += 1;
    else if (node.state === "failed") failed += 1;
  }
  const parts = [`${done} of ${nodes.length} chunks complete`];
  if (retrying > 0) parts.push(`${retrying} retrying`);
  if (failed > 0) parts.push(`${failed} failed`);
  return parts.join(", ");
}

/**
 * Compact per-download chunk map for the table row. Memoized on `record`:
 * the engine clones only the record a progress event touched, so a row's
 * nodes are re-derived only when its own chunk state changes.
 */
function ChunkMapCell({ record }: ChunkMapCellProps) {
  const nodes = useMemo(() => buildChunkNodes(record, ROW_MAX_NODES), [record]);

  if (nodes.length === 0) {
    return <td className="cell cell-chunks" />;
  }

  return (
    <td className="cell cell-chunks">
      <div className="chunk-ticks" role="img" aria-label={summarize(nodes)}>
        {nodes.map((node) => (
          <span
            key={node.key}
            className="chunk-tick"
            data-node-state={node.state}
            style={{ "--chunk-hue": hueOf(node.key) } as CSSProperties}
            aria-hidden="true"
          >
            <span
              className="chunk-tick-fill"
              style={{ transform: `scaleY(${node.ratio})` }}
            />
          </span>
        ))}
      </div>
    </td>
  );
}

export default memo(ChunkMapCell);
