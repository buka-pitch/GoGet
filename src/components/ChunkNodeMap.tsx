import { memo } from "react";
import { formatBytes, formatPercent } from "../lib/format";
import type { DownloadRecord } from "../types";

const MAX_NODES = 48;

export type NodeState =
  | "done"
  | "active"
  | "waiting"
  | "paused"
  | "retrying"
  | "failed";

export interface ChunkNode {
  key: string;
  start: number;
  end: number;
  ratio: number;
  state: NodeState;
  chunks: number;
}

const STATE_LABEL: Record<NodeState, string> = {
  done: "complete",
  active: "downloading",
  waiting: "waiting",
  paused: "paused",
  retrying: "retrying",
  failed: "failed",
};

function stateFor(recordStatus: DownloadRecord["status"], done: boolean): NodeState {
  if (done || recordStatus === "completed") return "done";
  if (recordStatus === "failed") return "failed";
  if (recordStatus === "paused") return "paused";
  if (recordStatus === "retrying") return "retrying";
  if (recordStatus === "downloading") return "active";
  return "waiting";
}

/** Build a bounded list of per-chunk byte-space nodes (never more than maxNodes). */
export function buildChunkNodes(
  record: DownloadRecord,
  maxNodes: number = MAX_NODES,
): ChunkNode[] {
  if (record.chunks.length === 0) return [];

  // Work-stealing appends split chunks to the end of the array; sort by byte
  // offset first so node numbering always follows the file's byte-space.
  const chunks = [...record.chunks].sort(
    (a, b) => a.start - b.start || a.id - b.id || a.end - b.end,
  );

  if (chunks.length <= maxNodes) {
    return chunks.map((chunk) => {
      const span = chunk.end - chunk.start;
      const done = record.status === "completed" || chunk.current >= chunk.end;
      const ratio = done ? 1 : span > 0 ? Math.min(1, Math.max(0, (chunk.current - chunk.start) / span)) : 0;
      return {
        key: `chunk-${chunk.id}`,
        start: chunk.start,
        end: chunk.end,
        ratio,
        state: stateFor(record.status, done),
        chunks: 1,
      };
    });
  }

  const nodeCount = Math.min(maxNodes, chunks.length);
  const base = Math.floor(chunks.length / nodeCount);
  const extra = chunks.length % nodeCount;
  const nodes: ChunkNode[] = [];
  let index = 0;
  for (let nodeIndex = 0; nodeIndex < nodeCount; nodeIndex += 1) {
    const size = base + (nodeIndex < extra ? 1 : 0);
    const group = chunks.slice(index, index + size);
    index += size;
    const start = Math.min(...group.map((chunk) => chunk.start));
    const end = Math.max(...group.map((chunk) => chunk.end));
    const span = group.reduce((sum, chunk) => sum + Math.max(0, chunk.end - chunk.start), 0);
    const doneBytes = group.reduce(
      (sum, chunk) => sum + Math.min(Math.max(0, chunk.current - chunk.start), Math.max(0, chunk.end - chunk.start)),
      0,
    );
    const ratio = span > 0 ? doneBytes / span : 0;
    const allDone = record.status === "completed" || group.every((chunk) => chunk.current >= chunk.end);
    nodes.push({
      key: `chunks-${group[0].id}-${group[group.length - 1].id}`,
      start,
      end,
      ratio: allDone ? 1 : ratio,
      state: stateFor(record.status, allDone),
      chunks: group.length,
    });
  }
  return nodes;
}

interface ChunkNodeMapProps {
  nodes: ChunkNode[];
}

function ChunkNodeMap({ nodes }: ChunkNodeMapProps) {
  const active = nodes.filter((node) => node.state === "active" || node.state === "retrying").length;

  return (
    <section className="detail-section node-section" aria-label="Downloading nodes">
      <div className="detail-section-head">
        <span className="detail-label">Downloading nodes</span>
        <span className="detail-count tnum">
          {nodes.length} {nodes.length === 1 ? "node" : "nodes"}
          {active > 0 ? ` · ${active} active` : ""}
        </span>
      </div>
      {nodes.length > 0 ? (
        <div className="node-map" role="list" aria-label={`${nodes.length} download nodes`}>
          {nodes.map((node, index) => {
            const percent = formatPercent(node.ratio * 100);
            const stateLabel = STATE_LABEL[node.state];
            return (
              <span
                key={node.key}
                className="node-chip"
                role="listitem"
                data-node-state={node.state}
                aria-label={`Node ${index + 1}: ${percent} ${stateLabel}`}
                title={`Node ${index + 1}${node.chunks > 1 ? ` (${node.chunks} chunks)` : ""} · ${formatBytes(node.start)} – ${formatBytes(node.end)} · ${percent} · ${stateLabel}`}
              >
                <span className="node-id tnum">{index + 1}</span>
                <span className="node-track" aria-hidden="true">
                  <span className="node-fill" style={{ transform: `scaleX(${node.ratio})` }} />
                </span>
              </span>
            );
          })}
        </div>
      ) : (
        <p className="node-empty">No active nodes.</p>
      )}
    </section>
  );
}

export default memo(ChunkNodeMap);
