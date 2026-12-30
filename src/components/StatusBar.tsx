import { formatBytes, formatSpeedOrDash, plural } from "../lib/format";
import type { DownloadRecord } from "../types";

interface StatusBarProps {
  records: DownloadRecord[];
  selected: DownloadRecord[];
  mode: "tauri" | "preview" | null;
}

const RUNNING = new Set(["downloading", "retrying"]);

export default function StatusBar({ records, selected, mode }: StatusBarProps) {
  const running = records.filter((record) => RUNNING.has(record.status));
  const selectedRunning = selected.filter((record) => RUNNING.has(record.status));

  const activeSpeed = running.reduce(
    (sum, record) => sum + record.speedBytesPerSec,
    0,
  );
  const selectedSpeed = selectedRunning.reduce(
    (sum, record) => sum + record.speedBytesPerSec,
    0,
  );

  const unfinished = records.filter((record) => record.status !== "completed");
  const unfinishedRemaining = unfinished.reduce(
    (sum, record) => sum + Math.max(0, record.totalBytes - record.downloadedBytes),
    0,
  );
  const selectedRemaining = selected.reduce(
    (sum, record) =>
      sum + Math.max(0, record.totalBytes - record.downloadedBytes),
    0,
  );

  const connections = running.reduce((sum, record) => {
    const activeChunks = record.chunks.filter(
      (chunk) => chunk.current < chunk.end,
    ).length;
    return sum + (record.chunks.length ? activeChunks : record.threads);
  }, 0);

  return (
    <footer className="statusbar" aria-label="Status">
      <div className="status-left">
        {mode === "preview" && <span className="demo-chip">Demo data</span>}
        {activeSpeed > 0 ? (
          <span className="status-speed tnum">
            ↓ {formatSpeedOrDash(activeSpeed)}
          </span>
        ) : (
          <span className="status-idle">Idle</span>
        )}
      </div>

      <div className="status-centre tnum" aria-live="off">
        {selected.length > 0 ? (
          <span>
            {selected.length} selected · {formatSpeedOrDash(selectedSpeed)} ·{" "}
            {formatBytes(selectedRemaining)} remaining
          </span>
        ) : (
          <span>
            Unfinished · {plural(unfinished.length, "download")} ·{" "}
            {formatBytes(unfinishedRemaining)} left
          </span>
        )}
      </div>

      <div className="status-right tnum">
        <span>{plural(connections, "connection")}</span>
        <span aria-hidden="true">·</span>
        <span>{plural(records.length, "download")}</span>
      </div>
    </footer>
  );
}
