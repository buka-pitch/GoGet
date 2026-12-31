import { useEffect, useMemo, useRef, useState, type RefObject } from "react";

interface ImportDialogProps {
  onImport: (urls: string[]) => Promise<void>;
  onCancel: () => void;
  returnFocus: RefObject<HTMLElement | null>;
}

const URL_RE = /^https?:\/\/\S+$/i;
const MAGNET_RE = /^magnet:\?xt=urn:btih:[0-9a-fA-F]{32,40}(&.*)?$/i;

function parseLines(text: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const value = raw.trim();
    if (!value) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    if (URL_RE.test(value) || MAGNET_RE.test(value)) valid.push(value);
    else invalid.push(value);
  }
  return { valid, invalid };
}

export default function ImportDialog({
  onImport,
  onCancel,
  returnFocus,
}: ImportDialogProps) {
  const [text, setText] = useState("");
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const textArea = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    textArea.current?.focus();
  }, []);

  const parsed = useMemo(() => parseLines(text), [text]);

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
            'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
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

  async function submit() {
    if (importing || parsed.valid.length === 0) return;
    setImporting(true);
    setError(null);
    try {
      await onImport(parsed.valid);
      close();
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setImporting(false);
    }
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
        aria-labelledby="import-dialog-title"
        style={{ width: 560 }}
      >
        <div className="dialog-head">
          <h2 id="import-dialog-title" className="dialog-title">
            Import URLs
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
            <label className="field-label" htmlFor="import-urls">
              One address per line
            </label>
            <textarea
              ref={textArea}
              id="import-urls"
              className="input import-textarea"
              rows={8}
              value={text}
              placeholder={"https://releases.example.org/file.iso\nhttps://mirrors.example.net/archive.zip\nmagnet:?xt=urn:btih:..."}
              spellCheck={false}
              onChange={(event) => setText(event.target.value)}
            />
          </div>

          {text.trim() !== "" && (
            <p className="dialog-copy">
              {parsed.valid.length} valid · {parsed.invalid.length} invalid
              {parsed.invalid.length > 0 && " — invalid lines are ignored"}
            </p>
          )}

          {error && (
            <div className="field-error" role="alert">
              {error}
            </div>
          )}

          <div className="dialog-foot">
            <button ref={cancelButton} type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={importing || parsed.valid.length === 0}
            >
              {importing
                ? `Adding ${parsed.valid.length}…`
                : `Add ${parsed.valid.length || ""} download${parsed.valid.length === 1 ? "" : "s"}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
