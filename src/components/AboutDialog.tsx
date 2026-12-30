import { useEffect, useRef } from "react";

interface AboutDialogProps {
  mode: "tauri" | "preview" | null;
  onClose: () => void;
}

export default function AboutDialog({ mode, onClose }: AboutDialogProps) {
  const dialog = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    const node = dialog.current;
    if (!node) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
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
    return () => {
      node.removeEventListener("keydown", onKeyDown);
      window.setTimeout(() => {
        if (previous && previous.isConnected) previous.focus();
      }, 0);
    };
  }, []);

  return (
    <div
      className="dialog-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCloseRef.current();
      }}
    >
      <div
        ref={dialog}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-dialog-title"
        style={{ width: 380 }}
      >
        <div className="dialog-head">
          <h2 id="about-dialog-title" className="dialog-title">
            GoGet
          </h2>
        </div>
        <div className="dialog-body">
          <p className="dialog-copy">
            A work-stealing download manager. Version 0.1.0.
          </p>
          <p className="dialog-copy muted">
            {mode === "tauri"
              ? "Connected to the Rust engine over Tauri IPC."
              : "Browser preview with a simulated engine."}
          </p>
          <div className="dialog-foot">
            <button
              ref={closeButton}
              type="button"
              className="btn btn-primary"
              onClick={() => onCloseRef.current()}
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
