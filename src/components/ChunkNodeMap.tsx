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
}

const STATE_LABEL: Record<NodeState, string> = {
  done: "complete",
  active: "downloading",
  waiting: "waiting",
  paused: "paused",
  retrying: "retrying",
  failed: "failed",
};

function stateFor(recordStatus: DownloadRecord["status"], done: boolean, progress: number): NodeState {
  if (done || recordStatus === "completed") return "done";
  if (recordStatus === "failed") return "failed";
  if (recordStatus === "paused") return progress > 0 ? "paused" : "waiting";
  if (recordStatus === "retrying") return "retrying";
  if (recordStatus === "downloading") return "active";
  return "waiting";
}

/** Build a bounded list of per-chunk byte-space nodes (never more than 48). */
export function buildChunkNodes(record: DownloadRecord): ChunkNode[] {
  const chunks = record.chunks;
  if (chunks.length === 0) return [];

  if (chunks.length <= MAX_NODES) {
    return chunks.map((chunk, index) => {
      const span = chunk.end - chunk.start;
      const done = chunk.current >= chunk.end;
      const ratio = done ? 1 : span > 0 ? Math.min(1, Math.max(0, (chunk.current - chunk.start) / span)) : 0;
      return {
        key: `${chunk.id}-${index}`,
        start: chunk.start,
        end: chunk.end,
        ratio,
        state: stateFor(record.status, done, ratio),
      };
    });
  }

  const groupSize = Math.ceil(chunks.length / MAX_NODES);
  const nodes: ChunkNode[] = [];
  for (let index = 0; index < chunks.length; index += groupSize) {
    const group = chunks.slice(index, index + groupSize);
    const start = Math.min(...group.map((chunk) => chunk.start));
    const end = Math.max(...group.map((chunk) => chunk.end));
    const span = group.reduce((sum, chunk) => sum + Math.max(0, chunk.end - chunk.start), 0);
    const doneBytes = group.reduce(
      (sum, chunk) => sum + Math.min(Math.max(0, chunk.current - chunk.start), Math.max(0, chunk.end - chunk.start)),
      0,
    );
    const ratio = span > 0 ? doneBytes / span : 0;
    const allDone = group.every((chunk) => chunk.current >= chunk.end);
    nodes.push({
      key: `${index}-${group[0].id}`,
      start,
      end,
      ratio: allDone ? 1 : ratio,
      state: stateFor(record.status, allDone, ratio),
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
                title={`Node ${index + 1} · ${formatBytes(node.start)} – ${formatBytes(node.end)} · ${percent} · ${stateLabel}`}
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
