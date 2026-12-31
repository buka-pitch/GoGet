import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clientPromise, type DownloadClient } from "../lib/client";
import type { DhtStatus, DownloadRecord, ProgressPayload } from "../types";

const HISTORY_POINTS = 60;

export interface SpeedHistory {
  [downloadId: string]: number[];
}

export type Notice = {
  id: number;
  kind: "error" | "success";
  message: string;
  onRetry?: () => void;
};

let noticeSeq = 0;

/**
 * Engine state. Progress events are coalesced into at most one paint per
 * animation frame, and the sparkline history is sampled at 1 Hz so telemetry
 * never causes layout or text churn. There is no stats poll.
 */
export function useEngine() {
  const [client, setClient] = useState<DownloadClient | null>(null);
  const [records, setRecords] = useState<Record<string, DownloadRecord>>({});
  const [speedHistory, setSpeedHistory] = useState<SpeedHistory>({});
  const [loading, setLoading] = useState(true);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [dhtStatus, setDhtStatus] = useState<DhtStatus>({ enabled: false, state: "idle", nodes: 0 });
  const clientRef = useRef<DownloadClient | null>(null);

  const notify = useCallback((message: string, onRetry?: () => void) => {
    const id = ++noticeSeq;
    setNotices((prev) => [
      ...prev.slice(-1),
      { id, kind: "error", message, onRetry },
    ]);
    window.setTimeout(() => {
      setNotices((prev) => prev.filter((n) => n.id !== id));
    }, 6000);
  }, []);

  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    let frame: number | null = null;
    let dhtTimer: number | undefined;
    const pending = new Map<string, ProgressPayload>();
    const lastSample = new Map<string, number>();

    const flush = () => {
      frame = null;
      if (pending.size === 0) return;
      const batch = [...pending.entries()];
      pending.clear();

      setRecords((prev) => {
        let next = prev;
        for (const [, payload] of batch) next = applyProgress(next, payload);
        return next;
      });

      const now = Date.now();
      setSpeedHistory((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const [id, payload] of batch) {
          const last = lastSample.get(id) ?? 0;
          if (now - last < 1000) continue;
          lastSample.set(id, now);
          const running =
            payload.status === "downloading" || payload.status === "retrying";
          const series = [...(next[id] ?? []), running ? payload.speedBytesPerSec : 0];
          if (series.length > HISTORY_POINTS) {
            series.splice(0, series.length - HISTORY_POINTS);
          }
          next[id] = series;
          changed = true;
        }
        return changed ? next : prev;
      });
    };

    void clientPromise.then((resolved) => {
      if (disposed) return;
      clientRef.current = resolved;
      setClient(resolved);
      const pollDht = () => { void resolved.dhtStatus().then((status) => { if (!disposed) setDhtStatus(status); }).catch(() => {}); };
      pollDht();
      dhtTimer = window.setInterval(pollDht, 3000);

      void resolved
        .list()
        .then((list) => {
          if (disposed) return;
          const map: Record<string, DownloadRecord> = {};
          for (const record of list) map[record.id] = record;
          setRecords(map);
          setEngineError(null);
        })
        .catch((err: unknown) => {
          setEngineError(String(err instanceof Error ? err.message : err));
        })
        .finally(() => {
          if (!disposed) setLoading(false);
        });

      unsubscribe = resolved.subscribe((payload) => {
        if (disposed) return;
        pending.set(payload.downloadId, payload);
        if (frame === null) frame = window.requestAnimationFrame(flush);
      });
    });

    return () => {
      disposed = true;
      unsubscribe?.();
      if (dhtTimer !== undefined) window.clearInterval(dhtTimer);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, []);

  const upsert = useCallback((record: DownloadRecord) => {
    setRecords((prev) => {
      const existing = prev[record.id];
      if (!existing) return { ...prev, [record.id]: record };
      return { ...prev, [record.id]: { ...existing, ...record } };
    });
    setSpeedHistory((prev) => (prev[record.id] ? prev : { ...prev, [record.id]: [] }));
  }, []);

  const start = useCallback(
    async (url: string, savePath: string, threads: number) => {
      const active = clientRef.current;
      if (!active) throw new Error("Engine not ready yet.");
      const record = await active.start(url, savePath, threads);
      upsert(record);
      return record;
    },
    [upsert],
  );

  const probe = useCallback(async (url: string) => {
    const active = clientRef.current;
    if (!active) throw new Error("Engine not ready yet.");
    return active.probe(url);
  }, []);

  const pause = useCallback(
    async (id: string) => {
      const active = clientRef.current;
      if (!active) return;
      upsert(await active.pause(id));
    },
    [upsert],
  );

  const resume = useCallback(
    async (id: string) => {
      const active = clientRef.current;
      if (!active) return;
      upsert(await active.resume(id));
    },
    [upsert],
  );

  const cancel = useCallback(
    async (id: string) => {
      const active = clientRef.current;
      if (!active) return;
      upsert(await active.cancel(id));
    },
    [upsert],
  );

  const remove = useCallback(
    async (id: string, deleteFile = false) => {
      const active = clientRef.current;
      if (!active) return;
      await active.remove(id, deleteFile);
      setRecords((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setSpeedHistory((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    },
    [],
  );

  const openFolder = useCallback(
    async (id: string) => {
      const active = clientRef.current;
      if (!active) return;
      try {
        await active.openFolder(id);
      } catch (err) {
        notify(String(err instanceof Error ? err.message : err));
      }
    },
    [notify],
  );

  const openFile = useCallback(
    async (id: string) => {
      const active = clientRef.current;
      if (!active) return;
      try {
        await active.openFile(id);
      } catch (err) {
        notify(String(err instanceof Error ? err.message : err));
      }
    },
    [notify],
  );

  const fileExists = useCallback(async (id: string) => {
    const active = clientRef.current;
    if (!active) return false;
    try {
      return await active.fileExists(id);
    } catch {
      return false;
    }
  }, []);

  const defaultDir = useCallback(async () => {
    const active = clientRef.current;
    if (!active) return "";
    try {
      return await active.defaultDir();
    } catch {
      return "";
    }
  }, []);

  const torrentDetails = useCallback(async (id: string) => {
    const active = clientRef.current;
    if (!active) throw new Error("Engine not ready yet.");
    return active.torrentDetails(id);
  }, []);
  const setTorrentFiles = useCallback(async (id: string, fileIndices: number[]) => {
    const active = clientRef.current;
    if (!active) throw new Error("Engine not ready yet.");
    await active.setTorrentFiles(id, fileIndices);
  }, []);
  const forceRecheck = useCallback(async (id: string) => {
    const active = clientRef.current;
    if (!active) return;
    await active.forceRecheck(id);
  }, []);
  const setGlobalTorrentLimits = useCallback(async (downloadBps: number | null, uploadBps: number | null) => {
    const active = clientRef.current;
    if (!active) return;
    try { await active.setGlobalTorrentLimits(downloadBps, uploadBps); }
    catch (err) { notify(String(err instanceof Error ? err.message : err)); }
  }, [notify]);
  const openTorrentFile = useCallback(async (id: string, index: number, reveal: boolean) => {
    const active = clientRef.current;
    if (!active) return;
    try { await active.openTorrentFile(id, index, reveal); }
    catch (err) { notify(String(err instanceof Error ? err.message : err)); }
  }, [notify]);

  /** Stable Added newest-first. Status never influences position. */
  const ordered = useMemo(() => {
    return Object.values(records).sort((a, b) => {
      if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  }, [records]);

  return {
    client,
    mode: client?.mode ?? null,
    dhtStatus,
    loading,
    records: ordered,
    speedHistory,
    engineError,
    notices,
    start,
    probe,
    pause,
    resume,
    cancel,
    remove,
    openFolder,
    openFile,
    fileExists,
    defaultDir,
    torrentDetails,
    setTorrentFiles,
    forceRecheck,
    setGlobalTorrentLimits,
    openTorrentFile,
    dismissEngineError: () => setEngineError(null),
    dismissNotice: (id: number) => setNotices((prev) => prev.filter((n) => n.id !== id)),
    notify,
  };
}

function applyProgress(
  prev: Record<string, DownloadRecord>,
  payload: ProgressPayload,
): Record<string, DownloadRecord> {
  const existing = prev[payload.downloadId];
  if (!existing) return prev;
  return {
    ...prev,
    [payload.downloadId]: {
      ...existing,
      downloadedBytes: payload.downloadedBytes,
      totalBytes: payload.totalBytes,
      speedBytesPerSec: payload.speedBytesPerSec,
      status: payload.status,
      etaSeconds: payload.etaSeconds,
      chunks: payload.chunks,
      elapsedSeconds: payload.elapsedSeconds,
      error: payload.error,
      uploadedBytes: payload.uploadedBytes ?? existing.uploadedBytes,
      seeders: payload.seeders ?? existing.seeders,
      leechers: payload.leechers ?? existing.leechers,
      availability: payload.availability ?? existing.availability,
      completedAt:
        payload.status === "completed"
          ? existing.completedAt ?? Date.now()
          : existing.completedAt,
    },
  };
}
