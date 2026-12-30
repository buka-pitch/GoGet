import type { ColumnDef } from "../lib/columns";
import type { SortKey } from "../types";
import { ArrowDownIcon } from "./icons";

interface TableHeaderProps {
  columns: ColumnDef[];
  sortKey: SortKey;
  sortDir: "asc" | "desc";
  onSort: (key: SortKey) => void;
}

export default function TableHeader({
  columns,
  sortKey,
  sortDir,
  onSort,
}: TableHeaderProps) {
  return (
    <thead>
      <tr>
        {columns.map((column) => {
          const active = column.sortable === sortKey;
          return (
            <th
              key={column.key}
              scope="col"
              className={`th th-${column.key} align-${column.align}`}
              style={column.width ? { width: column.width } : undefined}
              aria-sort={
                column.sortable
                  ? active
                    ? sortDir === "asc"
                      ? "ascending"
                      : "descending"
                    : "none"
                  : undefined
              }
            >
              {column.sortable ? (
                <button
                  type="button"
                  className={`th-btn ${active ? "is-active" : ""}`}
                  tabIndex={-1}
                  onClick={() => onSort(column.sortable!)}
                >
                  {column.label}
                  {active && (
                    <ArrowDownIcon
                      size={10}
                      className={`th-arrow ${sortDir === "asc" ? "is-asc" : ""}`}
                    />
                  )}
                </button>
              ) : (
                column.label
              )}
            </th>
          );
        })}
      </tr>
    </thead>
  );
}
