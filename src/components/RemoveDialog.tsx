import { useEffect, useRef, useState, type RefObject } from "react";
import { shortPath } from "../lib/format";
import type { DownloadRecord } from "../types";

interface RemoveDialogProps {
  records: DownloadRecord[];
  initialDelete?: boolean;
  onCancel: () => void;
  onConfirm: (deleteFile: boolean) => void;
  returnFocus: RefObject<HTMLElement | null>;
}

export default function RemoveDialog({
  records,
  initialDelete = false,
  onCancel,
  onConfirm,
  returnFocus,
}: RemoveDialogProps) {
  const [deleteFile, setDeleteFile] = useState(initialDelete);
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

  const single = records.length === 1 ? records[0] : null;
  const path = single?.savePath ?? "";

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
        aria-labelledby="remove-dialog-title"
        style={{ width: 420 }}
      >
        <div className="dialog-head">
          <h2 id="remove-dialog-title" className="dialog-title">
            {single ? "Remove download?" : `Remove ${records.length} downloads?`}
          </h2>
        </div>

        <div className="dialog-body">
          <p className="dialog-copy">
            {single
              ? `“${single.fileName}” will be removed from the list.`
              : `${records.length} downloads will be removed from the list.`}
          </p>

          <label className="checkbox">
            <input
              type="checkbox"
              checked={deleteFile}
              onChange={(event) => setDeleteFile(event.target.checked)}
            />
            Also delete the file from disk
          </label>

          {path && (
            <div className="dialog-path" title={path}>
              {shortPath(path, 56)}
            </div>
          )}

          <div className="dialog-foot">
            <button
              ref={cancelButton}
              type="button"
              className="btn"
              onClick={close}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                onConfirm(deleteFile);
              }}
            >
              Remove
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
