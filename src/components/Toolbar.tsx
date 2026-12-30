import type { RefObject } from "react";
import { useMediaQuery } from "../hooks/useMediaQuery";
import {
  CATEGORY_LABELS,
  SORT_LABELS,
  type Appearance,
  type Category,
  type Density,
  type OptionalColumn,
  type SortKey,
} from "../types";
import Dropdown, { type MenuEntry } from "./Dropdown";
import {
  CloseIcon,
  DotsIcon,
  FolderIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  SortIcon,
  TrashIcon,
} from "./icons";

interface ToolbarProps {
  search: string;
  onSearchChange: (value: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;

  onAdd: () => void;
  addButtonRef: RefObject<HTMLButtonElement | null>;
  onPause: () => void;
  onResume: () => void;
  onRemove: () => void;
  onOpenFolder: () => void;
  canPause: boolean;
  canResume: boolean;
  canRemove: boolean;

  category: Category;
  counts: Record<Category, number>;
  onCategory: (category: Category) => void;

  sortKey: SortKey;
  sortDir: "asc" | "desc";
  onSort: (key: SortKey) => void;

  density: Density;
  onDensity: (density: Density) => void;
  appearance: Appearance;
  onAppearance: (appearance: Appearance) => void;
  optionalColumns: Record<OptionalColumn, boolean>;
  onToggleColumn: (column: OptionalColumn) => void;
  detailOpen: boolean;
  onToggleDetails: () => void;
}

const CATEGORIES: Category[] = ["all", "unfinished", "finished", "failed"];
const SORTS: SortKey[] = ["added", "name", "size", "status"];

export default function Toolbar({
  search,
  onSearchChange,
  searchRef,
  onAdd,
  addButtonRef,
  onPause,
  onResume,
  onRemove,
  onOpenFolder,
  canPause,
  canResume,
  canRemove,
  category,
  counts,
  onCategory,
  sortKey,
  sortDir,
  onSort,
  density,
  onDensity,
  appearance,
  onAppearance,
  optionalColumns,
  onToggleColumn,
  detailOpen,
  onToggleDetails,
}: ToolbarProps) {
  const sortFolded = useMediaQuery("(max-width: 939px)");
  const columnsHidden = useMediaQuery("(max-width: 1039px)");

  const categoryItems: MenuEntry[] = CATEGORIES.map((key) => ({
    key,
    label: CATEGORY_LABELS[key],
    count: counts[key],
    checked: category === key,
    onSelect: () => onCategory(key),
  }));

  const sortItems: MenuEntry[] = SORTS.map((key) => {
    const active = sortKey === key;
    const arrow = active ? (sortDir === "desc" ? "↓" : "↑") : "";
    return {
      key,
      label: `${SORT_LABELS[key]}${arrow ? ` ${arrow}` : ""}`,
      checked: active,
      onSelect: () => onSort(key),
    };
  });

  const viewItems: MenuEntry[] = [];
  if (sortFolded) {
    viewItems.push(
      { key: "sort-label", label: "Sort", disabled: true },
      ...sortItems,
      { key: "sep-sort", separator: true },
    );
  }
  viewItems.push(
    { key: "density-label", label: "Row density", disabled: true },
    {
      key: "density-default",
      label: "Default (30px)",
      checked: density === "default",
      onSelect: () => onDensity("default"),
    },
    {
      key: "density-compact",
      label: "Compact (26px)",
      checked: density === "compact",
      onSelect: () => onDensity("compact"),
    },
    {
      key: "density-comfortable",
      label: "Comfortable (34px)",
      checked: density === "comfortable",
      onSelect: () => onDensity("comfortable"),
    },
    { key: "sep-a", separator: true },
    { key: "appearance-label", label: "Appearance", disabled: true },
    {
      key: "appearance-system",
      label: "System",
      checked: appearance === "system",
      onSelect: () => onAppearance("system"),
    },
    {
      key: "appearance-dark",
      label: "Dark",
      checked: appearance === "dark",
      onSelect: () => onAppearance("dark"),
    },
    {
      key: "appearance-light",
      label: "Light",
      checked: appearance === "light",
      onSelect: () => onAppearance("light"),
    },
  );

  if (!columnsHidden) {
    viewItems.push(
      { key: "sep-b", separator: true },
      { key: "columns-label", label: "Columns", disabled: true },
      {
        key: "col-host",
        label: "Host",
        checked: optionalColumns.host,
        onSelect: () => onToggleColumn("host"),
      },
      {
        key: "col-added",
        label: "Added",
        checked: optionalColumns.added,
        onSelect: () => onToggleColumn("added"),
      },
      {
        key: "col-completed",
        label: "Completed",
        checked: optionalColumns.completed,
        onSelect: () => onToggleColumn("completed"),
      },
    );
  }

  viewItems.push(
    { key: "sep-c", separator: true },
    {
      key: "details",
      label: "Details",
      checked: detailOpen,
      onSelect: onToggleDetails,
    },
  );

  const sortTitle = `Sort: ${SORT_LABELS[sortKey]} ${sortDir === "desc" ? "↓" : "↑"}`;

  return (
    <header className="toolbar" aria-label="Download commands">
      <button
        type="button"
        className="tb-btn tb-add"
        ref={addButtonRef}
        onClick={onAdd}
        title="Add download (Ctrl+N)"
      >
        <PlusIcon size={14} />
        <span>Add download</span>
      </button>

      <span className="tb-sep" aria-hidden="true" />

      <button
        type="button"
        className="tb-btn tb-icon"
        onClick={onPause}
        disabled={!canPause}
        aria-label="Pause selected"
        title="Pause selected (P)"
      >
        <PauseIcon size={12} />
      </button>
      <button
        type="button"
        className="tb-btn tb-icon"
        onClick={onResume}
        disabled={!canResume}
        aria-label="Resume selected"
        title="Resume selected (R)"
      >
        <PlayIcon size={12} />
      </button>
      <button
        type="button"
        className="tb-btn tb-icon tb-danger"
        onClick={onRemove}
        disabled={!canRemove}
        aria-label="Remove selected"
        title="Remove selected (Del)"
      >
        <TrashIcon size={13} />
      </button>

      <span className="tb-sep" aria-hidden="true" />

      <button
        type="button"
        className="tb-btn tb-icon"
        onClick={onOpenFolder}
        aria-label="Open containing folder"
        title="Open containing folder (Ctrl+O)"
      >
        <FolderIcon size={14} />
      </button>

      <span className="tb-sep" aria-hidden="true" />

      <div className="search-wrap">
        <SearchIcon size={13} className="search-icon" />
        <input
          ref={searchRef}
          type="text"
          className="search-input"
          placeholder="Search name or host"
          aria-label="Search downloads"
          value={search}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => onSearchChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              if (search) onSearchChange("");
              else searchRef.current?.blur();
            }
          }}
        />
        {search && (
          <button
            type="button"
            className="search-clear"
            aria-label="Clear search"
            title="Clear search"
            onClick={() => {
              onSearchChange("");
              searchRef.current?.focus();
            }}
          >
            <CloseIcon size={11} />
          </button>
        )}
      </div>

      <span className="tb-spacer" />

      <Dropdown
        label={
          <span className="tb-filter-label">{CATEGORY_LABELS[category]}</span>
        }
        ariaLabel={`Category: ${CATEGORY_LABELS[category]}`}
        title="Filter by category"
        className="tb-category"
        items={categoryItems}
        align="right"
        menuWidth={180}
      />

      {!sortFolded && (
        <Dropdown
          label={<SortIcon size={14} />}
          ariaLabel="Sort"
          title={sortTitle}
          showChevron={false}
          className="tb-icon-dropdown"
          items={sortItems}
          align="right"
          menuWidth={180}
        />
      )}

      <Dropdown
        label={<DotsIcon size={14} />}
        ariaLabel="View options"
        title="View options"
        showChevron={false}
        align="right"
        className="tb-icon-dropdown"
        menuWidth={220}
        items={viewItems}
      />
    </header>
  );
}
