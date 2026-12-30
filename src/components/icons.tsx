interface IconProps {
  size?: number;
  className?: string;
}

const base = (size: number, className?: string) => ({
  width: size,
  height: size,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  className,
  "aria-hidden": true,
});

export function PlusIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M8 3.5v9M3.5 8h9" />
    </svg>
  );
}

export function PauseIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)} strokeWidth={2}>
      <path d="M5.5 3.5v9M10.5 3.5v9" />
    </svg>
  );
}

export function PlayIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M5 3.4 12.2 8 5 12.6Z" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function TrashIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M3 4.5h10M6.2 4.5V3h3.6v1.5M4.4 4.5l.6 8.1h6l.6-8.1M6.8 6.8v3.6M9.2 6.8v3.6" />
    </svg>
  );
}

export function FolderIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M2.2 4.2h4l1.2 1.4h6.4v6.6a.8.8 0 0 1-.8.8H3a.8.8 0 0 1-.8-.8Z" />
    </svg>
  );
}

export function FileIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M4 2.2h5.2L12 5v8.8H4Z" />
      <path d="M9 2.4V5.2h2.8" />
    </svg>
  );
}

export function SearchIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="7" cy="7" r="4.2" />
      <path d="m10.2 10.2 3 3" />
    </svg>
  );
}

export function ChevronDownIcon({ size = 12, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="m4 6 4 4 4-4" />
    </svg>
  );
}

export function ChevronLeftIcon({ size = 12, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="m10 4-4 4 4 4" />
    </svg>
  );
}

export function ChevronRightIcon({ size = 12, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="m6 4 4 4-4 4" />
    </svg>
  );
}

export function DotsIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)} fill="currentColor" stroke="none">
      <circle cx="3.4" cy="8" r="1.15" />
      <circle cx="8" cy="8" r="1.15" />
      <circle cx="12.6" cy="8" r="1.15" />
    </svg>
  );
}

export function CloseIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="m4 4 8 8M12 4l-8 8" />
    </svg>
  );
}

export function RetryIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M12.6 7.2a4.8 4.8 0 1 1-1.3-3.4" />
      <path d="M12.8 2.6v3.2H9.6" />
    </svg>
  );
}

export function ArrowDownIcon({ size = 12, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M8 3v10M4.2 9.2 8 13l3.8-3.8" />
    </svg>
  );
}

export function CopyIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="5.4" y="5.4" width="8.2" height="8.2" rx="1" />
      <path d="M10.6 5.2V3.4a1 1 0 0 0-1-1H3.4a1 1 0 0 0-1 1v6.2a1 1 0 0 0 1 1h1.8" />
    </svg>
  );
}

export function SlidersIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M3 4.5h10M3 8h10M3 11.5h10" />
      <circle cx="6" cy="4.5" r="1.4" fill="var(--surface-1)" />
      <circle cx="10" cy="8" r="1.4" fill="var(--surface-1)" />
      <circle cx="5" cy="11.5" r="1.4" fill="var(--surface-1)" />
    </svg>
  );
}

export function StopIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function SortIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M5 3.2v9.6M2.6 5.6 5 3.2l2.4 2.4M11 12.8V3.2M8.6 10.4 11 12.8l2.4-2.4" />
    </svg>
  );
}

export function InfoIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M8 7.2v4M8 4.9v.1" />
    </svg>
  );
}
