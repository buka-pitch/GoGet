import type { SpeedHistory } from "../hooks/useEngine";
import type { DownloadRecord, DownloadStatus } from "../types";

/** Statuses that move bytes right now. */
export const RUNNING_STATUSES: readonly DownloadStatus[] = [
  "downloading",
  "retrying",
];

export function isRunning(status: DownloadStatus): boolean {
  return status === "downloading" || status === "retrying";
}

/** Busy connections for one record: active chunks, or its thread count while running without chunk data. */
export function activeConnectionsOf(record: DownloadRecord): number {
  if (!isRunning(record.status)) return 0;
  if (record.chunks.length === 0) return record.threads;
  let active = 0;
  for (const chunk of record.chunks) {
    if (chunk.current < chunk.end) active += 1;
  }
  return active;
}

export interface NetworkActivity {
  /** Aggregate throughput right now, in bytes per second. */
  speed: number;
  /** Peak of the aggregate history window, or null while nothing has been measured. */
  peak: number | null;
  activeTransfers: number;
  connections: number;
  /** Bytes already downloaded across the whole library. */
  downloadedBytes: number;
  /** Aggregate throughput history, oldest first, at most 60 one-second samples. */
  series: number[];
}

const SERIES_POINTS = 60;

/**
 * Aggregates the per-download 1 Hz speed history into one waveform series.
 * Series are zipped from the tail so downloads that started at different
 * moments align on "now".
 */
export function deriveNetworkActivity(
  records: readonly DownloadRecord[],
  speedHistory: SpeedHistory,
): NetworkActivity {
  let speed = 0;
  let activeTransfers = 0;
  let connections = 0;
  let downloadedBytes = 0;

  for (const record of records) {
    if (Number.isFinite(record.downloadedBytes)) {
      downloadedBytes += Math.max(0, record.downloadedBytes);
    }
    if (!isRunning(record.status)) continue;
    activeTransfers += 1;
    if (Number.isFinite(record.speedBytesPerSec)) {
      speed += Math.max(0, record.speedBytesPerSec);
    }
    connections += activeConnectionsOf(record);
  }

  let length = 0;
  for (const id in speedHistory) {
    length = Math.max(length, speedHistory[id]?.length ?? 0);
  }
  length = Math.min(length, SERIES_POINTS);
  const series = new Array<number>(length).fill(0);
  for (const id in speedHistory) {
    const values = speedHistory[id];
    if (!values) continue;
    const count = Math.min(values.length, length);
    const offset = length - count;
    for (let i = 0; i < count; i += 1) {
      const value = values[values.length - count + i];
      if (Number.isFinite(value) && value > 0) series[offset + i] += value;
    }
  }

  let peak = 0;
  for (const value of series) {
    if (value > peak) peak = value;
  }

  return {
    speed,
    peak: peak > 0 ? peak : null,
    activeTransfers,
    connections,
    downloadedBytes,
    series,
  };
}
