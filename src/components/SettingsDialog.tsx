import { useEffect, useRef, useState, type RefObject } from "react";

export interface AppSettings {
  defaultDir: string;
  defaultThreads: number;
  maxConcurrent: number;
  httpCapKbps: number;
}

interface SettingsDialogProps {
  settings: AppSettings;
  autostart: boolean;
  autostartError: string | null;
  onToggleAutostart: (enable: boolean) => void;
  bridgeUp: boolean;
  onCopyBridgeToken: () => void;
  onPickFolder: () => Promise<string | null>;
  onCancel: () => void;
  onSave: (settings: AppSettings) => void;
  returnFocus: RefObject<HTMLElement | null>;
}

const THREADS = [4, 8, 16, 32];

export default function SettingsDialog({
  settings,
  autostart,
  autostartError,
  onToggleAutostart,
  bridgeUp,
  onCopyBridgeToken,
  onPickFolder,
  onCancel,
  onSave,
  returnFocus,
}: SettingsDialogProps) {
  const [defaultDir, setDefaultDir] = useState(settings.defaultDir);
  const [defaultThreads, setDefaultThreads] = useState(settings.defaultThreads);
  const [maxConcurrent, setMaxConcurrent] = useState(
    settings.maxConcurrent > 0 ? String(settings.maxConcurrent) : "",
  );
  const [httpCapKbps, setHttpCapKbps] = useState(
    settings.httpCapKbps > 0 ? String(settings.httpCapKbps) : "",
  );
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancelButton.current?.focus();
  }, []);

  function close() {
    onCancel();
    window.setTimeout(() => returnFocus.current?.focus(), 0);
  }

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
            'button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])',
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

  function submit() {
    const max = maxConcurrent.trim() === "" ? 0 : Number(maxConcurrent);
    const cap = httpCapKbps.trim() === "" ? 0 : Number(httpCapKbps);
    if (!Number.isFinite(max) || max < 0 || !Number.isInteger(max)) {
      setError("Max simultaneous downloads must be a whole number.");
      return;
    }
    if (!Number.isFinite(cap) || cap < 0 || !Number.isInteger(cap)) {
      setError("Speed limit must be a whole number of KB/s.");
      return;
    }
    onSave({
      defaultDir: defaultDir.trim(),
      defaultThreads,
      maxConcurrent: max,
      httpCapKbps: cap,
    });
  }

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
        aria-labelledby="settings-dialog-title"
        style={{ width: 520 }}
      >
        <div className="dialog-head">
          <h2 id="settings-dialog-title" className="dialog-title">
            Settings
          </h2>
        </div>

        <form
          className="dialog-body"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="field">
            <label className="field-label" htmlFor="settings-dir">
              Default download folder
            </label>
            <div className="field-row">
              <input
                id="settings-dir"
                className="input"
                value={defaultDir}
                spellCheck={false}
                placeholder="System download folder"
                onChange={(event) => setDefaultDir(event.target.value)}
              />
              <button
                type="button"
                className="btn"
                onClick={() => void onPickFolder().then((picked) => {
                  if (picked) setDefaultDir(picked);
                })}
              >
                Browse…
              </button>
            </div>
          </div>

          <div className="field">
            <span className="field-label">Default connections</span>
            <div className="segmented" role="group" aria-label="Default connections">
              {THREADS.map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`segment ${defaultThreads === option ? "is-on" : ""}`}
                  aria-pressed={defaultThreads === option}
                  onClick={() => setDefaultThreads(option)}
                >
                  {option}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="settings-max">
              Max simultaneous downloads
            </label>
            <input
              id="settings-max"
              className="input"
              inputMode="numeric"
              value={maxConcurrent}
              placeholder="Unlimited"
              spellCheck={false}
              onChange={(event) => {
                setMaxConcurrent(event.target.value.replace(/[^\d]/g, ""));
                setError(null);
              }}
            />
            <span className="field-hint">
              Extra downloads wait in the queue until a slot frees up. 0 or blank means unlimited.
            </span>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="settings-cap">
              HTTP speed limit (KB/s)
            </label>
            <input
              id="settings-cap"
              className="input"
              inputMode="numeric"
              value={httpCapKbps}
              placeholder="Unlimited"
              spellCheck={false}
              onChange={(event) => {
                setHttpCapKbps(event.target.value.replace(/[^\d]/g, ""));
                setError(null);
              }}
            />
            <span className="field-hint">
              Applies to all browser downloads combined. Torrent limits are separate.
            </span>
          </div>

          <div className="field">
            <span className="field-label">Browser extension</span>
            <div className="field-row">
              <span className={`bridge-indicator ${bridgeUp ? "bridge-up" : "bridge-down"}`}>
                Bridge {bridgeUp ? "ready" : "off"}
              </span>
              <button type="button" className="btn" onClick={onCopyBridgeToken}>
                Copy pairing token
              </button>
            </div>
            <span className="field-hint">
              Paste the token once into the extension options to connect it. The
              token guards the local bridge, so it is never shared automatically.
            </span>
          </div>

          <div className="field">
            <label className="field-check">
              <input
                type="checkbox"
                checked={autostart}
                onChange={(event) => onToggleAutostart(event.target.checked)}
              />
              <span className="field-check-label">Start GoGet when I log in</span>
            </label>
            <span className="field-hint">
              Launches GoGet minimized to the tray at login. {autostartError ?? ""}
            </span>
          </div>

          {error && (
            <div className="field-error" role="alert">
              {error}
            </div>
          )}

          <div className="dialog-foot">
            <button ref={cancelButton} type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              Save
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
