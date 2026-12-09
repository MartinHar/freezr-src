// History tab (SPEC F11): virtualized thumbnail grid grouped by day, filter
// chips, date search, hover actions, context menu, keyboard, multi-select,
// preview, delete with undo, native drag-out.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import {
  historyCopy,
  historyCopyText,
  historyDelete,
  historyList,
  historyOpenInEditor,
  historyPurge,
  historyReveal,
  historySaveAs,
  historyStartDrag,
  historyUndoDelete,
  historyUrl,
  onHistoryChanged,
  setSettings,
  type HistoryItem,
  type HistoryKind,
  type Settings,
} from "../../lib/ipc";
import { detectPlatform, formatShortcut } from "../../lib/shortcut";
import { ConfirmDialog } from "./ConfirmDialog";
import { actionInfo, actionsFor, type ActionId } from "./historyActions";
import { HistoryMenu, type MenuEntry } from "./HistoryMenu";
import {
  GAP,
  badgeLabel,
  dayLabel,
  deleteQuestion,
  gridLayout,
  groupByDay,
  kindNoun,
  moveIndex,
  sizeLabel,
  timeLabel,
  visibleRows,
} from "./historyModel";
import { HistoryPreview } from "./HistoryPreview";

const DEFAULT_CAPTURE_SHORTCUT = "CmdOrCtrl+Shift+X";
/** First page is small so the grid paints at once; the rest loads behind it. */
const FIRST_PAGE = 120;
const PAGE = 500;
const UNDO_MS = 5000;
const TOAST_MS = 2000;
const SEARCH_DELAY_MS = 200;
/** Pointer movement (px) that turns a press on a card into a file drag. */
const DRAG_THRESHOLD = 6;

const FILTERS: { kind: HistoryKind | null; label: string }[] = [
  { kind: null, label: "All" },
  { kind: "image", label: "Images" },
  { kind: "gif", label: "Recordings" },
  { kind: "scroll", label: "Scrolls" },
];

/**
 * Load every matching item: a small first page (fast first paint), then the
 * rest in bigger pages. `onItems` gets the growing list after each page.
 */
async function fetchAll(
  kind: HistoryKind | null,
  query: string,
  alive: () => boolean,
  onItems: (all: HistoryItem[]) => void,
): Promise<void> {
  const first = await historyList({ kind, query, offset: 0, limit: FIRST_PAGE });
  if (!alive()) return;
  let all = first.items;
  onItems(all);
  while (all.length < first.total) {
    const page = await historyList({ kind, query, offset: all.length, limit: PAGE });
    if (!alive() || page.items.length === 0) return;
    const seen = new Set(all.map((i) => i.id));
    all = all.concat(page.items.filter((i) => !seen.has(i.id)));
    onItems(all);
  }
}

interface Toast {
  text: string;
  error?: boolean;
  /** Soft-deleted ids that Undo restores. */
  undo?: number[];
}

interface Props {
  settings: Settings | null;
  onSettingsChanged?: () => void;
}

export function HistoryTab({ settings, onSettingsChanged }: Props) {
  const platform = detectPlatform();
  const mac = platform === "mac";
  const info = actionInfo(platform);

  const [kind, setKind] = useState<HistoryKind | null>(null);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [focusIndex, setFocusIndex] = useState(-1);
  const anchor = useRef(-1);
  const [previewId, setPreviewId] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<HistoryItem[] | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; ids: number[] } | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDelete = useRef<{ ids: number[]; timer: ReturnType<typeof setTimeout> } | null>(
    null,
  );

  const scroller = useRef<HTMLDivElement | null>(null);
  // State too, so measuring starts when the grid appears (after the empty state).
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [scrollTop, setScrollTop] = useState(0);
  const focusRequest = useRef(false);
  const drag = useRef<{ id: number; x: number; y: number; started: boolean } | null>(null);

  const [mountedAt] = useState(() => performance.now());
  const [firstPaintMs, setFirstPaintMs] = useState<number | null>(null);
  /** "Now" for Today / Yesterday labels, refreshed with every load. */
  const [now, setNow] = useState(() => Date.now());
  /** Bumped by `history-changed` and Undo to reload the list. */
  const [reloadTick, setReloadTick] = useState(0);
  const reload = useCallback(() => setReloadTick((t) => t + 1), []);

  // --- Loading -------------------------------------------------------------

  useEffect(() => {
    let alive = true;
    fetchAll(
      kind,
      query,
      () => alive,
      (all) => {
        const ids = new Set(all.map((i) => i.id));
        setNow(Date.now());
        setItems(all);
        setLoaded(true);
        setLoadError(null);
        // Drop the selection of items that are gone; keep focus in range.
        setSelected((s) => {
          const next = new Set([...s].filter((id) => ids.has(id)));
          return next.size === s.size ? s : next;
        });
        setFocusIndex((f) => Math.min(f, all.length - 1));
        setPreviewId((p) => (p !== null && !ids.has(p) ? null : p));
      },
    ).catch((err) => {
      console.error("Could not load history", err);
      if (!alive) return;
      setLoaded(true);
      setLoadError(String(err));
    });
    return () => {
      alive = false;
    };
  }, [kind, query, reloadTick]);

  useEffect(() => {
    const unlisten = onHistoryChanged(reload);
    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, [reload]);

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(t);
  }, [search]);

  // First paint after the first page arrived (shown with Settings → Advanced →
  // "Show capture latency"; SPEC F11 target < 150 ms with 1,000 items).
  useEffect(() => {
    // A tab mounted in the still-hidden window (app start) cannot paint, so
    // its time would include the wait until the window is opened: skip it.
    if (!loaded || firstPaintMs !== null || document.hidden) return;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const ms = Math.round(performance.now() - mountedAt);
        setFirstPaintMs(ms);
        console.info(`[freezr] history first paint ${ms} ms`);
      }),
    );
  }, [loaded, firstPaintMs, mountedAt]);

  // Purge a pending delete when the tab goes away.
  useEffect(
    () => () => {
      const p = pendingDelete.current;
      if (p) {
        clearTimeout(p.timer);
        void historyPurge(p.ids).catch(() => {});
      }
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  // --- Layout --------------------------------------------------------------

  useLayoutEffect(() => {
    const el = scrollEl;
    if (!el) return;
    const measure = () => {
      const style = getComputedStyle(el);
      const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      setViewport({ width: el.clientWidth - padding, height: el.clientHeight });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return; // jsdom
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [scrollEl]);

  const groups = useMemo(() => groupByDay(items, now), [items, now]);
  const layout = useMemo(
    () => gridLayout(groups, Math.max(viewport.width, 1)),
    [groups, viewport.width],
  );
  const rows = visibleRows(layout, scrollTop, viewport.height || 800);
  const indexOf = useMemo(() => new Map(items.map((item, i) => [item.id, i])), [items]);

  /** Scroll so the card at `index` is fully visible. */
  const reveal = useCallback(
    (index: number) => {
      const el = scroller.current;
      const row = layout.rows[layout.rowOf[index]];
      if (!el || !row) return;
      const top = row.top;
      const bottom = row.top + row.height;
      if (top < el.scrollTop) el.scrollTop = Math.max(0, top - 48);
      else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
    },
    [layout],
  );

  // Move DOM focus to the focused card after keyboard navigation.
  useEffect(() => {
    if (!focusRequest.current || focusIndex < 0) return;
    focusRequest.current = false;
    const item = items[focusIndex];
    if (item) document.getElementById(`hcard-${item.id}`)?.focus({ preventScroll: true });
  });

  // --- Feedback ------------------------------------------------------------

  function showToast(next: Toast) {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(next);
    if (!next.undo) {
      toastTimer.current = setTimeout(() => setToast(null), next.error ? 6000 : TOAST_MS);
    }
  }

  async function attempt(work: () => Promise<unknown>, success?: string) {
    try {
      await work();
      if (success) showToast({ text: success });
    } catch (err) {
      showToast({ text: String(err), error: true });
    }
  }

  // --- Actions -------------------------------------------------------------

  /** Ids an action applies to: the selection, else the focused item. */
  function targetIds(): number[] {
    if (selected.size > 0) return items.filter((i) => selected.has(i.id)).map((i) => i.id);
    const item = items[focusIndex];
    return item ? [item.id] : [];
  }

  function itemsById(ids: number[]): HistoryItem[] {
    return ids.map((id) => items[indexOf.get(id) ?? -1]).filter(Boolean);
  }

  function flushPendingDelete() {
    const p = pendingDelete.current;
    if (!p) return;
    clearTimeout(p.timer);
    pendingDelete.current = null;
    void historyPurge(p.ids).catch(() => {});
  }

  async function deleteNow(ids: number[]) {
    setConfirm(null);
    flushPendingDelete();
    try {
      const removed = await historyDelete(ids);
      if (removed.length === 0) return;
      const gone = new Set(removed);
      setItems((all) => all.filter((i) => !gone.has(i.id)));
      setSelected(new Set());
      anchor.current = -1;
      const timer = setTimeout(() => {
        pendingDelete.current = null;
        setToast((t) => (t?.undo ? null : t));
        void historyPurge(removed).catch(() => {});
      }, UNDO_MS);
      pendingDelete.current = { ids: removed, timer };
      showToast({
        text: removed.length === 1 ? "Capture deleted" : `${removed.length} captures deleted`,
        undo: removed,
      });
      scroller.current?.focus({ preventScroll: true });
    } catch (err) {
      showToast({ text: String(err), error: true });
    }
  }

  async function undoDelete() {
    const p = pendingDelete.current;
    if (!p) return;
    clearTimeout(p.timer);
    pendingDelete.current = null;
    setToast(null);
    await attempt(() => historyUndoDelete(p.ids).then(reload));
  }

  function requestDelete(ids: number[], skipConfirm: boolean) {
    if (ids.length === 0) return;
    if (skipConfirm) void deleteNow(ids);
    else setConfirm(itemsById(ids));
  }

  function run(action: ActionId, ids: number[], skipConfirm = false) {
    const first = itemsById(ids)[0];
    if (!first) return;
    switch (action) {
      case "copy":
        if (ids.length > 1) {
          showToast({ text: "Copy works on one capture at a time. Use Save as… for several." });
          return;
        }
        void attempt(() => historyCopy(first.id), "Copied to clipboard");
        return;
      case "copyText":
        if (ids.length > 1) {
          showToast({ text: "Copy text works on one capture at a time." });
          return;
        }
        if (first.kind === "gif") {
          showToast({ text: "Text can't be copied from a recording. Use a screenshot instead." });
          return;
        }
        // Recognition takes a moment on large captures.
        showToast({ text: "Reading text…" });
        void attempt(() => historyCopyText(first.id), "Text copied");
        return;
      case "save":
        void attempt(async () => {
          const n = await historySaveAs(ids);
          if (n > 0) showToast({ text: n === 1 ? "Saved" : `Saved ${n} captures` });
        });
        return;
      case "edit":
        if (first.kind === "gif") {
          showToast({ text: "Recordings cannot be edited. Copy or save them instead." });
          return;
        }
        void attempt(() => historyOpenInEditor(first.id));
        return;
      case "reveal":
        void attempt(() => historyReveal(first.id));
        return;
      case "delete":
        requestDelete(ids, skipConfirm);
        return;
    }
  }

  /** Shortcuts shared by the grid and the preview. True if handled. */
  function onShortcut(e: React.KeyboardEvent, ids: number[]): boolean {
    const mod = mac ? e.metaKey : e.ctrlKey;
    const key = e.key.toLowerCase();
    let action: ActionId | null = null;
    if (mod && !e.altKey && key === "c") action = e.shiftKey ? "copyText" : "copy";
    else if (mod && !e.altKey && key === "s") action = "save";
    else if (mod && !e.altKey && key === "r") action = "reveal";
    else if (!mod && !e.altKey && key === "e") action = "edit";
    else if (e.key === "Delete" || (e.key === "Backspace" && (mac || !mod))) action = "delete";
    else if (mod && key === "z" && pendingDelete.current) {
      e.preventDefault();
      void undoDelete();
      return true;
    }
    if (!action || ids.length === 0) return false;
    e.preventDefault();
    run(action, ids, e.shiftKey);
    return true;
  }

  // --- Selection and keyboard ---------------------------------------------

  function focusItem(index: number, extend: boolean) {
    if (index < 0 || index >= items.length) return;
    if (extend && anchor.current >= 0) {
      const [a, b] = [Math.min(anchor.current, index), Math.max(anchor.current, index)];
      setSelected(new Set(items.slice(a, b + 1).map((i) => i.id)));
    } else {
      anchor.current = index;
      setSelected(new Set([items[index].id]));
    }
    setFocusIndex(index);
    focusRequest.current = true;
    reveal(index);
  }

  function onGridKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (items.length === 0) return;
    const mod = mac ? e.metaKey : e.ctrlKey;
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      focusItem(moveIndex(layout, focusIndex, e.key, items.length), e.shiftKey);
      return;
    }
    if (e.key === "Enter" && focusIndex >= 0) {
      e.preventDefault();
      setPreviewId(items[focusIndex].id);
      return;
    }
    if (mod && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setSelected(new Set(items.map((i) => i.id)));
      return;
    }
    if (e.key === "Escape" && selected.size > 0) {
      e.preventDefault();
      setSelected(new Set());
      return;
    }
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      const item = items[focusIndex];
      const el = item && document.getElementById(`hcard-${item.id}`);
      if (el) {
        e.preventDefault();
        const r = el.getBoundingClientRect();
        openMenu(r.left + r.width / 2, r.top + r.height / 2, item.id);
      }
      return;
    }
    onShortcut(e, targetIds());
  }

  function onCardClick(e: React.MouseEvent, index: number) {
    const id = items[index].id;
    const toggle = mac ? e.metaKey : e.ctrlKey;
    if (toggle) {
      setSelected((s) => {
        const next = new Set(s);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      anchor.current = index;
    } else if (e.shiftKey && anchor.current >= 0) {
      const [a, b] = [Math.min(anchor.current, index), Math.max(anchor.current, index)];
      setSelected(new Set(items.slice(a, b + 1).map((i) => i.id)));
    } else {
      anchor.current = index;
      setSelected(new Set([id]));
    }
    setFocusIndex(index);
  }

  function openMenu(x: number, y: number, id: number) {
    const index = indexOf.get(id) ?? -1;
    let ids = [id];
    if (selected.has(id) && selected.size > 1) {
      ids = items.filter((i) => selected.has(i.id)).map((i) => i.id);
    } else {
      setSelected(new Set([id]));
      anchor.current = index;
    }
    setFocusIndex(index);
    setMenu({ x, y, ids });
  }

  function menuEntries(ids: number[]): MenuEntry[] {
    if (ids.length > 1) {
      return [
        { action: "save", label: `Save ${ids.length} captures to folder…` },
        { action: "delete", label: `Delete ${ids.length} captures` },
      ];
    }
    const item = itemsById(ids)[0];
    return item ? actionsFor(item).map((action) => ({ action })) : [];
  }

  // Native drag: a press that moves a few pixels hands the file to the OS.
  function onPointerDown(e: React.PointerEvent, id: number) {
    if (e.button !== 0) return;
    drag.current = { id, x: e.clientX, y: e.clientY, started: false };
  }

  function onPointerMove(e: React.PointerEvent) {
    const d = drag.current;
    if (!d || d.started || (e.buttons & 1) === 0) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_THRESHOLD) return;
    d.started = true;
    void historyStartDrag(d.id).catch((err) => showToast({ text: String(err), error: true }));
  }

  // --- Render --------------------------------------------------------------

  const enabled = settings?.history.enabled ?? true;
  const filtered = kind !== null || query !== "";
  const previewIndex = previewId === null ? -1 : (indexOf.get(previewId) ?? -1);
  const previewItem = previewIndex >= 0 ? items[previewIndex] : null;

  async function turnHistoryOn() {
    try {
      await setSettings({ history: { enabled: true } });
      onSettingsChanged?.();
    } catch (err) {
      showToast({ text: String(err), error: true });
    }
  }

  const offNote = !enabled && (
    <p className="history-note" role="note">
      History is off, so new captures are not kept here.{" "}
      <button type="button" className="link-button" onClick={() => void turnHistoryOn()}>
        Turn history on
      </button>
    </p>
  );

  let empty: React.ReactNode = null;
  if (loaded && items.length === 0) {
    if (loadError) {
      empty = (
        <div className="empty-state">
          <p role="alert">
            Freezr could not load History. {loadError}{" "}
            <button type="button" className="link-button" onClick={reload}>
              Try again
            </button>
          </p>
        </div>
      );
    } else if (filtered) {
      empty = (
        <div className="empty-state">
          <p>
            No captures match.{" "}
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setKind(null);
                setSearch("");
                setQuery("");
              }}
            >
              Show all captures
            </button>
          </p>
        </div>
      );
    } else if (!enabled) {
      empty = <div className="empty-state">{offNote}</div>;
    } else {
      const accelerator = settings?.shortcuts.captureRegion ?? DEFAULT_CAPTURE_SHORTCUT;
      empty = (
        <div className="empty-state">
          <p>
            No captures yet. Press <kbd>{formatShortcut(accelerator, platform)}</kbd> to take your
            first screenshot.
          </p>
        </div>
      );
    }
  }

  return (
    <div className="history">
      <div className="history-filters">
        <div className="segmented" role="group" aria-label="Show">
          {FILTERS.map((f) => (
            <button
              key={f.label}
              type="button"
              className="segment"
              aria-pressed={kind === f.kind}
              onClick={() => setKind(f.kind)}
            >
              {f.label}
            </button>
          ))}
        </div>
        <label className="history-search">
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            value={search}
            placeholder="Date or time, e.g. 14:32 or 12 Nov"
            aria-label="Search by date or time"
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && search) {
                e.preventDefault();
                e.stopPropagation();
                setSearch("");
              }
            }}
          />
        </label>
        {settings?.advanced.debugLatencyOverlay && firstPaintMs !== null && (
          <span className="muted history-timing">
            First paint {firstPaintMs} ms · {items.length} items
          </span>
        )}
      </div>

      {enabled || items.length === 0 ? null : offNote}

      {selected.size > 1 && (
        <div className="selection-bar" role="toolbar" aria-label="Selected captures">
          <span className="selection-count" aria-live="polite">
            {selected.size} selected
          </span>
          <button
            type="button"
            className="button-secondary"
            data-tooltip={info.save.shortcut}
            onClick={() => run("save", targetIds())}
          >
            Save to folder…
          </button>
          <button
            type="button"
            className="button-danger"
            data-tooltip={`${info.delete.shortcut} · ${mac ? "⇧⌫" : "Shift+Del"} without asking`}
            onClick={(e) => run("delete", targetIds(), e.shiftKey)}
          >
            Delete {selected.size}
          </button>
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setSelected(new Set());
              anchor.current = -1;
            }}
          >
            Deselect
          </button>
        </div>
      )}

      {empty ?? (
        <div
          ref={(el) => {
            scroller.current = el;
            setScrollEl(el);
          }}
          className="history-scroll"
          role="region"
          aria-label="Captures, newest first"
          tabIndex={-1}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          onKeyDown={onGridKeyDown}
          onPointerMove={onPointerMove}
          onPointerUp={() => (drag.current = null)}
          onMouseDown={(e) => {
            // Clicking empty space clears the selection.
            if (e.target === e.currentTarget || e.target === e.currentTarget.firstChild) {
              setSelected(new Set());
            }
          }}
        >
          <div className="history-canvas" style={{ height: layout.height }}>
            {rows.map((row) =>
              row.type === "header" ? (
                <h3
                  key={row.key}
                  className="day-header"
                  style={{ top: row.top, height: row.height }}
                >
                  {row.label}
                  <span className="day-count">{row.count}</span>
                </h3>
              ) : (
                <div key={row.key} className="card-row" role="list" style={{ top: row.top }}>
                  {row.items.map((item, k) => {
                    const index = row.start + k;
                    const badge = badgeLabel(item.kind);
                    const isSelected = selected.has(item.id);
                    const time = timeLabel(item.createdAt);
                    return (
                      <div
                        key={item.id}
                        role="listitem"
                        className="hcard"
                        data-selected={isSelected || undefined}
                        style={{
                          left: k * (layout.cardWidth + GAP),
                          width: layout.cardWidth,
                          height: layout.cardHeight,
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          openMenu(e.clientX, e.clientY, item.id);
                        }}
                      >
                        <button
                          id={`hcard-${item.id}`}
                          type="button"
                          className="hcard-main"
                          aria-pressed={isSelected}
                          tabIndex={index === Math.max(focusIndex, 0) ? 0 : -1}
                          onClick={(e) => onCardClick(e, index)}
                          onDoubleClick={() => setPreviewId(item.id)}
                          onFocus={() => setFocusIndex(index)}
                          onPointerDown={(e) => onPointerDown(e, item.id)}
                        >
                          <span className="hcard-thumb">
                            <img
                              src={historyUrl(item.thumbPath)}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              draggable={false}
                            />
                            {badge && <span className="badge hcard-badge">{badge}</span>}
                          </span>
                          <span className="hcard-meta">
                            <span>{time}</span> <span className="muted">{sizeLabel(item)}</span>
                          </span>
                          {/* Name = visible text + context (axe: label-content-name-mismatch). */}
                          <span className="sr-only">
                            , {kindNoun(item.kind)}, {dayLabel(item.createdAt, now)}
                          </span>
                        </button>
                        <div className="hcard-actions">
                          {actionsFor(item).map((id) => {
                            const a = info[id];
                            const Icon = a.icon;
                            // Save and Delete on a selected card act on the whole selection.
                            const bulk =
                              isSelected && selected.size > 1 && (id === "save" || id === "delete");
                            const label = bulk
                              ? id === "save"
                                ? `Save ${selected.size} to folder…`
                                : `Delete ${selected.size}`
                              : a.label;
                            return (
                              <button
                                key={id}
                                type="button"
                                className="hcard-action"
                                tabIndex={-1}
                                aria-label={label}
                                data-tooltip={`${label} · ${a.shortcut}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setFocusIndex(index);
                                  run(id, bulk ? targetIds() : [item.id], e.shiftKey);
                                }}
                              >
                                <Icon size={16} aria-hidden="true" />
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ),
            )}
          </div>
        </div>
      )}

      {previewItem && (
        <HistoryPreview
          item={previewItem}
          index={previewIndex}
          count={items.length}
          now={now}
          onClose={() => {
            setPreviewId(null);
            focusRequest.current = true;
          }}
          onMove={(delta) => {
            const next = previewIndex + delta;
            if (next < 0 || next >= items.length) return;
            setPreviewId(items[next].id);
            setFocusIndex(next);
            setSelected(new Set([items[next].id]));
            anchor.current = next;
            reveal(next);
          }}
          onAction={(action, item, skip) => run(action, [item.id], skip)}
          onShortcut={(e, item) => onShortcut(e, [item.id])}
        />
      )}

      {menu && (
        <HistoryMenu
          x={menu.x}
          y={menu.y}
          entries={menuEntries(menu.ids)}
          onClose={() => setMenu(null)}
          onAction={(action) => run(action, menu.ids)}
        />
      )}

      {confirm && confirm.length > 0 && (
        <ConfirmDialog
          title={deleteQuestion(confirm, now)}
          detail={`You can undo this for ${UNDO_MS / 1000} seconds. Tip: ${mac ? "⇧⌫" : "Shift+Del"} deletes without asking.`}
          confirmLabel="Delete"
          onConfirm={() => void deleteNow(confirm.map((i) => i.id))}
          onCancel={() => setConfirm(null)}
        />
      )}

      {toast && (
        <div
          className={toast.error ? "main-toast main-toast-error" : "main-toast"}
          role={toast.error ? "alert" : "status"}
        >
          <span>{toast.text}</span>
          {toast.undo && (
            <button type="button" className="toast-action" onClick={() => void undoDelete()}>
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
}
