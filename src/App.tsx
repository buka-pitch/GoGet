import { useCallback, useEffect, useMemo, useState } from "react";
import AddDownloadPanel from "./components/AddDownloadPanel";
import DownloadCard from "./components/DownloadCard";
import Sparkline from "./components/Sparkline";
import StatusPill from "./components/StatusPill";
import { useEngine } from "./hooks/useEngine";
import { formatBytes, formatSpeed } from "./lib/format";
import { ACTIVE_STATUSES, type DownloadStatus } from "./types";
import "./App.css";

type Filter = "all" | "active" | "paused" | "completed";

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "paused", label: "Paused" },
  { key: "completed", label: "Completed" },
];

export default function App() {
  const engine = useEngine();
  const [filter, setFilter] = useState<Filter>("all");
  const [defaultDir, setDefaultDir] = useState("/home/you/Downloads");
  const [pickingFolder, setPickingFolder] = useState(false);

  useEffect(() => {
    void engine.defaultDir().then((dir) => {
      if (dir) setDefaultDir(dir);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const counts = useMemo(() => {
    const base: Record<Filter, number> = { all: 0, active: 0, paused: 0, completed: 0 };
    for (const record of engine.records) {
      base.all += 1;
      if (ACTIVE_STATUSES.includes(record.status)) base.active += 1;
      else if (record.status === "paused" || record.status === "failed") base.paused += 1;
      else if (record.status === "completed") base.completed += 1;
    }
    return base;
  }, [engine.records]);

  const visible = useMemo(() => {
    return engine.records.filter((record) => {
      if (filter === "all") return true;
      if (filter === "active") return ACTIVE_STATUSES.includes(record.status);
      if (filter === "paused") return record.status === "paused" || record.status === "failed";
      return record.status === "completed";
    });
  }, [engine.records, filter]);

  const aggregateHistory = useMemo(() => {
    const length = Math.max(
      0,
      ...Object.values(engine.speedHistory).map((series) => series.length),
    );
    if (length === 0) return [];
    const totals = new Array<number>(length).fill(0);
    for (const series of Object.values(engine.speedHistory)) {
      const offset = length - series.length;
      series.forEach((value, index) => {
        totals[offset + index] += value;
      });
    }
    return totals;
  }, [engine.speedHistory]);

  const handlePickFolder = useCallback(async () => {
    if (engine.mode === "preview") {
      setPickingFolder(true);
      window.setTimeout(() => setPickingFolder(false), 400);
      return null;
    }
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({ directory: true, multiple: false });
      if (typeof selected === "string") return selected;
      return null;
    } catch {
      return null;
    }
  }, [engine.mode]);

  return (
    <div className="app-shell">
      <div className="ambient ambient-a" />
      <div className="ambient ambient-b" />

      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <span className="brand-arrow" />
          </div>
          <div className="brand-text">
            <span className="brand-name">GoGet</span>
            <span className="brand-tag">work-stealing download engine</span>
          </div>
        </div>

        <div className="topbar-stats">
          <div className="topbar-stat">
            <span className="topbar-label">Live throughput</span>
            <div className="topbar-speed">
              <span className="pulse-dot" data-live={engine.stats.activeDownloads > 0} />
              {formatSpeed(engine.stats.totalSpeedBytesPerSec)}
            </div>
          </div>
          <div className="topbar-divider" />
          <div className="topbar-stat">
            <span className="topbar-label">Active</span>
            <span className="topbar-value">{engine.stats.activeDownloads}</span>
          </div>
          <div className="topbar-stat">
            <span className="topbar-label">Library</span>
            <span className="topbar-value">{engine.stats.totalDownloads}</span>
          </div>
          <div className="topbar-spark">
            <Sparkline
              values={aggregateHistory}
              color="#5fe2ff"
              width={150}
              height={38}
            />
          </div>
        </div>
      </header>

      <main className="main">
        <AddDownloadPanel
          defaultDir={defaultDir}
          previewMode={engine.mode === "preview"}
          onProbe={engine.probe}
          onStart={engine.start}
          onPickFolder={handlePickFolder}
        />

        <section className="library">
          <div className="library-head">
            <div className="library-tabs" role="tablist">
              {FILTERS.map((tab) => (
                <button
                  key={tab.key}
                  role="tab"
                  aria-selected={filter === tab.key}
                  className={`tab ${filter === tab.key ? "tab-active" : ""}`}
                  onClick={() => setFilter(tab.key)}
                >
                  {tab.label}
                  <span className="tab-count">{counts[tab.key]}</span>
                </button>
              ))}
            </div>
            <div className="library-hint muted">
              {pickingFolder ? "Choosing folder..." : "State persists across restarts via .lock files"}
            </div>
          </div>

          {engine.loading ? (
            <div className="empty-state">
              <div className="spinner" />
              <p>Booting engine...</p>
            </div>
          ) : visible.length === 0 ? (
            <div className="empty-state">
              <div className="empty-glyph" aria-hidden="true">
                <span />
              </div>
              <h3>{emptyTitle(filter)}</h3>
              <p className="muted">{emptyHint(filter)}</p>
            </div>
          ) : (
            <div className="card-grid">
              {visible.map((record) => (
                <DownloadCard
                  key={record.id}
                  record={record}
                  history={engine.speedHistory[record.id] ?? []}
                  onPause={(id) => void engine.pause(id)}
                  onResume={(id) => void engine.resume(id)}
                  onCancel={(id) => void engine.cancel(id)}
                  onRemove={(id) => void engine.remove(id)}
                  onOpenFolder={(id) => void engine.openFolder(id)}
                />
              ))}
            </div>
          )}
        </section>

        <section className="pillars">
          <Pillar
            title="Blazing speed"
            body="Every connection hammers a different byte range. When one finishes early it steals half of the largest remaining range, so no socket sits idle."
            stat="16x"
            statLabel="parallel streams"
          />
          <Pillar
            title="Bulletproof resilience"
            body="Exponential backoff (2s, 4s, 8s...) reconnects dropped streams from the exact byte offset. Nothing is ever re-downloaded from zero."
            stat="8x"
            statLabel="retry ladder"
          />
          <Pillar
            title="Set it and forget it"
            body="A sidecar .lock file records every chunk pointer. Sleep, reboot, or yank the Wi-Fi - resume picks up precisely where it stopped."
            stat="100%"
            statLabel="state persisted"
          />
        </section>

        <footer className="footer">
          <span>
            {engine.mode === "tauri"
              ? "Connected to the Rust engine over Tauri IPC"
              : "Browser preview - Rust engine not attached"}
          </span>
          <span className="footer-dot" />
          <span>Tauri v2 + Rust + tokio + reqwest</span>
        </footer>
      </main>

      <div className="toast-stack">
        {engine.notices.map((notice) => (
          <div key={notice.id} className={`toast toast-${notice.kind}`}>
            <span>{notice.message}</span>
            <button onClick={() => engine.dismissNotice(notice.id)} aria-label="Dismiss">
              ×
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function Pillar({
  title,
  body,
  stat,
  statLabel,
}: {
  title: string;
  body: string;
  stat: string;
  statLabel: string;
}) {
  return (
    <article className="pillar">
      <div className="pillar-stat">
        <span className="pillar-stat-value">{stat}</span>
        <span className="pillar-stat-label">{statLabel}</span>
      </div>
      <h3>{title}</h3>
      <p>{body}</p>
    </article>
  );
}

function emptyTitle(filter: Filter): string {
  switch (filter) {
    case "active":
      return "No active downloads";
    case "paused":
      return "Nothing paused";
    case "completed":
      return "No completed downloads yet";
    default:
      return "Your download library is empty";
  }
}

function emptyHint(filter: Filter): string {
  switch (filter) {
    case "active":
      return "Paste a link above to spin up the work-stealing pool.";
    case "paused":
      return "Paused and failed downloads will appear here, ready to resume.";
    case "completed":
      return "Finished files land here with their final speed and elapsed time.";
    default:
      return "Drop in a direct file URL to see parallel connections saturate your bandwidth.";
  }
}

export { StatusPill };
export type { DownloadStatus };
export { formatBytes };
