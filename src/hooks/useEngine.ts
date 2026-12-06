import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clientPromise, type DownloadClient } from "../lib/client";
import type { DownloadRecord, EngineStats, ProgressPayload } from "../types";

const HISTORY_POINTS = 90;

export interface SpeedHistory {
  [downloadId: string]: number[];
}

export type Notice = { id: number; kind: "error" | "success"; message: string };

let noticeSeq = 0;

export function useEngine() {
  const [client, setClient] = useState<DownloadClient | null>(null);
  const [records, setRecords] = useState<Record<string, DownloadRecord>>({});
  const [speedHistory, setSpeedHistory] = useState<SpeedHistory>({});
  const [stats, setStats] = useState<EngineStats>({
    activeDownloads: 0,
    totalDownloads: 0,
    totalSpeedBytesPerSec: 0,
  });
  const [loading, setLoading] = useState(true);
  const [notices, setNotices] = useState<Notice[]>([]);
  const clientRef = useRef<DownloadClient | null>(null);

  const notify = useCallback((kind: Notice["kind"], message: string) => {
    const id = ++noticeSeq;
    setNotices((prev) => [...prev.slice(-2), { id, kind, message }]);
    window.setTimeout(() => {
      setNotices((prev) => prev.filter((n) => n.id !== id));
    }, kind === "error" ? 6000 : 3200);
  }, []);

  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;

    void clientPromise.then((resolved) => {
      if (disposed) return;
      clientRef.current = resolved;
      setClient(resolved);

      void resolved
        .list()
        .then((list) => {
          if (disposed) return;
          const map: Record<string, DownloadRecord> = {};
          for (const record of list) map[record.id] = record;
          setRecords(map);
          setSpeedHistory(() => {
            const initial: SpeedHistory = {};
            for (const record of list) {
              if (record.status === "downloading" && record.speedBytesPerSec > 0) {
                initial[record.id] = Array.from(
                  { length: 12 },
                  () => record.speedBytesPerSec * (0.75 + Math.random() * 0.4),
                );
              }
            }
            return initial;
          });
        })
        .catch((err: unknown) => notify("error", String(err)))
        .finally(() => {
          if (!disposed) setLoading(false);
        });

      void refreshStats();

      unsubscribe = resolved.subscribe((payload) => {
        if (disposed) return;
        setRecords((prev) => applyProgress(prev, payload));
        setSpeedHistory((prev) => {
          const series = [...(prev[payload.downloadId] ?? [])];
          series.push(payload.speedBytesPerSec);
          if (series.length > HISTORY_POINTS) series.splice(0, series.length - HISTORY_POINTS);
          return { ...prev, [payload.downloadId]: series };
        });
      });
    });

    return () => {
      disposed = true;
      unsubscribe?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshStats = useCallback(async () => {
    const active = clientRef.current;
    if (!active) return;
    try {
      setStats(await active.stats());
    } catch {
      /* stats are cosmetic; the poll below retries */
    }
  }, []);

  useEffect(() => {
    if (!client) return;
    const timer = window.setInterval(() => {
      void refreshStats();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [client, refreshStats]);

  const upsert = useCallback((record: DownloadRecord) => {
    setRecords((prev) => {
      const existing = prev[record.id];
      if (!existing) return { ...prev, [record.id]: record };
      return { ...prev, [record.id]: { ...existing, ...record } };
    });
    setSpeedHistory((prev) =>
      prev[record.id] ? prev : { ...prev, [record.id]: [] },
    );
  }, []);

  const start = useCallback(
    async (url: string, savePath: string, threads: number) => {
      const active = clientRef.current;
      if (!active) throw new Error("Engine not ready yet.");
      const record = await active.start(url, savePath, threads);
      upsert(record);
      notify("success", `Queued ${record.fileName}`);
      void refreshStats();
      return record;
    },
    [notify, refreshStats, upsert],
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
      const record = await active.pause(id);
      upsert(record);
      notify("success", `Paused ${record.fileName}`);
    },
    [notify, upsert],
  );

  const resume = useCallback(
    async (id: string) => {
      const active = clientRef.current;
      if (!active) return;
      const record = await active.resume(id);
      upsert(record);
      notify("success", `Resuming ${record.fileName}`);
    },
    [notify, upsert],
  );

  const cancel = useCallback(
    async (id: string) => {
      const active = clientRef.current;
      if (!active) return;
      const record = await active.cancel(id);
      upsert(record);
    },
    [upsert],
  );

  const remove = useCallback(
    async (id: string) => {
      const active = clientRef.current;
      if (!active) return;
      await active.remove(id);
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
      notify("success", "Removed from library");
    },
    [notify],
  );

  const openFolder = useCallback(
    async (id: string) => {
      const active = clientRef.current;
      if (!active) return;
      try {
        await active.openFolder(id);
      } catch (err) {
        notify("error", String(err));
      }
    },
    [notify],
  );

  const defaultDir = useCallback(async () => {
    const active = clientRef.current;
    if (!active) return "";
    try {
      return await active.defaultDir();
    } catch {
      return "";
    }
  }, []);

  const ordered = useMemo(() => {
    const list = Object.values(records);
    const weight: Record<string, number> = {
      downloading: 0,
      retrying: 1,
      queued: 2,
      probing: 3,
      paused: 4,
      failed: 5,
      completed: 6,
    };
    return list.sort((a, b) => {
      const diff = (weight[a.status] ?? 9) - (weight[b.status] ?? 9);
      if (diff !== 0) return diff;
      return b.createdAt - a.createdAt;
    });
  }, [records]);

  return {
    client,
    mode: client?.mode ?? null,
    loading,
    records: ordered,
    speedHistory,
    stats,
    notices,
    start,
    probe,
    pause,
    resume,
    cancel,
    remove,
    openFolder,
    defaultDir,
    dismissNotice: (id: number) => setNotices((prev) => prev.filter((n) => n.id !== id)),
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
      completedAt:
        payload.status === "completed"
          ? existing.completedAt ?? Date.now()
          : existing.completedAt,
    },
  };
}
