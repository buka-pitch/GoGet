import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DownloadRecord } from "../types";

export type ContextAction =
  | "open-file"
  | "open-folder"
  | "pause"
  | "resume"
  | "retry"
  | "recheck"
  | "copy-url"
  | "copy-path"
  | "details"
  | "remove"
  | "remove-delete";

interface ContextMenuProps {
  x: number;
  y: number;
  record: DownloadRecord | null;
  onAction: (action: ContextAction) => void;
  onClose: () => void;
}

const ACTIVE = new Set(["queued", "probing", "downloading", "retrying"]);

export default function ContextMenu({
  x,
  y,
  record,
  onAction,
  onClose,
}: ContextMenuProps) {
  const menu = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(
    document.activeElement as HTMLElement | null,
  );
  const [position, setPosition] = useState({ left: x, top: y });
  const [active, setActive] = useState(-1);

  useLayoutEffect(() => {
    const node = menu.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    const left = Math.max(4, Math.min(x, window.innerWidth - rect.width - 4));
    const top = Math.max(4, Math.min(y, window.innerHeight - rect.height - 4));
    setPosition({ left, top });
  }, [x, y]);

  useEffect(() => {
    menu.current?.focus();
  }, []);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    const onScroll = () => onClose();
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  useEffect(
    () => () => {
      const previous = previousFocus.current;
      window.setTimeout(() => {
        if (document.activeElement && document.activeElement !== document.body) {
          return;
        }
        if (previous?.isConnected) previous.focus();
        else {
          const table = document.querySelector<HTMLElement>(".queue");
          table?.focus();
        }
      }, 0);
    },
    [],
  );

  if (!record) return null;

  const isActive = ACTIVE.has(record.status);
  const isPaused = record.status === "paused";
  const isFailed = record.status === "failed";
  const isDone = record.status === "completed";

  const items: Array<
    | { key: string; separator: true }
    | {
        key: string;
        separator?: false;
        label: string;
        accelerator?: string;
        disabled?: boolean;
        danger?: boolean;
        run: () => void;
      }
  > = [
    {
      key: "open-file",
      label: "Open file",
      accelerator: "Enter",
      disabled: !isDone,
      run: () => onAction("open-file"),
    },
    {
      key: "open-folder",
      label: "Open containing folder",
      accelerator: "Ctrl+O",
      run: () => onAction("open-folder"),
    },
    { key: "sep-1", separator: true },
    isActive
      ? { key: "pause", label: "Pause", run: () => onAction("pause") }
      : {
          key: "resume",
          label: "Resume",
          disabled: !isPaused,
          run: () => onAction("resume"),
        },
    {
      key: "retry",
      label: "Retry",
      disabled: !isFailed,
      run: () => onAction("retry"),
    },
    { key: "sep-2", separator: true },
    ...(record.kind === "torrent" ? [{ key: "recheck", label: "Force re-check", run: () => onAction("recheck") } as const] : []),
    {
      key: "copy-url",
      label: "Copy download address",
      accelerator: "Ctrl+C",
      run: () => onAction("copy-url"),
    },
    {
      key: "copy-path",
      label: "Copy file path",
      accelerator: "Ctrl+Shift+C",
      run: () => onAction("copy-path"),
    },
    {
      key: "details",
      label: "Details",
      accelerator: "Enter",
      run: () => onAction("details"),
    },
    { key: "sep-3", separator: true },
    {
      key: "remove",
      label: "Remove from list",
      accelerator: "Del",
      run: () => onAction("remove"),
    },
    {
      key: "remove-delete",
      label: "Remove and delete file…",
      accelerator: "Ctrl+Shift+Del",
      danger: true,
      run: () => onAction("remove-delete"),
    },
  ];

  const enabled = items
    .map((item, index) => (item.separator || item.disabled ? -1 : index))
    .filter((index) => index >= 0);

  const move = (direction: 1 | -1) => {
    if (enabled.length === 0) return;
    const current = enabled.indexOf(active);
    const next =
      current === -1
        ? enabled[direction === 1 ? 0 : enabled.length - 1]
        : enabled[(current + direction + enabled.length) % enabled.length];
    setActive(next);
  };

  return (
    <div
      ref={menu}
      className="menu context-menu"
      role="menu"
      aria-label="Download actions"
      aria-activedescendant={active >= 0 ? `ctx-item-${active}` : undefined}
      style={{ left: position.left, top: position.top, width: 220 }}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          move(1);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          move(-1);
        } else if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          const item = items[active];
          if (item && !item.separator && !item.disabled) {
            item.run();
            onClose();
          }
        }
      }}
      tabIndex={-1}
    >
      {items.map((item, index) =>
        item.separator ? (
          <div key={item.key} className="menu-sep" role="separator" />
        ) : (
          <button
            key={item.key}
            id={`ctx-item-${index}`}
            type="button"
            role="menuitem"
            className={`menu-item ${item.danger ? "menu-danger" : ""} ${
              active === index ? "is-active" : ""
            }`}
            disabled={item.disabled}
            aria-disabled={item.disabled || undefined}
            onPointerEnter={() => setActive(index)}
            onClick={() => {
              if (item.disabled) return;
              item.run();
              onClose();
            }}
          >
            <span className="menu-check" aria-hidden="true" />
            <span className="menu-label">{item.label}</span>
            {item.accelerator && (
              <span className="menu-accel">{item.accelerator}</span>
            )}
          </button>
        ),
      )}
    </div>
  );
}
