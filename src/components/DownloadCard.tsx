import type { DownloadRecord } from "../types";
import {
  formatBytes,
  formatDuration,
  formatPercent,
  formatSpeed,
  shortPath,
} from "../lib/format";
import StatusPill from "./StatusPill";
import ChunkMap from "./ChunkMap";
import Sparkline from "./Sparkline";

interface DownloadCardProps {
  record: DownloadRecord;
  history: number[];
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  onRemove: (id: string) => void;
  onOpenFolder: (id: string) => void;
}

const ACTIVE = new Set(["queued", "probing", "downloading", "retrying"]);

export default function DownloadCard({
  record,
  history,
  onPause,
  onResume,
  onCancel,
  onRemove,
  onOpenFolder,
}: DownloadCardProps) {
  const total = record.totalBytes || 1;
  const percent = Math.min(100, (record.downloadedBytes / total) * 100);
  const isActive = ACTIVE.has(record.status);
  const isDone = record.status === "completed";
  const activeChunks = isActive
    ? record.chunks.filter((c) => c.current < c.end).length
    : 0;

  return (
    <article className={`card card-${record.status}`}>
      <div className="card-top">
        <div className="card-id">
          <div className="file-badge" data-ext={extensionOf(record.fileName)}>
            {extensionOf(record.fileName).toUpperCase().slice(0, 4) || "FILE"}
          </div>
          <div className="card-titles">
            <h3 title={record.fileName}>{record.fileName}</h3>
            <p className="card-meta">
              <span className="meta-host">{record.host}</span>
              <span className="meta-dot" />
              <span className="meta-path" title={record.savePath}>
                {shortPath(record.savePath, 46)}
              </span>
            </p>
          </div>
        </div>
        <StatusPill status={record.status} />
      </div>
      <div className="card-progress">
        <div className="bar-track">
          <div
            className="bar-fill"
            style={{ width: `${percent}%` }}
            data-done={isDone}
          />
        </div>
        <div className="bar-labels">
          <span className="bar-percent">{formatPercent(percent)}</span>
          <span className="bar-bytes">
            {formatBytes(record.downloadedBytes)} <em>of</em> {formatBytes(record.totalBytes)}
          </span>
        </div>
      </div>

      <ChunkMap chunks={record.chunks} totalBytes={record.totalBytes} />

      <div className="card-stats">
        <div className="stat">
          <span className="stat-label">Speed</span>
          <span className={`stat-value ${isActive ? "is-live" : ""}`}>
            {formatSpeed(record.speedBytesPerSec)}
          </span>
        </div>
        <div className="stat">
          <span className="stat-label">ETA</span>
          <span className="stat-value">
            {isDone ? "Done" : isActive ? formatDuration(record.etaSeconds) : "--"}
          </span>
        </div>
        <div className="stat">
          <span className="stat-label">Connections</span>
          <span className="stat-value">
            {activeChunks}
            <span className="stat-sub"> / {record.chunks.length || record.threads} active</span>
          </span>
        </div>
        <div className="stat stat-spark">
          <span className="stat-label">Throughput</span>
          <Sparkline values={history} color={isDone ? "#4fd1a5" : "#5fe2ff"} width={132} height={34} />
        </div>
      </div>

      <div className="card-actions">
        <div className="actions-left">
          <span className="tag">
            {record.supportsRanges ? `${record.threads}x ranges` : "single stream"}
          </span>
          {record.elapsedSeconds > 0 && (
            <span className="tag subtle">{formatDuration(record.elapsedSeconds)} elapsed</span>
          )}
          {record.error && (
            <span className="tag error" title={record.error}>
              {record.error.slice(0, 42)}
              {record.error.length > 42 ? "..." : ""}
            </span>
          )}
        </div>
        <div className="actions-right">
          {isActive && (
            <button className="btn btn-ghost" onClick={() => onPause(record.id)}>
              Pause
            </button>
          )}
          {(record.status === "paused" || record.status === "failed") && (
            <button className="btn btn-primary" onClick={() => onResume(record.id)}>
              Resume
            </button>
          )}
          {isActive && (
            <button className="btn btn-quiet" onClick={() => onCancel(record.id)}>
              Stop
            </button>
          )}
          {(isDone || record.status === "paused" || record.status === "failed") && (
            <button className="btn btn-quiet" onClick={() => onOpenFolder(record.id)}>
              Folder
            </button>
          )}
          <button
            className="btn btn-icon"
            title="Remove from library"
            aria-label="Remove from library"
            onClick={() => onRemove(record.id)}
          >
            ×
          </button>
        </div>
      </div>
    </article>
  );
}

function extensionOf(name: string): string {
  const idx = name.lastIndexOf(".");
  if (idx < 0 || idx === name.length - 1) return "";
  return name.slice(idx + 1);
}
