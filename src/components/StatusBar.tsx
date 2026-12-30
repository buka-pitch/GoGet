import { formatBytes, formatSpeedOrDash, plural } from "../lib/format";
import type { DownloadRecord } from "../types";
import { ChevronLeftIcon, ChevronRightIcon } from "./icons";

interface StatusBarProps {
  records: DownloadRecord[];
  selected: DownloadRecord[];
  mode: "tauri" | "preview" | null;
  page: number;
  pageCount: number;
  pageSize: number;
  pageTotal: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}

const RUNNING = new Set(["downloading", "retrying"]);
const PAGE_SIZES = [25, 50, 100];

function Pager({
  page,
  pageCount,
  pageSize,
  pageTotal,
  onPage,
  onPageSize,
}: {
  page: number;
  pageCount: number;
  pageSize: number;
  pageTotal: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}) {
  if (pageTotal === 0) return null;
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, pageTotal);

  return (
    <nav className="status-pager" aria-label="Download pages">
      <button
        type="button"
        className="pager-btn"
        aria-label="Previous page"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
      >
        <ChevronLeftIcon size={12} />
      </button>
      <span className="pager-label tnum">
        Page {page} of {pageCount}
      </span>
      <button
        type="button"
        className="pager-btn"
        aria-label="Next page"
        disabled={page >= pageCount}
        onClick={() => onPage(page + 1)}
      >
        <ChevronRightIcon size={12} />
      </button>
      <span className="pager-range tnum" aria-hidden="true">
        {first}–{last} of {pageTotal}
      </span>
      <select
        className="pager-size"
        aria-label="Rows per page"
        value={pageSize}
        onChange={(event) => onPageSize(Number(event.target.value))}
      >
        {PAGE_SIZES.map((size) => (
          <option key={size} value={size}>
            {size}
          </option>
        ))}
      </select>
    </nav>
  );
}

export default function StatusBar({
  records,
  selected,
  mode,
  page,
  pageCount,
  pageSize,
  pageTotal,
  onPage,
  onPageSize,
}: StatusBarProps) {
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

      <Pager
        page={page}
        pageCount={pageCount}
        pageSize={pageSize}
        pageTotal={pageTotal}
        onPage={onPage}
        onPageSize={onPageSize}
      />

      <div className="status-right tnum">
        <span>{plural(connections, "connection")}</span>
        <span aria-hidden="true">·</span>
        <span>{plural(records.length, "download")}</span>
      </div>
    </footer>
  );
}
