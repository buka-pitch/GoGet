import type { DownloadStatus } from "../types";

const LABELS: Record<DownloadStatus, string> = {
  queued: "Queued",
  probing: "Probing",
  downloading: "Downloading",
  paused: "Paused",
  retrying: "Retrying",
  completed: "Completed",
  failed: "Failed",
};

export default function StatusPill({ status }: { status: DownloadStatus }) {
  return (
    <span className={`pill pill-${status}`}>
      <span className="pill-dot" />
      {LABELS[status]}
    </span>
  );
}
