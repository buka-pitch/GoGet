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

export interface EngineStats {
  activeDownloads: number;
  totalDownloads: number;
  totalSpeedBytesPerSec: number;
}

export const ACTIVE_STATUSES: DownloadStatus[] = [
  "queued",
  "probing",
  "downloading",
  "retrying",
];
