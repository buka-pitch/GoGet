import { useEffect, useRef, useState, type RefObject } from "react";
import { formatBytes } from "../lib/format";
import type { ProbeInfo } from "../types";
import { ChevronDownIcon } from "./icons";

interface AddDialogProps {
  defaultDir: string;
  initialUrl?: string;
  onProbe: (url: string) => Promise<ProbeInfo>;
  onStart: (url: string, savePath: string, threads: number) => Promise<{ id: string }>;
  onPause: (id: string) => Promise<void>;
  onPickFolder: () => Promise<string | null>;
  onClose: () => void;
  returnFocus: RefObject<HTMLButtonElement | null>;
}

const URL_RE = /^https?:\/\/\S+$/i;
const THREADS = [4, 8, 16, 32];

export default function AddDialog({
  defaultDir,
  initialUrl,
  onProbe,
  onStart,
  onPause,
  onPickFolder,
  onClose,
  returnFocus,
}: AddDialogProps) {
  const [url, setUrl] = useState(initialUrl ?? "");
  const [savePath, setSavePath] = useState(defaultDir);
  const [fileName, setFileName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [threads, setThreads] = useState(16);
  const [startNow, setStartNow] = useState(true);
  const [advanced, setAdvanced] = useState(false);
  const [probing, setProbing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [probe, setProbe] = useState<ProbeInfo | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [pathError, setPathError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const dialog = useRef<HTMLDivElement>(null);
  const urlInput = useRef<HTMLInputElement>(null);
  const probeInFlight = useRef<{ url: string; promise: Promise<ProbeInfo | null> } | null>(null);

  useEffect(() => {
    urlInput.current?.focus();
    urlInput.current?.select();
  }, []);

  useEffect(() => {
    if (initialUrl) {
      void runProbe(initialUrl, true);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const text = await navigator.clipboard.readText();
        const trimmed = text.trim();
        if (!cancelled && URL_RE.test(trimmed)) setUrl(trimmed);
      } catch {
        /* clipboard read is optional */
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialUrl]);

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (event.key === "Tab") {
        const focusable = Array.from(
          node.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), [href], select, textarea, [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((element) => element.offsetParent !== null);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    node.addEventListener("keydown", onKeyDown);
    return () => node.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function close() {
    onClose();
    window.setTimeout(() => returnFocus.current?.focus(), 0);
  }

  function validateUrl(value: string): string | null {
    if (!value.trim()) return "Enter a download address.";
    if (!URL_RE.test(value.trim())) {
      return "Use a full address starting with http:// or https://.";
    }
    return null;
  }

  function runProbe(value: string, fillName: boolean): Promise<ProbeInfo | null> {
    const promise = probeRequest(value, fillName);
    probeInFlight.current = { url: value, promise };
    void promise.then(() => {
      if (probeInFlight.current?.promise === promise) probeInFlight.current = null;
    });
    return promise;
  }

  async function probeRequest(value: string, fillName: boolean): Promise<ProbeInfo | null> {
    setProbing(true);
    setUrlError(null);
    setFormError(null);
    try {
      const info = await onProbe(value);
      setProbe(info);
      if (fillName && !nameEdited) setFileName(info.fileName);
      return info;
    } catch (err) {
      setUrlError(String(err instanceof Error ? err.message : err));
      return null;
    } finally {
      setProbing(false);
    }
  }

  async function submit() {
    if (starting) return;
    const trimmed = url.trim();
    const nextUrlError = validateUrl(trimmed);
    setUrlError(nextUrlError);
    const nextPathError = savePath.trim() ? null : "Choose a destination folder.";
    setPathError(nextPathError);
    if (nextUrlError || nextPathError) return;

    let info = probe && probe.url === trimmed ? probe : null;
    if (!info) {
      const inFlight = probeInFlight.current;
      info =
        inFlight && inFlight.url === trimmed
          ? await inFlight.promise
          : await runProbe(trimmed, true);
    }
    if (!info) return;

    setStarting(true);
    setFormError(null);
    try {
      const directory = savePath.trim().replace(/[/\\]+$/, "");
      const name = fileName.trim() || info.fileName;
      const target = name ? `${directory}/${name}` : directory;
      const record = await onStart(trimmed, target, threads);
      if (!startNow) await onPause(record.id);
      close();
    } catch (err) {
      setFormError(String(err instanceof Error ? err.message : err));
    } finally {
      setStarting(false);
    }
  }

  async function browse() {
    const picked = await onPickFolder();
    if (picked) {
      setSavePath(picked);
      setPathError(null);
    }
  }

  const primaryLabel = probing
    ? "Checking link…"
    : starting
      ? "Adding…"
      : "Add download";

  return (
    <div
      className="dialog-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={dialog}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-dialog-title"
        style={{ width: 520 }}
      >
        <div className="dialog-head">
          <h2 id="add-dialog-title" className="dialog-title">
            Add download
          </h2>
        </div>

        <form
          className="dialog-body"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="field">
            <label className="field-label" htmlFor="add-url">
              URL
            </label>
            <input
              ref={urlInput}
              id="add-url"
              className={`input ${urlError ? "is-invalid" : ""}`}
              value={url}
              placeholder="https://releases.example.org/file.iso"
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => {
                setUrl(event.target.value);
                setUrlError(null);
                setProbe(null);
              }}
              onBlur={() => {
                const trimmed = url.trim();
                if (URL_RE.test(trimmed) && (!probe || probe.url !== trimmed)) {
                  void runProbe(trimmed, true);
                }
              }}
              aria-invalid={urlError ? true : undefined}
              aria-describedby={urlError ? "add-url-error" : undefined}
            />
            {urlError && (
              <div id="add-url-error" className="field-error">
                {urlError}
              </div>
            )}
          </div>

          <div className="field">
            <label className="field-label" htmlFor="add-path">
              Save to
            </label>
            <div className="field-row">
              <input
                id="add-path"
                className={`input ${pathError ? "is-invalid" : ""}`}
                value={savePath}
                spellCheck={false}
                onChange={(event) => {
                  setSavePath(event.target.value);
                  setPathError(null);
                }}
                aria-invalid={pathError ? true : undefined}
                aria-describedby={pathError ? "add-path-error" : undefined}
              />
              <button type="button" className="btn" onClick={() => void browse()}>
                Browse…
              </button>
            </div>
            {pathError && (
              <div id="add-path-error" className="field-error">
                {pathError}
              </div>
            )}
          </div>

          <div className="field">
            <label className="field-label" htmlFor="add-name">
              File name
            </label>
            <input
              id="add-name"
              className="input"
              tabIndex={-1}
              value={fileName}
              placeholder={probe?.fileName ?? "Detected from the server"}
              spellCheck={false}
              onChange={(event) => {
                setFileName(event.target.value);
                setNameEdited(true);
              }}
            />
          </div>

          {probe && (
            <div className="probe-line">
              <span>{probe.host}</span>
              <span aria-hidden="true">·</span>
              <span>{formatBytes(probe.totalBytes)}</span>
              <span aria-hidden="true">·</span>
              <span className={probe.supportsRanges ? "probe-ok" : "probe-warn"}>
                {probe.supportsRanges ? "Resumable" : "Single stream"}
              </span>
            </div>
          )}

          <button
            type="button"
            className="disclosure"
            aria-expanded={advanced}
            onClick={() => setAdvanced((value) => !value)}
          >
            <ChevronDownIcon
              size={12}
              className={`disclosure-chevron ${advanced ? "is-open" : ""}`}
            />
            Advanced
          </button>

          {advanced && (
            <div className="advanced">
              <div className="field">
                <span className="field-label">Connections</span>
                <div className="segmented" role="group" aria-label="Connections">
                  {THREADS.map((option) => (
                    <button
                      key={option}
                      type="button"
                      className={`segment ${threads === option ? "is-on" : ""}`}
                      aria-pressed={threads === option}
                      onClick={() => setThreads(option)}
                    >
                      {option}
                    </button>
                  ))}
                </div>
              </div>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={startNow}
                  onChange={(event) => setStartNow(event.target.checked)}
                />
                Start immediately
              </label>
            </div>
          )}

          {formError && (
            <div className="field-error" role="alert">
              {formError}
            </div>
          )}

          <div className="dialog-foot">
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={starting}>
              {primaryLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
