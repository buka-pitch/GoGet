import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronDownIcon } from "./icons";

export interface MenuEntry {
  key: string;
  label?: ReactNode;
  count?: number;
  accelerator?: string;
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
  onSelect?: () => void;
}

interface DropdownProps {
  label: ReactNode;
  items: MenuEntry[];
  ariaLabel: string;
  title?: string;
  className?: string;
  align?: "left" | "right";
  showChevron?: boolean;
  menuWidth?: number;
  disabled?: boolean;
}

export default function Dropdown({
  label,
  items,
  ariaLabel,
  title,
  className = "",
  align = "left",
  showChevron = true,
  menuWidth,
  disabled = false,
}: DropdownProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [pendingFocus, setPendingFocus] = useState<number | null>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  const close = useCallback((focusTrigger = false) => {
    setOpen(false);
    setActive(-1);
    if (focusTrigger) trigger.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, close]);

  const enabledIndexes = items
    .map((item, index) => (item.separator || item.disabled ? -1 : index))
    .filter((index) => index >= 0);

  const focusItem = (index: number) => {
    setActive(index);
    const item = wrapper.current?.querySelector<HTMLButtonElement>(
      `[data-menu-index="${index}"]`,
    );
    if (item) item.focus();
  };

  useLayoutEffect(() => {
    if (!open || pendingFocus === null) return;
    wrapper.current
      ?.querySelector<HTMLButtonElement>(`[data-menu-index="${pendingFocus}"]`)
      ?.focus();
    setPendingFocus(null);
  }, [open, pendingFocus]);

  const move = (direction: 1 | -1, focus = false) => {
    if (enabledIndexes.length === 0) return;
    const focusedIndex =
      document.activeElement instanceof HTMLElement &&
      wrapper.current?.contains(document.activeElement) &&
      document.activeElement.dataset.menuIndex !== undefined
        ? Number(document.activeElement.dataset.menuIndex)
        : -1;
    const base = focusedIndex >= 0 ? focusedIndex : active;
    const position = enabledIndexes.indexOf(base);
    const next =
      position === -1
        ? enabledIndexes[direction === 1 ? 0 : enabledIndexes.length - 1]
        : enabledIndexes[
            (position + direction + enabledIndexes.length) % enabledIndexes.length
          ];
    if (focus) focusItem(next);
    else setActive(next);
  };

  return (
    <div className={`dropdown ${className}`} ref={wrapper}>
      <button
        ref={trigger}
        type="button"
        className="tb-btn dropdown-trigger"
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={title}
        disabled={disabled}
        onClick={() => {
          setOpen((value) => !value);
          setActive(-1);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            if (!open) {
              setOpen(true);
              const first = enabledIndexes[0];
              if (first !== undefined) {
                setActive(first);
                setPendingFocus(first);
              }
            } else move(1, true);
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            if (!open) {
              setOpen(true);
              const last = enabledIndexes[enabledIndexes.length - 1];
              if (last !== undefined) {
                setActive(last);
                setPendingFocus(last);
              }
            } else move(-1, true);
          }
        }}
      >
        {label}
        {showChevron && <ChevronDownIcon className="tb-chevron" />}
      </button>

      {open && (
        <div
          id={menuId}
          className={`menu ${align === "right" ? "menu-right" : ""}`}
          role="menu"
          aria-label={ariaLabel}
          style={menuWidth ? { width: menuWidth } : undefined}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              close(true);
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              move(1, true);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              move(-1, true);
            } else if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              const focusedIndex =
                document.activeElement instanceof HTMLElement &&
                document.activeElement.dataset.menuIndex !== undefined
                  ? Number(document.activeElement.dataset.menuIndex)
                  : active;
              const item = items[focusedIndex];
              if (item && !item.disabled && !item.separator) {
                item.onSelect?.();
                close(true);
              }
            } else if (event.key === "Tab") {
              close();
            }
          }}
        >
          {items.map((item, index) =>
            item.separator ? (
              <div key={item.key} className="menu-sep" role="separator" />
            ) : (
              <button
                key={item.key}
                type="button"
                data-menu-index={index}
                role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
                aria-checked={item.checked === undefined ? undefined : item.checked}
                className={`menu-item ${item.danger ? "menu-danger" : ""} ${
                  active === index ? "is-active" : ""
                }`}
                aria-disabled={item.disabled || undefined}
                disabled={item.disabled}
                onFocus={() => setActive(index)}
                onClick={() => {
                  if (item.disabled) return;
                  item.onSelect?.();
                  close(true);
                }}
              >
                <span className="menu-check" aria-hidden="true">
                  {item.checked ? "✓" : ""}
                </span>
                <span className="menu-label">{item.label}</span>
                {typeof item.count === "number" && (
                  <span className="menu-count tnum">{item.count}</span>
                )}
                {item.accelerator && (
                  <span className="menu-accel">{item.accelerator}</span>
                )}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
