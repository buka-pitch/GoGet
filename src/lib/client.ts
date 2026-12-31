import type { DownloadRecord, DhtStatus, EngineStats, ProbeInfo, ProgressPayload } from "../types";

export type ProgressListener = (payload: ProgressPayload) => void;
export interface TorrentDetails { files: Array<{ index: number; path: string; size: number; downloaded: number; selected: boolean }>; trackers: string[]; seeders: number | null; peers: number | null; uploadedBytes: number; }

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
  dhtStatus(): Promise<DhtStatus>;
  setGlobalTorrentLimits(downloadBps: number | null, uploadBps: number | null): Promise<void>;
  torrentDetails(id: string): Promise<TorrentDetails>;
  setTorrentFiles(id: string, fileIndices: number[]): Promise<void>;
  forceRecheck(id: string): Promise<void>;
  openTorrentFile(id: string, index: number, reveal: boolean): Promise<void>;
  getSettings(): Promise<Record<string, string>>;
  setSetting(key: string, value: string): Promise<void>;
  getAutostart(): Promise<boolean>;
  setAutostart(enable: boolean): Promise<void>;
  setHttpLimit(capBps: number): Promise<void>;
  bridgeStatus(): Promise<boolean>;
  bridgeToken(): Promise<string>;
  readTorrentFile(path: string): Promise<number[]>;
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
    dhtStatus: () => invoke<DhtStatus>("get_dht_status"),
    setGlobalTorrentLimits: (downloadBps, uploadBps) => invoke<void>("set_global_torrent_limits", { downloadBps, uploadBps }),
    torrentDetails: (id) => invoke<TorrentDetails>("get_torrent_details", { id }),
    setTorrentFiles: (id, fileIndices) => invoke<void>("set_torrent_files", { id, fileIndices }),
    forceRecheck: (id) => invoke<void>("force_recheck_torrent", { id }),
    openTorrentFile: (id, index, reveal) => invoke<void>("open_torrent_file", { id, index, reveal }),
    getSettings: () => invoke<Record<string, string>>("get_settings"),
    setSetting: (key, value) => invoke<void>("set_setting", { key, value }),
    getAutostart: () => invoke<boolean>("get_autostart"),
    setAutostart: (enable) => invoke<void>("set_autostart", { enable }),
    setHttpLimit: (capBps) => invoke<void>("set_http_limit", { capBps }),
    bridgeStatus: () => invoke<boolean>("bridge_status"),
    bridgeToken: () => invoke<string>("bridge_token"),
    readTorrentFile: (path) => invoke<number[]>("read_torrent_file", { path }),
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
