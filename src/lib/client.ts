import type { DownloadRecord, EngineStats, ProbeInfo, ProgressPayload } from "../types";

export type ProgressListener = (payload: ProgressPayload) => void;

export interface DownloadClient {
  readonly mode: "tauri" | "preview";
  list(): Promise<DownloadRecord[]>;
  probe(url: string): Promise<ProbeInfo>;
  start(url: string, savePath: string, threads: number): Promise<DownloadRecord>;
  addTorrent(source: string, savePath: string, torrentBytes?: number[]): Promise<DownloadRecord>;
  pause(id: string): Promise<DownloadRecord>;
  resume(id: string): Promise<DownloadRecord>;
  cancel(id: string): Promise<DownloadRecord>;
  remove(id: string, deleteFile?: boolean): Promise<void>;
  openFolder(id: string): Promise<void>;
  openFile(id: string): Promise<void>;
  fileExists(id: string): Promise<boolean>;
  defaultDir(): Promise<string>;
  stats(): Promise<EngineStats>;
  subscribe(listener: ProgressListener): () => void;
}

const isTauri = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function tauriClient(): Promise<DownloadClient> {
  const [{ invoke }, { listen }] = await Promise.all([
    import("@tauri-apps/api/core"),
    import("@tauri-apps/api/event"),
  ]);

  return {
    mode: "tauri",
    list: () => invoke<DownloadRecord[]>("get_downloads"),
    probe: (url) => invoke<ProbeInfo>("probe_url", { url }),
    start: (url, savePath, threads) =>
      invoke<DownloadRecord>("start_download", { url, savePath, threads }),
    addTorrent: (source, savePath, torrentBytes) =>
      invoke<DownloadRecord>("add_torrent", { source, savePath, torrentBytes }),
    pause: (id) => invoke<DownloadRecord>("pause_download", { id }),
    resume: (id) => invoke<DownloadRecord>("resume_download", { id }),
    cancel: (id) => invoke<DownloadRecord>("cancel_download", { id }),
    remove: (id, deleteFile = false) =>
      invoke<void>("remove_download", { id, deleteFile }),
    openFolder: (id) => invoke<void>("open_download_folder", { id }),
    openFile: (id) => invoke<void>("open_download_file", { id }),
    fileExists: (id) => invoke<boolean>("download_file_exists", { id }),
    defaultDir: () => invoke<string>("default_download_dir"),
    stats: () => invoke<EngineStats>("get_engine_stats"),
    subscribe: (listener) => {
      let unlisten: (() => void) | undefined;
      let disposed = false;
      void listen<ProgressPayload>("download-progress", (event) =>
        listener(event.payload),
      ).then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
      return () => {
        disposed = true;
        unlisten?.();
      };
    },
  };
}

export const clientPromise: Promise<DownloadClient> = isTauri()
  ? tauriClient()
  : import("./mockClient").then((m) => m.createMockClient());
