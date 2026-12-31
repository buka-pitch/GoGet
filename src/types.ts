export type DownloadStatus =
  | "queued"
  | "probing"
  | "downloading"
  | "paused"
  | "retrying"
  | "completed"
  | "failed";

export interface Chunk {
  id: number;
  start: number;
  end: number;
  current: number;
}

export interface DownloadRecord {
  id: string;
  kind?: "http" | "torrent";
  infoHash?: string | null;
  seeders?: number | null;
  leechers?: number | null;
  availability?: number | null;
  uploadedBytes?: number | null;
  verified?: boolean;
  sequential?: boolean;
  seedingEnabled?: boolean;
  viaBridge?: boolean;
  url: string;
  savePath: string;
  fileName: string;
  host: string;
  totalBytes: number;
  downloadedBytes: number;
  status: DownloadStatus;
  threads: number;
  supportsRanges: boolean;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  chunks: Chunk[];
  contentType: string | null;
  createdAt: number;
  completedAt: number | null;
  elapsedSeconds: number;
  attempts: number;
  error: string | null;
}

export interface ProgressPayload {
  downloadId: string;
  totalBytes: number;
  downloadedBytes: number;
  speedBytesPerSec: number;
  percentage: number;
  status: DownloadStatus;
  etaSeconds: number | null;
  activeChunks: number;
  elapsedSeconds: number;
  chunks: Chunk[];
  error: string | null;
  kind?: "http" | "torrent";
  seeders?: number | null;
  leechers?: number | null;
  availability?: number | null;
  uploadedBytes?: number | null;
}

export interface ProbeInfo {
  url: string;
  finalUrl: string;
  fileName: string;
  host: string;
  totalBytes: number;
  supportsRanges: boolean;
  contentType: string | null;
}

export interface AddTorrentInput {
  source: string;
  torrentBytes?: number[];
  savePath: string;
}

export interface EngineStats {
  activeDownloads: number;
  totalDownloads: number;
  totalSpeedBytesPerSec: number;
}

export interface DhtStatus { enabled: boolean; state: "idle" | "disabled" | "bootstrapping" | "ready"; nodes: number; }

export const ACTIVE_STATUSES: DownloadStatus[] = [
  "queued",
  "probing",
  "downloading",
  "retrying",
];

/** Unfinished includes failed and paused, so pausing never hides a row. */
export const UNFINISHED_STATUSES: DownloadStatus[] = [
  "queued",
  "probing",
  "downloading",
  "retrying",
  "paused",
  "failed",
];

export type Category = "all" | "unfinished" | "finished" | "failed";
export type SortKey = "added" | "name" | "size" | "status" | "seeders" | "leechers" | "availability" | "ratio";
export type Density = "default" | "compact" | "comfortable";
export type Appearance = "system" | "dark" | "light";
export type OptionalColumn = "host" | "added" | "completed";

export const CATEGORY_LABELS: Record<Category, string> = {
  all: "All downloads",
  unfinished: "Unfinished",
  finished: "Finished",
  failed: "Failed",
};

export const SORT_LABELS: Record<SortKey, string> = {
  added: "Added",
  name: "Name",
  size: "Size",
  status: "Status",
  seeders: "Seeds",
  leechers: "Peers",
  availability: "Availability",
  ratio: "Ratio",
};
