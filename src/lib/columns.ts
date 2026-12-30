import type { OptionalColumn, SortKey } from "../types";

export type ColumnKey =
  | "gutter"
  | "name"
  | "host"
  | "size"
  | "progress"
  | "chunks"
  | "speed"
  | "time"
  | "added"
  | "completed"
  | "status"
  | "menu";

export interface ColumnDef {
  key: ColumnKey;
  label: string;
  width?: number;
  align: "left" | "right" | "center";
  sortable?: SortKey;
}

export interface ColumnOptions {
  optional: Record<OptionalColumn, boolean>;
  /** Realtime chunk-map column; dropped at narrow widths. Defaults to true. */
  chunks?: boolean;
}

export function buildColumns(options: ColumnOptions): ColumnDef[] {
  const columns: ColumnDef[] = [
    { key: "gutter", label: "", width: 36, align: "center" },
    { key: "name", label: "Name", align: "left", sortable: "name" },
  ];

  if (options.optional.host) {
    columns.push({ key: "host", label: "Host", width: 120, align: "left" });
  }

  columns.push(
    { key: "size", label: "Size", width: 88, align: "right", sortable: "size" },
    { key: "progress", label: "Progress", width: 180, align: "left" },
  );

  if (options.chunks !== false) {
    columns.push({ key: "chunks", label: "Chunks", width: 112, align: "center" });
  }

  columns.push(
    { key: "speed", label: "Speed", width: 88, align: "right" },
    { key: "time", label: "Time left", width: 68, align: "right" },
  );

  if (options.optional.added) {
    columns.push({ key: "added", label: "Added", width: 120, align: "right", sortable: "added" });
  }

  if (options.optional.completed) {
    columns.push({
      key: "completed",
      label: "Completed",
      width: 100,
      align: "right",
    });
  }

  columns.push(
    { key: "status", label: "Status", width: 100, align: "left", sortable: "status" },
    { key: "menu", label: "", width: 32, align: "center" },
  );

  return columns;
}
