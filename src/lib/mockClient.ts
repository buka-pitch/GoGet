import type {
  Chunk,
  DownloadRecord,
  DownloadStatus,
  EngineStats,
  ProbeInfo,
  ProgressPayload,
} from "../types";
import type { DownloadClient, ProgressListener } from "./client";

const MIN_STEAL = 1.2 * 1024 * 1024;
const MAX_CHUNKS = 128;
const TICK_MS = 400;
const NOMINAL_WORKERS = 16;

type Sim = {
  record: DownloadRecord;
  chunks: Chunk[];
  timer: number | null;
  paused: boolean;
  cancelled: boolean;
  speed: number;
  retryUntil: number;
};

const seeds: Array<{
  url: string;
  name: string;
  size: number;
  contentType: string;
  status: DownloadStatus;
}> = [
  {
    url: "https://cdn.example.com/ubuntu-24.04.1-desktop-amd64.iso",
    name: "ubuntu-24.04.1-desktop-amd64.iso",
    size: 5_368_709_120,
    contentType: "application/x-iso9660-image",
    status: "downloading",
  },
  {
    url: "https://releases.example.org/godot/Godot_v4.3-stable_linux.x86_64.zip",
    name: "Godot_v4.3-stable_linux.x86_64.zip",
    size: 118_111_232,
    contentType: "application/zip",
    status: "completed",
  },
];

function planChunks(total: number, threads: number): Chunk[] {
  const count = Math.max(1, Math.min(threads, Math.floor(total / (256 * 1024)) || 1));
  if (count === 1) return [{ id: 0, start: 0, end: total, current: 0 }];
  const base = Math.floor(total / count);
  const chunks: Chunk[] = [];
  let start = 0;
  for (let i = 0; i < count; i++) {
    const end = i + 1 === count ? total : start + base;
    chunks.push({ id: i, start, end, current: start });
    start = end;
  }
  return chunks;
}

function randId(): string {
  return `demo-${Math.random().toString(36).slice(2, 10)}`;
}

function downloadedOf(chunks: Chunk[]): number {
  return chunks.reduce((acc, c) => acc + (c.current - c.start), 0);
}

class MockEngine implements DownloadClient {
  readonly mode = "preview" as const;
  private sims = new Map<string, Sim>();
  private listeners = new Set<ProgressListener>();
  private order: string[] = [];

  constructor() {
    for (const seed of seeds) {
      const id = randId();
      const chunks = planChunks(seed.size, NOMINAL_WORKERS);
      const isDone = seed.status === "completed";
      const progress = isDone ? 1 : 0.342;
      chunks.forEach((c) => {
        c.current = c.start + Math.floor((c.end - c.start) * progress);
      });
      const downloaded = downloadedOf(chunks);
      const record: DownloadRecord = {
        id,
        url: seed.url,
        savePath: `/home/you/Downloads/${seed.name}`,
        fileName: seed.name,
        host: new URL(seed.url).host,
        totalBytes: seed.size,
        downloadedBytes: downloaded,
        status: seed.status,
        threads: NOMINAL_WORKERS,
        supportsRanges: true,
        speedBytesPerSec: 0,
        etaSeconds: null,
        chunks,
        contentType: seed.contentType,
        createdAt: Date.now() - (isDone ? 86_400_000 : 42_000),
        completedAt: isDone ? Date.now() - 86_300_000 : null,
        elapsedSeconds: isDone ? 74 : 42,
        attempts: 0,
        error: null,
      };
      this.sims.set(id, {
        record,
        chunks,
        timer: null,
        paused: false,
        cancelled: false,
        speed: 0,
        retryUntil: 0,
      });
      this.order.push(id);
      if (!isDone) this.startLoop(id);
    }
  }

  private startLoop(id: string) {
    const sim = this.sims.get(id);
    if (!sim || sim.timer !== null) return;
    sim.timer = window.setInterval(() => this.tick(id), TICK_MS);
  }

  private stopLoop(id: string) {
    const sim = this.sims.get(id);
    if (sim?.timer != null) {
      window.clearInterval(sim.timer);
      sim.timer = null;
    }
  }

  private tick(id: string) {
    const sim = this.sims.get(id);
    if (!sim || sim.paused || sim.cancelled) return;
    if (sim.record.status !== "downloading" && sim.record.status !== "retrying") return;

    if (Date.now() < sim.retryUntil) {
      sim.record.status = "retrying";
      sim.speed = 0;
      this.emit(id);
      return;
    }

    const active = sim.chunks.filter((c) => c.current < c.end);
    if (active.length === 0) {
      this.complete(id);
      return;
    }

    const nominal = 92 * 1024 * 1024;
    const jitter = 0.55 + Math.random() * 0.95;
    const touched = Math.min(active.length, Math.max(3, Math.round(active.length * 0.55)));
    let moved = 0;

    for (let i = 0; i < touched; i++) {
      const target = active[Math.floor(Math.random() * active.length)];
      const remaining = target.end - target.current;
      if (remaining <= 0) continue;
      const share = Math.floor((nominal * jitter * (TICK_MS / 1000)) / touched);
      const step = Math.min(remaining, Math.max(96 * 1024, share));
      target.current += step;
      moved += step;
    }

    if (Math.random() < 0.04 && sim.chunks.length < MAX_CHUNKS) {
      let best: Chunk | null = null;
      for (const c of sim.chunks) {
        const remaining = c.end - c.current;
        if (remaining > MIN_STEAL && (!best || remaining > best.end - best.current)) best = c;
      }
      if (best) {
        const mid = best.current + Math.floor((best.end - best.current) / 2);
        sim.chunks.push({
          id: Math.max(...sim.chunks.map((c) => c.id)) + 1,
          start: mid,
          end: best.end,
          current: mid,
        });
        best.end = mid;
      }
    }

    sim.record.elapsedSeconds += TICK_MS / 1000;
    sim.speed = moved / (TICK_MS / 1000);
    sim.record.downloadedBytes = downloadedOf(sim.chunks);

    if (Math.random() < 0.012) {
      sim.retryUntil = Date.now() + 1500 + Math.random() * 2500;
    }

    sim.record.status = "downloading";
    this.emit(id);
  }

  private complete(id: string) {
    const sim = this.sims.get(id);
    if (!sim) return;
    sim.chunks.forEach((c) => (c.current = c.end));
    sim.record.downloadedBytes = sim.record.totalBytes;
    sim.record.completedAt = Date.now();
    sim.record.status = "completed";
    sim.record.etaSeconds = null;
    sim.speed = 0;
    this.stopLoop(id);
    this.emit(id);
  }

  private payload(sim: Sim): ProgressPayload {
    const downloaded = downloadedOf(sim.chunks);
    const remaining = sim.record.totalBytes - downloaded;
    const speed = sim.record.status === "downloading" ? Math.round(sim.speed) : 0;
    return {
      downloadId: sim.record.id,
      totalBytes: sim.record.totalBytes,
      downloadedBytes: downloaded,
      speedBytesPerSec: speed,
      percentage: sim.record.totalBytes ? (downloaded / sim.record.totalBytes) * 100 : 0,
      status: sim.record.status,
      etaSeconds: speed > 4096 && remaining > 0 ? Math.round(remaining / speed) : null,
      activeChunks: sim.chunks.filter((c) => c.current < c.end).length,
      elapsedSeconds: Math.round(sim.record.elapsedSeconds),
      chunks: sim.chunks.map((c) => ({ ...c })),
      error: sim.record.error,
    };
  }

  private emit(id: string) {
    const sim = this.sims.get(id);
    if (!sim) return;
    const payload = this.payload(sim);
    sim.record.downloadedBytes = payload.downloadedBytes;
    sim.record.speedBytesPerSec = payload.speedBytesPerSec;
    sim.record.etaSeconds = payload.etaSeconds;
    sim.record.chunks = payload.chunks;
    for (const fn of this.listeners) fn(payload);
  }

  private cloneRecord(sim: Sim): DownloadRecord {
    return {
      ...sim.record,
      chunks: sim.chunks.map((c) => ({ ...c })),
      downloadedBytes: downloadedOf(sim.chunks),
    };
  }

  async list(): Promise<DownloadRecord[]> {
    return this.order
      .map((id) => this.sims.get(id))
      .filter((s): s is Sim => Boolean(s))
      .map((s) => this.cloneRecord(s))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async probe(url: string): Promise<ProbeInfo> {
    await new Promise((r) => setTimeout(r, 420));
    let host = "unknown";
    let fileName = "download.bin";
    const parsed = new URL(url);
    host = parsed.host;
    const seg = parsed.pathname.split("/").filter(Boolean).pop();
    if (seg) fileName = decodeURIComponent(seg);
    const size = 480 * 1024 * 1024 + Math.floor(Math.random() * 2_400 * 1024 * 1024);
    return {
      url,
      finalUrl: url,
      fileName,
      host,
      totalBytes: size,
      supportsRanges: true,
      contentType: "application/octet-stream",
    };
  }

  async start(url: string, savePath: string, threads: number): Promise<DownloadRecord> {
    const probe = await this.probe(url);
    const id = randId();
    const chunks = planChunks(probe.totalBytes, threads);
    const directory = savePath.replace(/[/\\]+$/, "");
    const record: DownloadRecord = {
      id,
      url,
      savePath: `${directory}/${probe.fileName}`,
      fileName: probe.fileName,
      host: probe.host,
      totalBytes: probe.totalBytes,
      downloadedBytes: 0,
      status: "downloading",
      threads,
      supportsRanges: true,
      speedBytesPerSec: 0,
      etaSeconds: null,
      chunks,
      contentType: probe.contentType,
      createdAt: Date.now(),
      completedAt: null,
      elapsedSeconds: 0,
      attempts: 0,
      error: null,
    };
    this.sims.set(id, {
      record,
      chunks,
      timer: null,
      paused: false,
      cancelled: false,
      speed: 0,
      retryUntil: 0,
    });
    this.order.unshift(id);
    this.startLoop(id);
    this.emit(id);
    return this.cloneRecord(this.sims.get(id)!);
  }

  async pause(id: string): Promise<DownloadRecord> {
    const sim = this.require(id);
    sim.paused = true;
    sim.speed = 0;
    sim.record.status = "paused";
    sim.record.etaSeconds = null;
    this.stopLoop(id);
    this.emit(id);
    return this.cloneRecord(sim);
  }

  async resume(id: string): Promise<DownloadRecord> {
    const sim = this.require(id);
    sim.paused = false;
    sim.cancelled = false;
    sim.record.status = "downloading";
    sim.record.error = null;
    this.startLoop(id);
    this.emit(id);
    return this.cloneRecord(sim);
  }

  async cancel(id: string): Promise<DownloadRecord> {
    const sim = this.require(id);
    sim.cancelled = true;
    sim.paused = true;
    sim.speed = 0;
    sim.record.status = "paused";
    this.stopLoop(id);
    this.emit(id);
    return this.cloneRecord(sim);
  }

  async remove(id: string): Promise<void> {
    this.stopLoop(id);
    this.sims.delete(id);
    this.order = this.order.filter((x) => x !== id);
  }

  async openFolder(): Promise<void> {
    // The browser preview has no filesystem access.
  }

  async defaultDir(): Promise<string> {
    return "/home/you/Downloads";
  }

  async stats(): Promise<EngineStats> {
    const records = await this.list();
    return {
      activeDownloads: records.filter((r) =>
        ["queued", "probing", "downloading", "retrying"].includes(r.status),
      ).length,
      totalDownloads: records.length,
      totalSpeedBytesPerSec: records.reduce((a, r) => a + r.speedBytesPerSec, 0),
    };
  }

  subscribe(listener: ProgressListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private require(id: string): Sim {
    const sim = this.sims.get(id);
    if (!sim) throw new Error("Download not found.");
    return sim;
  }
}

export function createMockClient(): DownloadClient {
  return new MockEngine();
}
