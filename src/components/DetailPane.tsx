import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  formatBytesOrDash,
  formatClock,
  formatEta,
  formatSpeedOrDash,
  shortPath,
} from "../lib/format";
import type { Chunk, DownloadRecord } from "../types";
import ChunkNodeMap, { buildChunkNodes } from "./ChunkNodeMap";
import Sparkline from "./Sparkline";
import { CloseIcon, CopyIcon, FolderIcon } from "./icons";

interface DetailPaneProps {
  selected: DownloadRecord[];
  history: number[];
  tick: number;
  autoFocusClose?: boolean;
  onClose: () => void;
  onOpenFile: (id: string) => void;
  onOpenFolder: (id: string) => void;
  onCopy: (text: string, label: string) => void;
}

const RUNNING = new Set(["downloading", "retrying"]);

const STATUS_LABEL: Record<DownloadRecord["status"], string> = {
  queued: "Queued",
  probing: "Probing",
  downloading: "Downloading",
  paused: "Paused",
  retrying: "Retrying",
  completed: "Complete",
  failed: "Failed",
};

function decimate(chunks: Chunk[], max = 48) {
  if (chunks.length === 0) return [];
  const groupSize = Math.ceil(chunks.length / max);
  const groups: Array<{ start: number; end: number; ratio: number }> = [];
  for (let index = 0; index < chunks.length; index += groupSize) {
    const group = chunks.slice(index, index + groupSize);
    const start = Math.min(...group.map((chunk) => chunk.start));
    const end = Math.max(...group.map((chunk) => chunk.end));
    const span = group.reduce((sum, chunk) => sum + (chunk.end - chunk.start), 0);
    const done = group.reduce(
      (sum, chunk) => sum + Math.max(0, chunk.current - chunk.start),
      0,
    );
    groups.push({ start, end, ratio: span > 0 ? done / span : 0 });
  }
  return groups;
}

export default function DetailPane({
  selected,
  history,
  tick,
  autoFocusClose = false,
  onClose,
  onOpenFile,
  onOpenFolder,
  onCopy,
}: DetailPaneProps) {
  const single = selected.length === 1 ? selected[0] : null;
  const running = single ? RUNNING.has(single.status) : false;
  const [stripTick, setStripTick] = useState(0);
  const [copied, setCopied] = useState<string | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (autoFocusClose) closeButton.current?.focus();
  }, [autoFocusClose]);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setStripTick((value) => value + 1), 500);
    return () => window.clearInterval(timer);
  }, [running, single?.id]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const sampleRef = useRef<{ tick: number; speed: number; eta: number | null }>({
    tick: -1,
    speed: 0,
    eta: null,
  });
  if (single && running && sampleRef.current.tick !== tick) {
    sampleRef.current = {
      tick,
      speed: single.speedBytesPerSec,
      eta: single.etaSeconds,
    };
  }

  const segments = useMemo(
    () => (single ? decimate(single.chunks) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [single?.id, stripTick],
  );

  const nodes = useMemo(
    () => (single ? buildChunkNodes(single) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [single?.id, single?.status, stripTick],
  );

  if (selected.length === 0) return null;

  if (!single) {
    const totalSize = selected.reduce((sum, record) => sum + record.totalBytes, 0);
    const downloaded = selected.reduce(
      (sum, record) => sum + record.downloadedBytes,
      0,
    );
    const speed = selected
      .filter((record) => RUNNING.has(record.status))
      .reduce((sum, record) => sum + record.speedBytesPerSec, 0);
    const remaining = selected.reduce(
      (sum, record) => sum + Math.max(0, record.totalBytes - record.downloadedBytes),
      0,
    );

    return (
      <aside
        className="detail-pane"
        role="complementary"
        aria-label="Download details"
      >
        <div className="detail-head">
          <span className="detail-title">{selected.length} selected</span>
          <button
            ref={closeButton}
            type="button"
            className="detail-close"
            aria-label="Close details"
            title="Close details"
            onClick={onClose}
          >
            <CloseIcon size={13} />
          </button>
        </div>
        <div className="detail-body">
          <div className="detail-grid">
            <Field label="Total size" value={formatBytesOrDash(totalSize)} />
            <Field label="Downloaded" value={formatBytesOrDash(downloaded)} />
            <Field label="Speed" value={formatSpeedOrDash(speed)} />
            <Field label="Remaining" value={formatBytesOrDash(remaining)} />
          </div>
          <p className="detail-note">
            Select a single download to see its source, save path and connection map.
          </p>
        </div>
      </aside>
    );
  }

  const activeChunks = single.chunks.filter(
    (chunk) => chunk.current < chunk.end,
  ).length;
  const speed = running ? sampleRef.current.speed : 0;
  const eta = running ? sampleRef.current.eta : null;

  return (
    <aside
      className="detail-pane"
      role="complementary"
      aria-label="Download details"
    >
      <div className="detail-head">
        <span className="detail-title" title={single.fileName}>
          {single.fileName}
        </span>
        <button
          ref={closeButton}
          type="button"
          className="detail-close"
          aria-label="Close details"
          title="Close details"
          onClick={onClose}
        >
          <CloseIcon size={13} />
        </button>
      </div>

      <div className="detail-body">
        <div className="detail-grid">
          <Field
            label="Status"
            value={
              <span className="detail-status">
                <span
                  className={`status-dot dot-${single.status}`}
                  aria-hidden="true"
                />
                {STATUS_LABEL[single.status]}
              </span>
            }
          />
          <Field label="Size" value={formatBytesOrDash(single.totalBytes)} />
          <Field
            label="Downloaded"
            value={formatBytesOrDash(single.downloadedBytes)}
          />
          <Field label="Speed" value={formatSpeedOrDash(speed)} />
          <Field label="Time left" value={running ? formatEta(eta) : "—"} />
          <Field
            label="Connections"
            value={
              single.chunks.length
                ? `${activeChunks} / ${single.chunks.length}`
                : `0 / ${single.threads}`
            }
          />
          <Field label="Retries" value={`${single.attempts} / 8`} />
          <Field label="Started" value={formatClock(single.createdAt)} />
          <Field label="Completed" value={formatClock(single.completedAt)} />
        </div>

        {single.error && (
          <div className="detail-error" role="note">
            {single.error}
          </div>
        )}

        <section className="detail-section">
          <div className="detail-label">Save to</div>
          <div className="detail-value-row">
            <span className="detail-path" title={single.savePath}>
              {shortPath(single.savePath, 28)}
            </span>
            <button
              type="button"
              className="detail-link"
              onClick={() => onOpenFolder(single.id)}
            >
              <FolderIcon size={12} />
              Open folder
            </button>
          </div>
        </section>

        <section className="detail-section">
          <div className="detail-label">Source address</div>
          <div className="detail-value-row">
            <span className="detail-url" title={single.url}>
              {single.url}
            </span>
            <button
              type="button"
              className="detail-link"
              onClick={() => {
                onCopy(single.url, "Address");
                setCopied("url");
              }}
            >
              <CopyIcon size={12} />
              {copied === "url" ? "Copied" : "Copy"}
            </button>
          </div>
        </section>

        <section className="detail-section">
          <div className="detail-label">Speed, last 60s</div>
          <Sparkline
            values={history}
            color="var(--accent)"
            width={288}
            height={40}
            strokeWidth={1.5}
            fillOpacity={0.1}
            showDot={false}
          />
        </section>

        <section className="detail-section">
          <div className="detail-label">Connections</div>
          <div
            className="connection-strip"
            role="img"
            aria-label={`${activeChunks} of ${single.chunks.length || single.threads} connections active`}
          >
            {segments.map((segment, index) => (
              <span className="connection-seg" key={index}>
                <span
                  className="connection-fill"
                  style={{ transform: `scaleX(${segment.ratio})` }}
                />
              </span>
            ))}
          </div>
        </section>

        <ChunkNodeMap nodes={nodes} />

        {single.status === "completed" && (
          <button
            type="button"
            className="detail-open"
            onClick={() => onOpenFile(single.id)}
          >
            Open file
          </button>
        )}
      </div>
    </aside>
  );
}

function Field({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="detail-field">
      <span className="detail-label">{label}</span>
      <span className="detail-value tnum">{value}</span>
    </div>
  );
}
