import { useState } from "react";
import type { ProbeInfo } from "../types";
import { formatBytes } from "../lib/format";

interface AddDownloadPanelProps {
  defaultDir: string;
  previewMode: boolean;
  onProbe: (url: string) => Promise<ProbeInfo>;
  onStart: (url: string, savePath: string, threads: number) => Promise<unknown>;
  onPickFolder: () => Promise<string | null>;
}

const THREAD_OPTIONS = [4, 8, 16, 24, 32];

export default function AddDownloadPanel({
  defaultDir,
  previewMode,
  onProbe,
  onStart,
  onPickFolder,
}: AddDownloadPanelProps) {
  const [url, setUrl] = useState("");
  const [savePath, setSavePath] = useState(defaultDir);
  const [threads, setThreads] = useState(16);
  const [probing, setProbing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [probe, setProbe] = useState<ProbeInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  const busy = probing || starting;

  const handleProbe = async () => {
    if (!url.trim() || busy) return;
    setError(null);
    setProbing(true);
    try {
      const info = await onProbe(url.trim());
      setProbe(info);
    } catch (err) {
      setProbe(null);
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setProbing(false);
    }
  };

  const handleStart = async () => {
    if (!url.trim() || busy) return;
    setError(null);
    setStarting(true);
    try {
      await onStart(url.trim(), savePath || defaultDir, threads);
      setUrl("");
      setProbe(null);
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setStarting(false);
    }
  };

  const handlePick = async () => {
    const picked = await onPickFolder();
    if (picked) setSavePath(picked);
  };

  return (
    <section className="add-panel">
      <div className="add-head">
        <div>
          <h2>New download</h2>
          <p className="muted">
            Paste a direct link. GoGet probes the server, splits the byte-space, and saturates
            your connection.
          </p>
        </div>
        {previewMode && (
          <span className="preview-chip" title="Browser preview uses a simulated engine">
            Preview mode - simulated engine
          </span>
        )}
      </div>

      <div className="add-form">
        <div className="field field-url">
          <label htmlFor="url">Download URL</label>
          <div className="input-wrap">
            <input
              id="url"
              value={url}
              placeholder="https://releases.ubuntu.com/24.04/ubuntu-24.04-desktop-amd64.iso"
              onChange={(event) => setUrl(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void handleProbe();
              }}
              spellCheck={false}
              autoComplete="off"
            />
            <button
              className="btn btn-ghost probe-btn"
              onClick={() => void handleProbe()}
              disabled={!url.trim() || busy}
            >
              {probing ? "Probing..." : "Probe"}
            </button>
          </div>
        </div>

        <div className="field field-path">
          <label htmlFor="path">Save to folder</label>
          <div className="input-wrap">
            <input
              id="path"
              value={savePath}
              placeholder="/home/you/Downloads"
              onChange={(event) => setSavePath(event.target.value)}
              spellCheck={false}
            />
            <button className="btn btn-ghost probe-btn" onClick={() => void handlePick()}>
              Browse
            </button>
          </div>
        </div>

        <div className="field field-threads">
          <label htmlFor="threads">Connections</label>
          <div className="thread-row" id="threads">
            {THREAD_OPTIONS.map((option) => (
              <button
                key={option}
                className={`thread-chip ${threads === option ? "active" : ""}`}
                onClick={() => setThreads(option)}
              >
                {option}
              </button>
            ))}
          </div>
        </div>

        <button
          className="btn btn-launch"
          onClick={() => void handleStart()}
          disabled={!url.trim() || busy}
        >
          {starting ? "Starting..." : "Start download"}
          <span className="launch-arrow">-&gt;</span>
        </button>
      </div>

      {probe && (
        <div className="probe-strip">
          <span className="probe-name">{probe.fileName}</span>
          <span className="probe-item">{probe.host}</span>
          <span className="probe-item">{formatBytes(probe.totalBytes)}</span>
          <span className={`probe-item ${probe.supportsRanges ? "ok" : "warn"}`}>
            {probe.supportsRanges ? "Ranges supported" : "No range support"}
          </span>
          {probe.contentType && <span className="probe-item subtle">{probe.contentType}</span>}
        </div>
      )}

      {error && <div className="form-error">{error}</div>}
    </section>
  );
}
