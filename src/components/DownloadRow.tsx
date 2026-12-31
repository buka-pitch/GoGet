import { useRef, type MouseEvent as ReactMouseEvent } from "react";
import type { ColumnDef } from "../lib/columns";
import {
  formatBytesOrDash,
  formatClock,
  formatEta,
  formatPercent,
  formatSpeed,
  formatSpeedOrDash,
  splitFileName,
} from "../lib/format";
import type { DownloadRecord } from "../types";
import ChunkMapCell from "./ChunkMapCell";
import { DotsIcon, FileIcon, PauseIcon, PlayIcon, RetryIcon } from "./icons";

interface DownloadRowProps {
  record: DownloadRecord;
  columns: ColumnDef[];
  selected: boolean;
  focused: boolean;
  flash: boolean;
  tick: number;
  rowIndex: number;
  onClick: (event: ReactMouseEvent, id: string) => void;
  onDoubleClick: (event: ReactMouseEvent, id: string) => void;
  onContextMenu: (event: ReactMouseEvent, id: string) => void;
  onMenuButton: (event: ReactMouseEvent, id: string) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRetry: (id: string) => void;
}

const RUNNING = new Set(["downloading", "retrying"]);
const ACTIVE = new Set(["queued", "probing", "downloading", "retrying"]);

const STATUS_LABEL: Record<DownloadRecord["status"], string> = {
  queued: "Queued",
  probing: "Probing",
  downloading: "Downloading",
  paused: "Paused",
  retrying: "Retrying",
  completed: "Complete",
  failed: "Failed",
};

const SPEED_WORDS: Record<string, string> = {
  B: "bytes",
  KB: "kilobytes",
  MB: "megabytes",
  GB: "gigabytes",
  TB: "terabytes",
};

function spokenSpeed(bytesPerSec: number): string {
  const match = formatSpeed(bytesPerSec).match(/^([\d.]+)\s+(\w+)\/s$/);
  if (!match) return formatSpeed(bytesPerSec);
  const unit = SPEED_WORDS[match[2]] ?? match[2].toLowerCase();
  return `${match[1]} ${unit} per second`;
}

export default function DownloadRow({
  record,
  columns,
  selected,
  focused,
  flash,
  tick,
  rowIndex,
  onClick,
  onDoubleClick,
  onContextMenu,
  onMenuButton,
  onPause,
  onResume,
  onRetry,
}: DownloadRowProps) {
  const running = RUNNING.has(record.status);
  const active = ACTIVE.has(record.status);
  const indeterminate = active && record.totalBytes <= 0;

  const rawPercent =
    record.totalBytes > 0
      ? Math.min(100, (record.downloadedBytes / record.totalBytes) * 100)
      : 0;
  const percentRef = useRef(0);
  if (record.status === "completed") {
    percentRef.current = 100;
  } else {
    percentRef.current = Math.max(percentRef.current, rawPercent);
  }
  const percent = percentRef.current;

  // Speed and ETA update at 1 Hz. The row can re-render on a progress tick
  // without the numbers changing.
  const sampleRef = useRef<{ tick: number; speed: number; eta: number | null }>({
    tick: -1,
    speed: 0,
    eta: null,
  });
  if (running && sampleRef.current.tick !== tick) {
    sampleRef.current = {
      tick,
      speed: record.speedBytesPerSec,
      eta: record.etaSeconds,
    };
  }
  const speed = running ? sampleRef.current.speed : 0;
  const eta = running ? sampleRef.current.eta : null;

  const { base, ext } = splitFileName(record.fileName);

  const progressText = indeterminate
    ? "Progress unknown"
    : `${Math.round(percent)} percent${
        running && speed > 0 ? `, ${spokenSpeed(speed)}` : ""
      }`;

  return (
    <tr
      id={`dl-row-${record.id}`}
      role="row"
      className="row"
      aria-selected={selected}
      aria-rowindex={rowIndex + 2}
      data-selected={selected || undefined}
      data-focused={focused || undefined}
      data-status={record.status}
      data-flash={flash || undefined}
      onClick={(event) => onClick(event, record.id)}
      onDoubleClick={(event) => onDoubleClick(event, record.id)}
      onContextMenu={(event) => onContextMenu(event, record.id)}
    >
      {columns.map((column) => {
        switch (column.key) {
          case "gutter":
            return (
              <td key={column.key} className="cell cell-gutter">
                <span className={`status-dot dot-${record.status}`} aria-hidden="true" />
                {running || record.status === "queued" || record.status === "probing" ? (
                  <button
                    type="button"
                    className="gutter-btn"
                    tabIndex={-1}
                    aria-label={`Pause ${record.fileName}`}
                    title="Pause"
                    onClick={(event) => {
                      event.stopPropagation();
                      onPause(record.id);
                    }}
                  >
                    <PauseIcon size={12} />
                  </button>
                ) : record.status === "paused" ? (
                  <button
                    type="button"
                    className="gutter-btn"
                    tabIndex={-1}
                    aria-label={`Resume ${record.fileName}`}
                    title="Resume"
                    onClick={(event) => {
                      event.stopPropagation();
                      onResume(record.id);
                    }}
                  >
                    <PlayIcon size={12} />
                  </button>
                ) : record.status === "failed" ? (
                  <button
                    type="button"
                    className="gutter-btn gutter-retry"
                    tabIndex={-1}
                    aria-label={`Retry ${record.fileName}`}
                    title="Retry"
                    onClick={(event) => {
                      event.stopPropagation();
                      onRetry(record.id);
                    }}
                  >
                    <RetryIcon size={13} />
                  </button>
                ) : null}
              </td>
            );

          case "name":
            return (
              <td key={column.key} className="cell cell-name">
                <FileIcon size={14} className="file-glyph" />
                {record.kind === "torrent" && <span className="torrent-badge" title="BitTorrent download">TORRENT</span>}
                {record.viaBridge && <span className="bridge-badge" title="Handed off from your browser extension">BROWSER</span>}
                <span className="file-name" title={record.fileName}>
                  <span className="file-base">{base}</span>
                  {ext && <span className="file-ext">{ext}</span>}
                </span>
              </td>
            );

          case "seeders":
            return <td key={column.key} className="cell cell-seeders tnum">{record.kind === "torrent" ? (record.seeders ?? "—") : "—"}</td>;

          case "leechers":
            return <td key={column.key} className="cell cell-leechers tnum">{record.kind === "torrent" ? (record.leechers ?? "—") : "—"}</td>;

          case "availability":
            return <td key={column.key} className="cell cell-availability tnum">{record.kind === "torrent" && record.availability != null ? record.availability.toFixed(2) : "—"}</td>;

          case "ratio":
            return <td key={column.key} className="cell cell-ratio tnum">{record.kind === "torrent" && record.totalBytes > 0 && record.uploadedBytes != null ? (record.uploadedBytes / record.totalBytes).toFixed(2) : "—"}</td>;

          case "host":
            return (
              <td key={column.key} className="cell cell-host tnum" title={record.host}>
                {record.host}
              </td>
            );

          case "size":
            return (
              <td key={column.key} className="cell cell-size tnum">
                {formatBytesOrDash(record.totalBytes)}
              </td>
            );

          case "progress":
            return (
              <td key={column.key} className="cell cell-progress">
                <div
                  className={`progress ${indeterminate ? "is-indeterminate" : ""} ${
                    record.status === "downloading" ? "is-running" : ""
                  }`}
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={indeterminate ? undefined : Math.round(percent)}
                  aria-valuetext={progressText}
                >
                  <span className="progress-track">
                    <span
                      className={`progress-fill fill-${record.status}`}
                      style={{
                        transform: `scaleX(${indeterminate ? 0.28 : percent / 100})`,
                      }}
                    />
                  </span>
                  <span className="progress-percent tnum">
                    {indeterminate ? "—" : formatPercent(percent)}
                  </span>
                </div>
              </td>
            );

          case "chunks":
            return <ChunkMapCell key={column.key} record={record} />;

          case "speed":
            return (
              <td key={column.key} className="cell cell-speed tnum">
                {running ? formatSpeedOrDash(speed) : "—"}
              </td>
            );

          case "time":
            return (
              <td key={column.key} className="cell cell-time tnum">
                {running ? formatEta(eta) : "—"}
              </td>
            );

          case "added":
            return (
              <td key={column.key} className="cell cell-added tnum">
                {formatClock(record.createdAt)}
              </td>
            );

          case "completed":
            return (
              <td key={column.key} className="cell cell-completed tnum">
                {record.completedAt ? formatClock(record.completedAt) : "—"}
              </td>
            );

          case "status":
            return (
              <td key={column.key} className="cell cell-status">
                <span
                  className={`status-dot dot-${record.status}`}
                  aria-hidden="true"
                />
                <span
                  className="status-word"
                  title={record.error ?? undefined}
                >
                  {record.status === "retrying"
                    ? `Retry ${Math.max(1, record.attempts)}/8`
                    : STATUS_LABEL[record.status]}
                </span>
              </td>
            );

          case "menu":
            return (
              <td key={column.key} className="cell cell-menu">
                <button
                  type="button"
                  className="row-menu-btn"
                  tabIndex={-1}
                  aria-label={`Actions for ${record.fileName}`}
                  title="Actions"
                  onClick={(event) => {
                    event.stopPropagation();
                    onMenuButton(event, record.id);
                  }}
                >
                  <DotsIcon size={14} />
                </button>
              </td>
            );

          default:
            return null;
        }
      })}
    </tr>
  );
}
