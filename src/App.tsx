import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import AboutDialog from "./components/AboutDialog";
import AddDialog from "./components/AddDialog";
import ContextMenu, { type ContextAction } from "./components/ContextMenu";
import DetailPane from "./components/DetailPane";
import DownloadRow from "./components/DownloadRow";
import ImportDialog from "./components/ImportDialog";
import NetworkHeader from "./components/NetworkHeader";
import RemoveDialog from "./components/RemoveDialog";
import SettingsDialog, { type AppSettings } from "./components/SettingsDialog";
import StatusBar from "./components/StatusBar";
import TableHeader from "./components/TableHeader";
import Toolbar from "./components/Toolbar";
import { useAppearance } from "./hooks/useAppearance";
import { useEngine } from "./hooks/useEngine";
import { useMediaQuery } from "./hooks/useMediaQuery";
import { usePersistentState } from "./hooks/usePersistentState";
import { useTelemetryTick } from "./hooks/useTelemetryTick";
import { buildColumns } from "./lib/columns";
import {
  ACTIVE_STATUSES,
  CATEGORY_LABELS,
  type Category,
  type Density,
  type DownloadRecord,
  type DownloadStatus,
  type OptionalColumn,
  type SortKey,
} from "./types";
import "./App.css";

const CATEGORY_ORDER: Category[] = ["all", "unfinished", "finished", "failed"];

const STATUS_LABEL: Record<DownloadStatus, string> = {
  queued: "Queued",
  probing: "Probing",
  downloading: "Downloading",
  paused: "Paused",
  retrying: "Retrying",
  completed: "Complete",
  failed: "Failed",
};

const STATUS_WEIGHT: Record<DownloadStatus, number> = {
  downloading: 0,
  retrying: 1,
  queued: 2,
  probing: 3,
  paused: 4,
  failed: 5,
  completed: 6,
};

const ROW_HEIGHTS: Record<Density, number> = {
  default: 30,
  compact: 26,
  comfortable: 34,
};

const DEFAULT_COLUMNS: Record<OptionalColumn, boolean> = {
  host: false,
  added: false,
  completed: false,
};

const isTauri = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function inCategory(record: DownloadRecord, category: Category): boolean {
  if (category === "all") return true;
  if (category === "unfinished") return record.status !== "completed";
  if (category === "finished") return record.status === "completed";
  return record.status === "failed";
}

function sortRecords(
  list: DownloadRecord[],
  key: SortKey,
  direction: "asc" | "desc",
): DownloadRecord[] {
  const sorted = [...list];
  const sign = direction === "asc" ? 1 : -1;
  sorted.sort((a, b) => {
    let diff = 0;
    if (key === "name") diff = a.fileName.localeCompare(b.fileName);
    else if (key === "size") diff = a.totalBytes - b.totalBytes;
    else if (key === "seeders") diff = (a.seeders ?? -1) - (b.seeders ?? -1);
    else if (key === "leechers") diff = (a.leechers ?? -1) - (b.leechers ?? -1);
    else if (key === "availability") diff = (a.availability ?? -1) - (b.availability ?? -1);
    else if (key === "ratio") diff = (a.totalBytes ? (a.uploadedBytes ?? 0) / a.totalBytes : -1) - (b.totalBytes ? (b.uploadedBytes ?? 0) / b.totalBytes : -1);
    else if (key === "status") diff = STATUS_WEIGHT[a.status] - STATUS_WEIGHT[b.status];
    else diff = a.createdAt - b.createdAt;

    if (diff !== 0) return diff * sign;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return sorted;
}

function rangeSelection(
  list: DownloadRecord[],
  from: number,
  to: number,
): Set<string> {
  const low = Math.min(from, to);
  const high = Math.max(from, to);
  return new Set(list.slice(low, high + 1).map((record) => record.id));
}

export default function App() {
  const engine = useEngine();
  const { appearance, setAppearance } = useAppearance();

  const [category, setCategory] = usePersistentState<Category>(
    "goget.category",
    "all",
  );
  const [sortKey, setSortKey] = usePersistentState<SortKey>("goget.sort", "added");
  const [sortDir, setSortDir] = usePersistentState<"asc" | "desc">(
    "goget.sortDir",
    "desc",
  );
  const [density, setDensity] = usePersistentState<Density>(
    "goget.density",
    "default",
  );
  const [optionalColumns, setOptionalColumns] = usePersistentState<
    Record<OptionalColumn, boolean>
  >("goget.columns", DEFAULT_COLUMNS);
  const [detailOpen, setDetailOpen] = usePersistentState<boolean>(
    "goget.detailOpen",
    true,
  );
  const [inspectorKeyboard, setInspectorKeyboard] = useState(false);

  const [search, setSearch] = useState("");
  const [pageSize, setPageSize] = usePersistentState<number>(
    "goget.pageSize",
    50,
  );
  const [torrentDownCap, setTorrentDownCap] = usePersistentState<number>("goget.torrentDownCap", 0);
  const [torrentUpCap, setTorrentUpCap] = usePersistentState<number>("goget.torrentUpCap", 0);
  const [rawPage, setRawPage] = useState(1);
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [focusId, setFocusId] = useState<string | null>(null);
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    id: string;
  } | null>(null);
  const [removeTargets, setRemoveTargets] = useState<DownloadRecord[] | null>(null);
  const [removeInitialDelete, setRemoveInitialDelete] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [addInitialUrl, setAddInitialUrl] = useState("");
  const [addInitialTorrent, setAddInitialTorrent] = useState<{ name: string; bytes: number[] } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [autostart, setAutostart] = useState(false);
  const [autostartError, setAutostartError] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [appSettings, setAppSettings] = useState<AppSettings>({
    defaultDir: "",
    defaultThreads: 16,
    maxConcurrent: 0,
    httpCapKbps: 0,
  });
  const [bridgeUp, setBridgeUp] = useState(false);
  const [dragging, setDragging] = useState(false);
  const autoQueuedRef = useRef<Set<string>>(new Set());
  const [aboutOpen, setAboutOpen] = useState(false);
  const [defaultDir, setDefaultDir] = useState("");
  const [flashIds, setFlashIds] = useState<Set<string>>(() => new Set());
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [torrentDetails, setTorrentDetails] = useState<import("./lib/client").TorrentDetails | null>(null);

  const tableRef = useRef<HTMLTableElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const emptyButtonRef = useRef<HTMLButtonElement>(null);
  const removeReturnFocus = useRef<HTMLElement | null>(null);

  const columnsHidden = useMediaQuery("(max-width: 1039px)");

  const hasRunning = engine.records.some(
    (record) => record.status === "downloading" || record.status === "retrying",
  );
  const tick = useTelemetryTick(hasRunning);

  useEffect(() => {
    const root = document.getElementById("root");
    if (root) root.dataset.density = density;
  }, [density]);

  useEffect(() => {
    if (!engine.client) return;
    void engine.defaultDir().then((dir) => {
      if (dir) setDefaultDir(dir);
    });
  }, [engine.client, engine.defaultDir]);

  useEffect(() => {
    if (!engine.client || engine.mode !== "tauri" || (torrentDownCap === 0 && torrentUpCap === 0)) return;
    void engine.setGlobalTorrentLimits(torrentDownCap > 0 ? torrentDownCap * 1024 : null, torrentUpCap > 0 ? torrentUpCap * 1024 : null);
  }, [engine.client, engine.mode, engine.setGlobalTorrentLimits, torrentDownCap, torrentUpCap]);

  useEffect(() => {
    if (!engine.client || engine.mode !== "tauri") return;
    void engine.getSettings().then((stored) => {
      setAppSettings({
        defaultDir: stored.default_dir ?? "",
        defaultThreads: Number(stored.default_threads) > 0 ? Number(stored.default_threads) : 16,
        maxConcurrent: Number(stored.max_concurrent) > 0 ? Number(stored.max_concurrent) : 0,
        httpCapKbps: Number(stored.http_cap_kbps) > 0 ? Number(stored.http_cap_kbps) : 0,
      });
    });
    void engine.getAutostart().then((enabled) => {
      setAutostart(enabled);
      setAutostartError(null);
    });
    void engine.bridgeStatus().then(setBridgeUp);
  }, [engine.client, engine.mode, engine.getSettings, engine.getAutostart, engine.bridgeStatus]);

  const handleToggleAutostart = useCallback(
    (enable: boolean) => {
      if (engine.mode !== "tauri") return;
      setAutostartError(null);
      void engine
        .setAutostart(enable)
        .then(() => setAutostart(enable))
        .catch((error: unknown) =>
          setAutostartError(String(error instanceof Error ? error.message : error)),
        );
    },
    [engine],
  );

  useEffect(() => {
    if (!engine.client || engine.mode !== "tauri") return;
    void engine.setHttpLimit(appSettings.httpCapKbps > 0 ? appSettings.httpCapKbps * 1024 : 0);
  }, [engine.client, engine.mode, engine.setHttpLimit, appSettings.httpCapKbps]);

  useEffect(() => {
    setBannerDismissed(false);
  }, [engine.engineError]);

  const counts = useMemo(() => {
    const result: Record<Category, number> = {
      all: engine.records.length,
      unfinished: 0,
      finished: 0,
      failed: 0,
    };
    for (const record of engine.records) {
      if (record.status !== "completed") result.unfinished += 1;
      if (record.status === "completed") result.finished += 1;
      if (record.status === "failed") result.failed += 1;
    }
    return result;
  }, [engine.records]);

  // Max-simultaneous enforcement: park the newest overflow in "queued" and
  // auto-resume the oldest parked download whenever a slot frees up.
  useEffect(() => {
    const max = appSettings.maxConcurrent;
    if (!engine.client || max <= 0) return;
    const active = engine.records
      .filter((record) => ACTIVE_STATUSES.includes(record.status) && record.status !== "queued")
      .sort((a, b) => a.createdAt - b.createdAt);
    if (active.length > max) {
      for (const record of active.slice(max)) {
        if (autoQueuedRef.current.has(record.id)) continue;
        autoQueuedRef.current.add(record.id);
        void engine.pause(record.id);
      }
      return;
    }
    const slots = max - active.length;
    if (slots <= 0) return;
    const parked = engine.records
      .filter((record) => record.status === "paused" && autoQueuedRef.current.has(record.id))
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(0, slots);
    for (const record of parked) {
      autoQueuedRef.current.delete(record.id);
      void engine.resume(record.id);
    }
  }, [engine.client, engine.records, engine.pause, engine.resume, appSettings.maxConcurrent]);

  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    const filtered = engine.records.filter((record) => {
      if (!inCategory(record, category)) return false;
      if (!query) return true;
      return (
        record.fileName.toLowerCase().includes(query) ||
        record.host.toLowerCase().includes(query)
      );
    });
    return sortRecords(filtered, sortKey, sortDir);
  }, [engine.records, category, search, sortKey, sortDir]);

  const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
  const page = Math.min(rawPage, pageCount);
  const pageStart = (page - 1) * pageSize;
  const pageRows = useMemo(
    () => visible.slice(pageStart, pageStart + pageSize),
    [visible, pageStart, pageSize],
  );

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [page, pageSize]);

  const visibleKey = visible.map((record) => record.id).join("\n");

  useEffect(() => {
    const ids = new Set(visibleKey ? visibleKey.split("\n") : []);
    setSelection((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (ids.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
    setFocusId((prev) =>
      prev && ids.has(prev) ? prev : (visible[0]?.id ?? null),
    );
    setAnchorId((prev) => (prev && ids.has(prev) ? prev : null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleKey]);

  const selectedRecords = useMemo(
    () => visible.filter((record) => selection.has(record.id)),
    [visible, selection],
  );

  const focusedRecord = useMemo(
    () => (focusId ? (visible.find((record) => record.id === focusId) ?? null) : null),
    [visible, focusId],
  );

  const inspectedRecords = useMemo(
    () => (selectedRecords.length > 0 ? selectedRecords : focusedRecord ? [focusedRecord] : []),
    [selectedRecords, focusedRecord],
  );

  const columns = useMemo(
    () =>
      buildColumns({
        optional: columnsHidden
          ? { host: false, added: false, completed: false }
          : optionalColumns,
        chunks: !columnsHidden,
      }),
    [columnsHidden, optionalColumns],
  );

  const rowHeight = ROW_HEIGHTS[density];

  const emptyMode = engine.loading
    ? "loading"
    : visible.length > 0
      ? null
      : engine.records.length === 0
        ? "library"
        : "filtered";

  useEffect(() => {
    if (emptyMode === "library" || emptyMode === "filtered") {
      const active = document.activeElement;
      const typing =
        active instanceof HTMLElement &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.isContentEditable);
      if (!typing) emptyButtonRef.current?.focus();
    }
  }, [emptyMode]);

  const openAdd = useCallback((initialUrl = "") => {
    setAddInitialUrl(initialUrl);
    setAddOpen(true);
  }, []);

  const focusSearch = useCallback(() => {
    window.setTimeout(() => {
      searchRef.current?.focus();
      searchRef.current?.select();
    }, 0);
  }, []);

  const changeSearch = useCallback(
    (next: string) => {
      setSearch(next);
      setRawPage(1);
    },
    [],
  );

  const changeCategory = useCallback(
    (next: Category) => {
      setCategory(next);
      setRawPage(1);
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    },
    [setCategory],
  );

  const goToPage = useCallback(
    (next: number) => {
      setRawPage(Math.min(Math.max(next, 1), pageCount));
    },
    [pageCount],
  );

  const changePageSize = useCallback(
    (next: number) => {
      setPageSize(next);
      setRawPage(1);
    },
    [setPageSize],
  );

  const openDetailFromKeyboard = useCallback(() => {
    setInspectorKeyboard(true);
    setDetailOpen(true);
  }, []);

  const closeDetail = useCallback(() => {
    setDetailOpen(false);
    if (inspectorKeyboard) {
      setInspectorKeyboard(false);
      tableRef.current?.focus({ preventScroll: true });
    }
  }, [inspectorKeyboard]);

  const toggleDetail = useCallback(() => {
    if (detailOpen) {
      closeDetail();
    } else {
      setInspectorKeyboard(false);
      setDetailOpen(true);
    }
  }, [detailOpen, closeDetail]);

  const loadTorrentDetails = useCallback((id: string) => {
    void engine.torrentDetails(id).then(setTorrentDetails).catch((error: unknown) => engine.notify(String(error instanceof Error ? error.message : error)));
  }, [engine.torrentDetails, engine.notify]);

  const setTorrentFiles = useCallback((id: string, indices: number[]) => {
    void engine.setTorrentFiles(id, indices).then(() => loadTorrentDetails(id)).catch((error: unknown) => engine.notify(String(error instanceof Error ? error.message : error)));
  }, [engine.setTorrentFiles, engine.notify, loadTorrentDetails]);

  const openAddFromClipboard = useCallback(async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (/^https?:\/\/\S+$/i.test(text)) openAdd(text);
      else engine.notify("The clipboard does not contain a download address.");
    } catch {
      engine.notify("Could not read the clipboard.");
    }
  }, [engine, openAdd]);

  const handlePickFolder = useCallback(async () => {
    if (engine.mode === "preview") {
      await new Promise((resolve) => window.setTimeout(resolve, 300));
      return null;
    }
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({ directory: true, multiple: false });
      return typeof selected === "string" ? selected : null;
    } catch {
      return null;
    }
  }, [engine.mode]);

  const effectiveDefaultDir = appSettings.defaultDir.trim() || defaultDir;

  const handleSaveSettings = useCallback(
    (next: AppSettings) => {
      setAppSettings(next);
      setSettingsOpen(false);
      if (engine.mode === "tauri") {
        void engine.saveSetting("default_dir", next.defaultDir);
        void engine.saveSetting("default_threads", String(next.defaultThreads));
        void engine.saveSetting("max_concurrent", String(next.maxConcurrent));
        void engine.saveSetting("http_cap_kbps", String(next.httpCapKbps));
      }
    },
    [engine],
  );

  const handleStart = useCallback(
    async (url: string, savePath: string, threads: number) => {
      const record = await engine.start(url, savePath, threads);
      setFlashIds((prev) => {
        const next = new Set(prev);
        next.add(record.id);
        return next;
      });
      window.setTimeout(() => {
        setFlashIds((prev) => {
          if (!prev.has(record.id)) return prev;
          const next = new Set(prev);
          next.delete(record.id);
          return next;
        });
      }, 200);
      return record;
    },
    [engine],
  );

  const handleAddTorrent = useCallback(
    async (source: string, savePath: string, torrentBytes?: number[]) => {
      const record = await engine.addTorrent(source, savePath, torrentBytes);
      setFlashIds((prev) => {
        const next = new Set(prev);
        next.add(record.id);
        return next;
      });
      window.setTimeout(() => {
        setFlashIds((prev) => {
          if (!prev.has(record.id)) return prev;
          const next = new Set(prev);
          next.delete(record.id);
          return next;
        });
      }, 200);
      return record;
    },
    [engine],
  );

  const handleImport = useCallback(
    async (urls: string[]) => {
      const dir = effectiveDefaultDir;
      let added = 0;
      for (const url of urls) {
        try {
          if (url.startsWith("magnet:")) {
            await handleAddTorrent(url, dir);
          } else {
            const info = await engine.probe(url);
            const name = info.fileName.trim();
            await handleStart(url, name ? `${dir}/${name}` : dir, appSettings.defaultThreads);
          }
          added += 1;
        } catch (err) {
          engine.notify(`${url} — ${String(err instanceof Error ? err.message : err)}`);
        }
      }
      if (added > 0) engine.notify(`Imported ${added} download${added === 1 ? "" : "s"}.`);
    },
    [engine, effectiveDefaultDir, handleAddTorrent, handleStart, appSettings.defaultThreads],
  );

  const handleDroppedTorrent = useCallback(
    async (path: string) => {
      try {
        const bytes = await engine.readTorrentFile(path);
        setAddInitialTorrent({ name: path.split(/[/\\]/).pop() ?? "torrent.torrent", bytes });
        setAddOpen(true);
      } catch (err) {
        engine.notify(String(err instanceof Error ? err.message : err));
      }
    },
    [engine],
  );

  useEffect(() => {
    if (engine.mode !== "tauri") return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          const payload = event.payload;
          if (payload.type === "enter") setDragging(true);
          else if (payload.type === "leave" || payload.type === "drop") setDragging(false);
          if (payload.type !== "drop") return;
          const torrentPath = payload.paths.find((path) =>
            path.toLowerCase().endsWith(".torrent"),
          );
          if (torrentPath) void handleDroppedTorrent(torrentPath);
          else if (payload.paths.length > 0) engine.notify("Only .torrent files can be dropped.");
        }),
      )
      .then((fn) => {
        if (disposed) fn?.();
        else unlisten = fn;
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [engine.mode, engine, handleDroppedTorrent]);

  const commandTargets = useCallback(() => {
    if (selectedRecords.length > 0) return selectedRecords;
    const focused = focusId
      ? engine.records.filter((record) => record.id === focusId)
      : [];
    return focused;
  }, [selectedRecords, focusId, engine.records]);

  const pauseSelected = useCallback(() => {
    for (const record of commandTargets()) {
      if (ACTIVE_STATUSES.includes(record.status)) void engine.pause(record.id);
    }
  }, [commandTargets, engine]);

  const resumeSelected = useCallback(() => {
    for (const record of commandTargets()) {
      if (record.status === "paused" || record.status === "failed") {
        void engine.resume(record.id);
      }
    }
  }, [commandTargets, engine]);

  const pauseAll = useCallback(() => {
    for (const record of engine.records) {
      if (ACTIVE_STATUSES.includes(record.status)) void engine.pause(record.id);
    }
  }, [engine]);

  const resumeAll = useCallback(() => {
    for (const record of engine.records) {
      if (record.status === "paused" || record.status === "failed") {
        autoQueuedRef.current.delete(record.id);
        void engine.resume(record.id);
      }
    }
  }, [engine]);

  const openFileSelected = useCallback(() => {
    const target = commandTargets().find((record) => record.status === "completed");
    if (target) void engine.openFile(target.id);
  }, [commandTargets, engine]);

  const openFolderSelected = useCallback(() => {
    const target = commandTargets()[0];
    if (target) void engine.openFolder(target.id);
  }, [commandTargets, engine]);

  const copyText = useCallback(
    async (text: string, label: string) => {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        engine.notify(`Could not copy the ${label.toLowerCase()}.`);
      }
    },
    [engine],
  );

  const handleCopyBridgeToken = useCallback(async () => {
    const token = await engine.bridgeToken();
    if (token) await copyText(token, "Pairing token");
  }, [engine, copyText]);

  const copySelected = useCallback(
    (kind: "url" | "path") => {
      const target = commandTargets()[0];
      if (!target) return;
      void copyText(
        kind === "url" ? target.url : target.savePath,
        kind === "url" ? "Address" : "Path",
      );
    },
    [commandTargets, copyText],
  );

  const doRemove = useCallback(
    async (records: DownloadRecord[], deleteFile: boolean) => {
      const ids = new Set(records.map((record) => record.id));
      await Promise.all(records.map((record) => engine.remove(record.id, deleteFile)));
      const firstIndex = visible.findIndex((record) => ids.has(record.id));
      const remaining = visible.filter((record) => !ids.has(record.id));
      const next =
        remaining[Math.min(Math.max(firstIndex, 0), remaining.length - 1)] ?? null;
      setSelection(new Set());
      setAnchorId(next?.id ?? null);
      setFocusId(next?.id ?? null);
      setContextMenu(null);
      setRemoveTargets(null);
    },
    [engine, visible],
  );

  const requestRemove = useCallback(
    async (
      records: DownloadRecord[],
      options: { confirm?: boolean; deleteFile?: boolean } = {},
    ) => {
      if (records.length === 0) return;
      let needsDialog = options.confirm ?? false;
      if (!needsDialog) {
        const exists = await Promise.all(
          records.map((record) => engine.fileExists(record.id)),
        );
        needsDialog = exists.some(Boolean);
      }
      if (!needsDialog) {
        await doRemove(records, false);
        return;
      }
      removeReturnFocus.current = document.activeElement as HTMLElement | null;
      setRemoveInitialDelete(options.deleteFile ?? false);
      setRemoveTargets(records);
    },
    [doRemove, engine],
  );

  const removeSelected = useCallback(() => {
    void requestRemove(commandTargets());
  }, [commandTargets, requestRemove]);

  const handleRowClick = useCallback(
    (event: ReactMouseEvent, id: string) => {
      tableRef.current?.focus({ preventScroll: true });
      const index = visible.findIndex((record) => record.id === id);
      if (index < 0) return;
      if (event.shiftKey && anchorId) {
        const anchorIndex = visible.findIndex((record) => record.id === anchorId);
        setSelection(
          rangeSelection(visible, anchorIndex >= 0 ? anchorIndex : index, index),
        );
      } else if (event.ctrlKey || event.metaKey) {
        setSelection((prev) => {
          const next = new Set(prev);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
        setAnchorId(id);
      } else {
        setSelection(new Set([id]));
        setAnchorId(id);
      }
      setFocusId(id);
    },
    [visible, anchorId],
  );

  const selectSingleForMenu = useCallback(
    (id: string) => {
      if (!selection.has(id)) {
        setSelection(new Set([id]));
        setAnchorId(id);
      }
      setFocusId(id);
    },
    [selection],
  );

  const handleRowDoubleClick = useCallback(
    (event: ReactMouseEvent, id: string) => {
      event.preventDefault();
      const record = engine.records.find((item) => item.id === id);
      if (!record) return;
      if (record.status === "completed") {
        void engine.openFile(id);
        return;
      }
      setInspectorKeyboard(false);
      setDetailOpen(true);
    },
    [engine],
  );

  const handleRowContextMenu = useCallback(
    (event: ReactMouseEvent, id: string) => {
      event.preventDefault();
      selectSingleForMenu(id);
      setContextMenu({ x: event.clientX, y: event.clientY, id });
    },
    [selectSingleForMenu],
  );

  const handleRowMenuButton = useCallback(
    (event: ReactMouseEvent, id: string) => {
      event.preventDefault();
      event.stopPropagation();
      selectSingleForMenu(id);
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
      setContextMenu({ x: rect.right - 220, y: rect.bottom + 2, id });
    },
    [selectSingleForMenu],
  );

  const moveFocus = useCallback(
    (index: number, extend: boolean) => {
      const record = visible[index];
      if (!record) return;
      const targetPage = Math.floor(index / pageSize) + 1;
      if (targetPage !== page) setRawPage(targetPage);
      setFocusId(record.id);
      if (extend) {
        const anchor =
          anchorId ??
          (focusId && visible.some((item) => item.id === focusId) ? focusId : record.id);
        if (!anchorId) setAnchorId(anchor);
        const anchorIndex = visible.findIndex((item) => item.id === anchor);
        setSelection(
          rangeSelection(visible, anchorIndex >= 0 ? anchorIndex : index, index),
        );
      }
      window.requestAnimationFrame(() => {
        document
          .getElementById(`dl-row-${record.id}`)
          ?.scrollIntoView({ block: "nearest" });
      });
    },
    [visible, anchorId, focusId, pageSize, page],
  );

  const selectAllVisible = useCallback(() => {
    setSelection(new Set(visible.map((record) => record.id)));
    if (visible[0]) {
      setAnchorId(visible[0].id);
      setFocusId(visible[0].id);
    }
  }, [visible]);

  const handleTableKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLTableElement>) => {
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key;
      const focusedIndex = focusId
        ? visible.findIndex((record) => record.id === focusId)
        : -1;
      const page = Math.max(1, Math.floor((scrollRef.current?.clientHeight ?? 400) / rowHeight) - 1);

      if (key === "ArrowDown" || key === "ArrowUp") {
        event.preventDefault();
        const delta = key === "ArrowDown" ? 1 : -1;
        const next =
          focusedIndex < 0
            ? delta > 0
              ? 0
              : visible.length - 1
            : Math.min(visible.length - 1, Math.max(0, focusedIndex + delta));
        moveFocus(next, event.shiftKey);
        return;
      }
      if (key === "Home" || key === "End") {
        event.preventDefault();
        moveFocus(key === "Home" ? 0 : visible.length - 1, event.shiftKey);
        return;
      }
      if (key === "PageDown" || key === "PageUp") {
        event.preventDefault();
        const delta = key === "PageDown" ? page : -page;
        const next = Math.min(
          visible.length - 1,
          Math.max(0, (focusedIndex < 0 ? 0 : focusedIndex) + delta),
        );
        moveFocus(next, event.shiftKey);
        return;
      }
      if (key === " " || key === "Spacebar") {
        event.preventDefault();
        if (focusId) {
          setSelection((prev) => {
            const next = new Set(prev);
            if (next.has(focusId)) next.delete(focusId);
            else next.add(focusId);
            return next;
          });
          setAnchorId(focusId);
        }
        return;
      }
      if (mod && key.toLowerCase() === "a") {
        event.preventDefault();
        selectAllVisible();
        return;
      }
      if (mod && event.shiftKey && key.toLowerCase() === "c") {
        event.preventDefault();
        copySelected("path");
        return;
      }
      if (mod && key.toLowerCase() === "c") {
        event.preventDefault();
        copySelected("url");
        return;
      }
      if (mod && key.toLowerCase() === "o") {
        event.preventDefault();
        openFolderSelected();
        return;
      }
      if (mod && event.shiftKey && key === "Delete") {
        event.preventDefault();
        void requestRemove(commandTargets(), { confirm: true, deleteFile: true });
        return;
      }
      if (key === "Delete") {
        event.preventDefault();
        removeSelected();
        return;
      }
      if (key === "Enter") {
        event.preventDefault();
        openDetailFromKeyboard();
        return;
      }
      if (key.toLowerCase() === "p" && !mod && !event.altKey) {
        event.preventDefault();
        pauseSelected();
        return;
      }
      if (key.toLowerCase() === "r" && !mod && !event.altKey) {
        event.preventDefault();
        resumeSelected();
        return;
      }
      if (key === "F10" && event.shiftKey) {
        event.preventDefault();
        openContextForFocus();
        return;
      }
      if (key === "ContextMenu") {
        event.preventDefault();
        openContextForFocus();
        return;
      }
    },
    [
      focusId,
      visible,
      rowHeight,
      moveFocus,
      selectAllVisible,
      copySelected,
      openFolderSelected,
      requestRemove,
      commandTargets,
      removeSelected,
      engine,
      openDetailFromKeyboard,
      pauseSelected,
      resumeSelected,
    ],
  );

  function openContextForFocus() {
    const target =
      selectedRecords[0] ??
      (focusId ? engine.records.find((record) => record.id === focusId) : null);
    if (!target) return;
    const row = document.getElementById(`dl-row-${target.id}`);
    if (!row) return;
    const rect = row.getBoundingClientRect();
    setContextMenu({ x: rect.left + 120, y: rect.bottom + 2, id: target.id });
  }

  const handleContextAction = useCallback(
    (action: ContextAction) => {
      if (!contextMenu) return;
      const contextRecord = engine.records.find(
        (record) => record.id === contextMenu.id,
      );
      if (!contextRecord) return;
      const targets =
        selection.has(contextMenu.id) && selectedRecords.length > 1
          ? selectedRecords
          : [contextRecord];

      switch (action) {
        case "open-file":
          void engine.openFile(contextRecord.id);
          break;
        case "open-folder":
          void engine.openFolder(contextRecord.id);
          break;
        case "pause":
          for (const record of targets) {
            if (ACTIVE_STATUSES.includes(record.status)) void engine.pause(record.id);
          }
          break;
        case "resume":
          for (const record of targets) {
            if (record.status === "paused") void engine.resume(record.id);
          }
          break;
        case "retry":
          for (const record of targets) {
            if (record.status === "failed") void engine.resume(record.id);
          }
          break;
        case "recheck":
          void engine.forceRecheck(contextRecord.id).catch((error: unknown) => engine.notify(String(error instanceof Error ? error.message : error)));
          break;
        case "copy-url":
          void copyText(contextRecord.url, "Address");
          break;
        case "copy-path":
          void copyText(contextRecord.savePath, "Path");
          break;
        case "details":
          setInspectorKeyboard(false);
          setDetailOpen(true);
          break;
        case "remove":
          void requestRemove(targets);
          break;
        case "remove-delete":
          void requestRemove(targets, { confirm: true, deleteFile: true });
          break;
      }
    },
    [
      contextMenu,
      engine,
      selection,
      selectedRecords,
      copyText,
      requestRemove,
      setDetailOpen,
    ],
  );

  const handleMenuAction = useCallback(
    (id: string) => {
      if (id === "new") openAdd();
      else if (id === "clipboard") void openAddFromClipboard();
      else if (id === "import") setImportOpen(true);
      else if (id === "exit") {
        void import("@tauri-apps/api/window").then(({ getCurrentWindow }) =>
          getCurrentWindow().close(),
        );
      } else if (id === "pause") pauseSelected();
      else if (id === "resume") resumeSelected();
      else if (id === "pause-all") pauseAll();
      else if (id === "resume-all") resumeAll();
      else if (id === "remove") removeSelected();
      else if (id === "open-file") openFileSelected();
      else if (id === "open-folder") openFolderSelected();
      else if (id === "copy-url") copySelected("url");
      else if (id === "copy-path") copySelected("path");
      else if (id === "details") toggleDetail();
      else if (id.startsWith("category:")) {
        const next = id.slice("category:".length);
        if (CATEGORY_ORDER.includes(next as Category)) {
          changeCategory(next as Category);
        }
      } else if (id === "categories") {
        const index = CATEGORY_ORDER.indexOf(category);
        changeCategory(CATEGORY_ORDER[(index + 1) % CATEGORY_ORDER.length]);
      } else if (id.startsWith("density:")) {
        setDensity(id.slice("density:".length) as Density);
      } else if (id.startsWith("appearance:")) {
        setAppearance(id.slice("appearance:".length) as "system" | "dark" | "light");
      } else if (id.startsWith("columns:")) {
        const column = id.slice("columns:".length) as OptionalColumn;
        if (column === "host" || column === "added" || column === "completed") {
          setOptionalColumns((prev) => ({ ...prev, [column]: !prev[column] }));
        }
      } else if (id === "focus-search") focusSearch();
      else if (id === "select-all") selectAllVisible();
      else if (id === "about") setAboutOpen(true);
      else if (id.startsWith("options:")) setSettingsOpen(true);
    },
    [
      openAdd,
      openAddFromClipboard,
      engine,
      pauseSelected,
      resumeSelected,
      pauseAll,
      resumeAll,
      removeSelected,
      openFileSelected,
      openFolderSelected,
      copySelected,
      toggleDetail,
      category,
      changeCategory,
      setDensity,
      setAppearance,
      setOptionalColumns,
      focusSearch,
      selectAllVisible,
    ],
  );

  const menuHandlerRef = useRef(handleMenuAction);
  menuHandlerRef.current = handleMenuAction;

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<string>("goget://menu", (event) => {
          menuHandlerRef.current(event.payload);
        }),
      )
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();

      if (mod && !event.shiftKey && key === "n") {
        event.preventDefault();
        openAdd();
      } else if (mod && event.shiftKey && key === "v") {
        event.preventDefault();
        void openAddFromClipboard();
      } else if (mod && !event.shiftKey && key === "f") {
        event.preventDefault();
        focusSearch();
      } else if (mod && !event.shiftKey && /^[1-4]$/.test(event.key)) {
        event.preventDefault();
        changeCategory(CATEGORY_ORDER[Number(event.key) - 1]);
      } else if (mod && !event.shiftKey && key === "i") {
        event.preventDefault();
        if (detailOpen) closeDetail();
        else openDetailFromKeyboard();
      } else if (mod && !event.shiftKey && key === "o") {
        event.preventDefault();
        openFolderSelected();
      } else if (!typing && !mod && event.key === "/") {
        event.preventDefault();
        focusSearch();
      } else if (
        event.key === "Escape" &&
        !addOpen &&
        !removeTargets &&
        !aboutOpen &&
        !contextMenu
      ) {
        if (detailOpen) closeDetail();
        else if (search) changeSearch("");
        else if (selection.size > 0) setSelection(new Set());
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    openAdd,
    openAddFromClipboard,
    focusSearch,
    changeCategory,
    detailOpen,
    closeDetail,
    openDetailFromKeyboard,
    openFolderSelected,
    addOpen,
    removeTargets,
    aboutOpen,
    contextMenu,
    search,
    changeSearch,
    selection.size,
  ]);

  // Status changes only, throttled to one announcement every 2 seconds.
  const statusRef = useRef(new Map<string, DownloadStatus>());
  const pendingAnnouncements = useRef<string[]>([]);
  const announceTimer = useRef<number | null>(null);
  const lastAnnouncement = useRef(0);

  // Toast when the browser extension hands a download to GoGet. Records
  // restored from a previous session are registered silently on first pass.
  const seenBridgeRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    for (const record of engine.records) {
      if (!record.viaBridge) continue;
      if (seenBridgeRef.current === null) {
        seenBridgeRef.current = new Set(engine.records.map((item) => item.id));
        return;
      }
      if (seenBridgeRef.current.has(record.id)) continue;
      seenBridgeRef.current.add(record.id);
      engine.notify(`${record.fileName} is downloading in GoGet — handed off from your browser.`);
    }
  }, [engine.records, engine.notify]);

  useEffect(() => {
    const messages: string[] = [];
    const present = new Set<string>();
    const newlyFailed: DownloadRecord[] = [];
    for (const record of engine.records) {
      present.add(record.id);
      const previous = statusRef.current.get(record.id);
      if (previous !== record.status) {
        if (previous !== undefined) {
          messages.push(`${record.fileName}: ${STATUS_LABEL[record.status]}`);
          if (record.status === "failed") newlyFailed.push(record);
        }
        statusRef.current.set(record.id, record.status);
      }
    }
    for (const id of [...statusRef.current.keys()]) {
      if (!present.has(id)) statusRef.current.delete(id);
    }
    for (const record of newlyFailed) {
      const retryId = record.id;
      engine.notify(
        `${record.fileName} failed${record.error ? `: ${record.error}` : "."}`,
        () => {
          void engine.resume(retryId);
        },
      );
    }
    if (messages.length === 0) return;

    pendingAnnouncements.current.push(...messages);
    const flush = () => {
      announceTimer.current = null;
      const batch = pendingAnnouncements.current.splice(0);
      if (batch.length === 0) return;
      lastAnnouncement.current = Date.now();
      setAnnouncement(batch.join(". "));
    };
    const now = Date.now();
    const elapsed = now - lastAnnouncement.current;
    if (elapsed >= 2000) flush();
    else if (announceTimer.current === null) {
      announceTimer.current = window.setTimeout(flush, 2000 - elapsed);
    }
  }, [engine.records, engine.notify, engine.resume]);

  useEffect(
    () => () => {
      if (announceTimer.current !== null) {
        window.clearTimeout(announceTimer.current);
      }
    },
    [],
  );

  const contextRecord = contextMenu
    ? (engine.records.find((record) => record.id === contextMenu.id) ?? null)
    : null;

  const showBanner = Boolean(engine.engineError) && !bannerDismissed;

  const addDialog = addOpen ? (
    <AddDialog
      defaultDir={effectiveDefaultDir}
      initialUrl={addInitialUrl}
      initialTorrent={addInitialTorrent}
      onProbe={engine.probe}
      onStart={handleStart}
      onAddTorrent={handleAddTorrent}
      onPause={engine.pause}
      onPickFolder={handlePickFolder}
      onClose={() => {
        setAddOpen(false);
        setAddInitialTorrent(null);
      }}
      returnFocus={addButtonRef}
    />
  ) : null;

  return (
    <>
      <NetworkHeader
        records={engine.records}
        speedHistory={engine.speedHistory}
        tick={tick}
        active={hasRunning}
      />

      <Toolbar
        search={search}
        onSearchChange={changeSearch}
        searchRef={searchRef}
        onAdd={() => openAdd()}
        addButtonRef={addButtonRef}
        onPause={pauseSelected}
        onResume={resumeSelected}
        onRemove={removeSelected}
        onOpenFolder={openFolderSelected}
        canPause={selectedRecords.some((record) =>
          ACTIVE_STATUSES.includes(record.status),
        )}
        canResume={selectedRecords.some(
          (record) => record.status === "paused" || record.status === "failed",
        )}
        canRemove={selectedRecords.length > 0}
        category={category}
        counts={counts}
        onCategory={changeCategory}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={(key) => {
          if (key === sortKey) {
            setSortDir((direction) => (direction === "desc" ? "asc" : "desc"));
          } else {
            setSortKey(key);
            setSortDir(key === "added" || key === "size" ? "desc" : "asc");
          }
        }}
        density={density}
        onDensity={setDensity}
        appearance={appearance}
        onAppearance={setAppearance}
        optionalColumns={optionalColumns}
        onToggleColumn={(column) =>
          setOptionalColumns((prev) => ({ ...prev, [column]: !prev[column] }))
        }
        detailOpen={detailOpen}
        onToggleDetails={toggleDetail}
      />

      {showBanner && (
        <div className="banner" role="alert">
          <span className="banner-text">{engine.engineError}</span>
          <button
            type="button"
            className="banner-close"
            aria-label="Dismiss error"
            onClick={() => setBannerDismissed(true)}
          >
            ×
          </button>
        </div>
      )}

      <div className="content">
        <div className="content-row">
          <div className="table-region">
            {emptyMode ? (
              <div className="empty-state">
                {emptyMode === "loading" ? (
                  <p className="empty-sub">Loading library…</p>
                ) : emptyMode === "library" ? (
                  <>
                    <h1 className="empty-title">No downloads yet</h1>
                    <p className="empty-sub">Paste a link or press Ctrl+N.</p>
                    <button
                      ref={emptyButtonRef}
                      type="button"
                      className="btn btn-primary empty-action"
                      onClick={() => openAdd()}
                    >
                      Add download
                    </button>
                  </>
                ) : (
                  <>
                    <h1 className="empty-title">
                      {search.trim()
                        ? "No downloads match your search."
                        : `Nothing in ${CATEGORY_LABELS[category]}.`}
                    </h1>
                    <button
                      ref={emptyButtonRef}
                      type="button"
                      className="link-button empty-action"
                      onClick={() => {
                        changeSearch("");
                        changeCategory("all");
                      }}
                    >
                      Show all downloads
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div ref={scrollRef} className="table-scroll">
                <table
                  ref={tableRef}
                  className={`queue ${visible.length >= 100 ? "is-large" : ""}`}
                  role="grid"
                  aria-label="Downloads"
                  aria-rowcount={visible.length + 1}
                  aria-multiselectable="true"
                  aria-activedescendant={focusId ? `dl-row-${focusId}` : undefined}
                  tabIndex={0}
                  onKeyDown={handleTableKeyDown}
                  onFocus={() => {
                    if (!focusId && visible[0]) setFocusId(visible[0].id);
                  }}
                >
                  <colgroup>
                    {columns.map((column) => (
                      <col
                        key={column.key}
                        className={`col-${column.key}`}
                        style={column.width ? { width: column.width } : undefined}
                      />
                    ))}
                  </colgroup>
                  <TableHeader
                    columns={columns}
                    sortKey={sortKey}
                    sortDir={sortDir}
                    onSort={(key) => {
                      if (key === sortKey) {
                        setSortDir((direction) =>
                          direction === "desc" ? "asc" : "desc",
                        );
                      } else {
                        setSortKey(key);
                        setSortDir(key === "added" || key === "size" ? "desc" : "asc");
                      }
                    }}
                  />
                  <tbody>
                    {pageRows.map((record, index) => (
                      <DownloadRow
                        key={record.id}
                        record={record}
                        columns={columns}
                        selected={selection.has(record.id)}
                        focused={focusId === record.id}
                        flash={flashIds.has(record.id)}
                        tick={tick}
                        rowIndex={pageStart + index}
                        onClick={handleRowClick}
                        onDoubleClick={handleRowDoubleClick}
                        onContextMenu={handleRowContextMenu}
                        onMenuButton={handleRowMenuButton}
                        onPause={(id) => void engine.pause(id)}
                        onResume={(id) => void engine.resume(id)}
                        onRetry={(id) => void engine.resume(id)}
                      />
                    ))}
                    <tr className="tail-row" aria-hidden="true">
                      <td colSpan={columns.length} />
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {detailOpen && (
            <DetailPane
              selected={inspectedRecords}
              history={engine.speedHistory[inspectedRecords[0]?.id ?? ""] ?? []}
              tick={tick}
              autoFocusClose={inspectorKeyboard}
              onClose={closeDetail}
              onOpenFile={(id) => void engine.openFile(id)}
              onOpenFolder={(id) => void engine.openFolder(id)}
              onCopy={(text, label) => void copyText(text, label)}
              torrentDetails={torrentDetails}
              onLoadTorrentDetails={loadTorrentDetails}
              onSetTorrentFiles={setTorrentFiles}
              onOpenTorrentFile={engine.openTorrentFile}
              onRecheck={(id) =>
                void engine.forceRecheck(id).catch((error: unknown) =>
                  engine.notify(String(error instanceof Error ? error.message : error)),
                )
              }
            />
          )}
        </div>
      </div>

      <StatusBar
        records={engine.records}
        dhtStatus={engine.dhtStatus}
        torrentDownCap={torrentDownCap}
        torrentUpCap={torrentUpCap}
        onTorrentLimits={(download, upload) => {
          setTorrentDownCap(download);
          setTorrentUpCap(upload);
          void engine.setGlobalTorrentLimits(download > 0 ? download * 1024 : null, upload > 0 ? upload * 1024 : null);
        }}
        selected={selectedRecords}
        mode={engine.mode}
        page={page}
        pageCount={pageCount}
        pageSize={pageSize}
        pageTotal={visible.length}
        onPage={goToPage}
        onPageSize={changePageSize}
        bridgeUp={bridgeUp}
      />

      <div className="live-region sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          record={contextRecord}
          onAction={handleContextAction}
          onClose={() => setContextMenu(null)}
        />
      )}

      {removeTargets && (
        <RemoveDialog
          records={removeTargets}
          initialDelete={removeInitialDelete}
          onCancel={() => setRemoveTargets(null)}
          onConfirm={(deleteFile) => void doRemove(removeTargets, deleteFile)}
          returnFocus={removeReturnFocus}
        />
      )}

      {addDialog}

      {settingsOpen && (
        <SettingsDialog
          settings={appSettings}
          autostart={autostart}
          autostartError={autostartError}
          onToggleAutostart={handleToggleAutostart}
          bridgeUp={bridgeUp}
          onCopyBridgeToken={() => void handleCopyBridgeToken()}
          onPickFolder={handlePickFolder}
          onCancel={() => setSettingsOpen(false)}
          onSave={handleSaveSettings}
          returnFocus={addButtonRef}
        />
      )}

      {importOpen && (
        <ImportDialog
          onImport={handleImport}
          onCancel={() => setImportOpen(false)}
          returnFocus={addButtonRef}
        />
      )}

      {dragging && (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-hint">Drop .torrent file to add</div>
        </div>
      )}

      {aboutOpen && (
        <AboutDialog mode={engine.mode} onClose={() => setAboutOpen(false)} />
      )}

      <div className="toast-stack">
        {engine.notices.map((notice) => (
          <div key={notice.id} className="toast" role="alert">
            <span className="toast-text">{notice.message}</span>
            {notice.onRetry && (
              <button
                type="button"
                className="toast-action"
                onClick={() => {
                  const retry = notice.onRetry;
                  engine.dismissNotice(notice.id);
                  retry?.();
                }}
              >
                Retry
              </button>
            )}
            <button
              type="button"
              className="toast-close"
              aria-label="Dismiss"
              onClick={() => engine.dismissNotice(notice.id)}
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </>
  );
}
