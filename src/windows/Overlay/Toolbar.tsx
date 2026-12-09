import {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { placePopover, type PopoverSide } from "../../overlay/placement";
import {
  Check,
  ChevronDown,
  Copy,
  Download,
  FolderDown,
  MoreHorizontal,
  Redo2,
  ScanText,
  ScrollText,
  Video,
  Undo2,
  X,
} from "lucide-react";
import type { ToolStyle } from "../../lib/ipc";
import { PALETTE, sizeOf, sizeProp, sizeRange, toolInfo, type SizeRange } from "../../editor/tools";
import type { Tool } from "../../editor/types";
import {
  FIXED,
  FLEX,
  ICONS,
  MORPH_MS,
  useCollapse,
  useCopied,
  useEscapeReopens,
  usePopovers,
} from "./toolbarState";

export interface PickedColor {
  hex: string;
  rgb: [number, number, number];
}

export interface ToolbarProps {
  tool: Tool;
  style: ToolStyle;
  isMac: boolean;
  canUndo: boolean;
  canRedo: boolean;
  includeRulers: boolean;
  picked: PickedColor | null;
  onTool: (tool: Tool) => void;
  /** `mergeKey` groups changes of one gesture into one undo step. */
  onStyle: (patch: Partial<ToolStyle>, mergeKey?: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onIncludeRulers: (value: boolean) => void;
  onCopy: () => void;
  onSave: () => void;
  onSaveAs: () => void;
  /** Copy the text in the selection (SPEC F12). */
  onCopyText?: () => void;
  /** A copy or save is running: the actions are disabled. */
  busy: boolean;
  /** Start scrolling capture with this selection (overlay only). */
  onScrollCapture?: () => void;
  /** Shortcut label of the scrolling-capture hotkey. */
  scrollShortcut?: string;
  /** Record this selection as a GIF (overlay only). */
  onRecord?: () => void;
  /** Shortcut label of the record hotkey. */
  recordShortcut?: string;
  /** Changes after each successful copy: the Copy button shows "Copied". */
  copiedAt?: number;
}

interface Props extends ToolbarProps {
  left: number;
  top: number;
  side: string;
  /**
   * Island style (Settings → Toolbar): a round button at the left end
   * collapses the bar into a circle and stretches it out again.
   */
  island?: boolean;
}

export function IconButton({
  label,
  shortcut,
  pressed,
  disabled,
  primary,
  onClick,
  children,
}: {
  label: string;
  shortcut?: string;
  pressed?: boolean;
  disabled?: boolean;
  primary?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  const tooltip = shortcut ? `${label} · ${shortcut}` : label;
  return (
    <button
      type="button"
      className={primary ? "tb-button tb-primary" : "tb-button"}
      aria-label={label}
      aria-pressed={pressed}
      aria-keyshortcuts={shortcut}
      data-tooltip={tooltip}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** Round button that opens / closes a collapsible toolbar. Closed, it shows the tool. */
export function HubButton({
  tool,
  expanded,
  className,
  style,
  onClick,
}: {
  tool: Tool;
  expanded: boolean;
  className?: string;
  style?: CSSProperties;
  onClick: () => void;
}) {
  const label = expanded ? "Hide tools" : "Show tools";
  return (
    <button
      type="button"
      className={className ? `tb-hub ${className}` : "tb-hub"}
      style={style}
      aria-label={label}
      aria-expanded={expanded}
      data-tooltip={`${label} · ${toolInfo(tool).label}`}
      onClick={onClick}
    >
      <span className="tb-hub-tool" aria-hidden="true">
        {ICONS[tool]}
      </span>
      <span className="tb-hub-close" aria-hidden="true">
        <X size={18} />
      </span>
    </button>
  );
}

/**
 * Annotation toolbar (SPEC §4a, version B of the toolbar ideas): five fixed
 * tools, one slot for the last "More" tool, the active tool's options,
 * Undo / Redo once there is something to undo, Copy and a Save split button.
 */
export const Toolbar = forwardRef<HTMLDivElement, Props>(function Toolbar(props, ref) {
  const { tool, style, isMac, onStyle } = props;
  const options = toolInfo(tool).options;
  const prop = sizeProp(tool);
  const range = sizeRange(tool);
  const size = sizeOf(tool, style);
  const { open, setOpen, toggle, gesture } = usePopovers();
  const collapse = useCollapse(MORPH_MS);
  const { setExpanded } = collapse;
  const reopen = useCallback(() => setExpanded(true), [setExpanded]);
  useEscapeReopens(Boolean(props.island) && collapse.phase === "closed", open !== null, reopen);
  const [slot, setSlot] = useState<Tool>(FLEX.includes(tool) ? tool : "blur");
  const [showKeys, setShowKeys] = useState(false);
  const [warm, setWarm] = useState(false);
  const warmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Holding ⌥ / Alt shows each tool's letter on its button.
  useEffect(() => {
    const down = (e: KeyboardEvent) => e.key === "Alt" && setShowKeys(true);
    const up = (e: KeyboardEvent) => e.key === "Alt" && setShowKeys(false);
    const reset = () => setShowKeys(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", reset);
    };
  }, []);

  // A different tool has different options: close any open popover. A tool
  // from the "More" menu (or its letter) takes the sixth slot.
  const [lastTool, setLastTool] = useState(tool);
  if (lastTool !== tool) {
    setLastTool(tool);
    setOpen(null);
    if (FLEX.includes(tool)) setSlot(tool);
  }

  // The blue highlight slides to the active tool.
  const toolsRef = useRef<HTMLDivElement>(null);
  const [indicator, setIndicator] = useState<{ x: number; width: number; ready: boolean } | null>(
    null,
  );
  useLayoutEffect(() => {
    const btn = toolsRef.current?.querySelector<HTMLElement>(`[data-tool="${tool}"]`);
    if (!btn) return;
    const next = { x: btn.offsetLeft, width: btn.offsetWidth };
    setIndicator((i) =>
      i && i.x === next.x && i.width === next.width ? i : { ...next, ready: i !== null },
    );
  }, [tool, slot]);

  // "Copied" for 1.2 s after a successful copy (the button keeps its width).
  const copied = useCopied(props.copiedAt);
  const island = Boolean(props.island);
  const hidden = island && collapse.phase === "closed";

  const mod = isMac ? "⌘" : "Ctrl+";
  const shift = isMac ? "⇧" : "Shift+";
  const hasModes = Boolean(props.onScrollCapture || props.onRecord);
  const showHistory = props.canUndo || props.canRedo;

  function toolButton(id: Tool) {
    const t = toolInfo(id);
    return (
      <button
        key={id}
        type="button"
        className="tb-button tb-tool"
        data-tool={id}
        aria-label={t.label}
        aria-pressed={tool === id}
        aria-keyshortcuts={t.key}
        data-tooltip={`${t.label} · ${t.key}`}
        onClick={() => props.onTool(id)}
      >
        {ICONS[id]}
        <span className="tb-key" aria-hidden="true">
          {t.key}
        </span>
      </button>
    );
  }

  return (
    <div
      ref={ref}
      className={[
        "toolbar",
        island ? "tb-island" : "",
        showKeys ? "tb-show-keys" : "",
        warm ? "tb-warm" : "",
      ].join(" ")}
      role="toolbar"
      aria-label="Annotation tools"
      data-side={props.side}
      data-phase={island ? collapse.phase : undefined}
      style={{ left: props.left, top: props.top }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      // Scrolling over the toolbar or a popover must not resize anything.
      onWheel={(e) => e.stopPropagation()}
      // Tooltips wait 400 ms on the first hover, then show at once along the bar.
      onPointerOver={(e) => {
        if (warm || warmTimer.current || !(e.target as Element).closest?.("[data-tooltip]")) return;
        warmTimer.current = setTimeout(() => setWarm(true), 450);
      }}
      onPointerLeave={() => {
        if (warmTimer.current) clearTimeout(warmTimer.current);
        warmTimer.current = null;
        setWarm(false);
      }}
    >
      {island && (
        <HubButton
          tool={tool}
          expanded={collapse.expanded}
          onClick={() => {
            setOpen(null);
            collapse.setExpanded(!collapse.expanded);
          }}
        />
      )}
      <div
        className="tb-group tb-tools"
        ref={toolsRef}
        inert={hidden}
        aria-hidden={hidden || undefined}
      >
        {indicator && (
          <span
            className={indicator.ready ? "tb-indicator tb-indicator-ready" : "tb-indicator"}
            aria-hidden="true"
            style={{ width: indicator.width, transform: `translateX(${indicator.x}px)` }}
          />
        )}
        {FIXED.map(toolButton)}
        {toolButton(slot)}
        <span className="tb-popover-anchor">
          <button
            type="button"
            className="tb-button"
            aria-label="More tools"
            aria-haspopup="menu"
            aria-expanded={open === "more"}
            data-tooltip="More tools"
            onClick={() => toggle("more")}
          >
            <MoreHorizontal size={18} />
          </button>
          {open === "more" && (
            <Menu label="More tools" side={props.side} onClose={() => setOpen(null)}>
              {FLEX.filter((id) => id !== slot).map((id) => (
                <MenuItem
                  key={id}
                  icon={ICONS[id]}
                  label={toolInfo(id).label}
                  shortcut={toolInfo(id).key}
                  onClick={() => {
                    setOpen(null);
                    props.onTool(id);
                  }}
                />
              ))}
              {hasModes && <div className="tb-menu-sep" role="separator" />}
              {props.onScrollCapture && (
                <MenuItem
                  icon={<ScrollText size={18} />}
                  label="Scrolling capture"
                  shortcut={props.scrollShortcut}
                  disabled={props.busy}
                  onClick={() => {
                    setOpen(null);
                    props.onScrollCapture?.();
                  }}
                />
              )}
              {props.onRecord && (
                <MenuItem
                  icon={<Video size={18} />}
                  label="Record GIF"
                  shortcut={props.recordShortcut}
                  disabled={props.busy}
                  onClick={() => {
                    setOpen(null);
                    props.onRecord?.();
                  }}
                />
              )}
            </Menu>
          )}
        </span>
      </div>

      {(options.color ||
        options.width ||
        options.fontSize ||
        tool === "ruler" ||
        tool === "picker") && (
        <div
          className="tb-group tb-options"
          aria-label={`${toolInfo(tool).label} options`}
          inert={hidden}
          aria-hidden={hidden || undefined}
        >
          {options.color && (
            <ColorControl
              color={style.color}
              open={open === "color"}
              side={props.side}
              onToggle={() => toggle("color")}
              onPick={(color) => onStyle({ color })}
            />
          )}
          {range && size !== null && (
            <SizeControl
              value={size}
              range={range}
              open={open === "size"}
              side={props.side}
              gesture={gesture}
              onToggle={() => toggle("size")}
              onChange={(value, mergeKey) => onStyle({ [prop as string]: value }, mergeKey)}
            />
          )}
          {tool === "ruler" && (
            <label className="tb-check" data-tooltip="Include rulers in the saved image">
              <input
                type="checkbox"
                checked={props.includeRulers}
                onChange={(e) => props.onIncludeRulers(e.target.checked)}
              />
              Include in image
            </label>
          )}
          {tool === "picker" &&
            (props.picked ? (
              <span className="tb-picked" data-testid="picked-color">
                <span className="tb-picked-swatch" style={{ background: props.picked.hex }} />
                {props.picked.hex} · rgb({props.picked.rgb.join(", ")})
              </span>
            ) : (
              <span className="tb-hint">Click a pixel to copy its color</span>
            ))}
        </div>
      )}

      {/* Rule 1: Undo / Redo appear once there is something to undo. */}
      {showHistory && (
        <div className="tb-group tb-history" inert={hidden} aria-hidden={hidden || undefined}>
          <IconButton
            label="Undo"
            shortcut={`${mod}Z`}
            disabled={!props.canUndo}
            onClick={props.onUndo}
          >
            <Undo2 size={18} />
          </IconButton>
          <IconButton
            label="Redo"
            shortcut={`${shift}${mod}Z`}
            disabled={!props.canRedo}
            onClick={props.onRedo}
          >
            <Redo2 size={18} />
          </IconButton>
        </div>
      )}

      <div className="tb-group tb-actions" inert={hidden} aria-hidden={hidden || undefined}>
        {props.onCopyText && (
          <IconButton
            label="Copy text"
            shortcut={`${shift}${mod}C`}
            disabled={props.busy}
            onClick={props.onCopyText}
          >
            <ScanText size={18} />
          </IconButton>
        )}
        <button
          type="button"
          className={copied ? "tb-button tb-primary tb-copied" : "tb-button tb-primary"}
          aria-label={copied ? "Copied" : "Copy"}
          aria-keyshortcuts={`${mod}C`}
          data-tooltip={`Copy · ${mod}C`}
          disabled={props.busy}
          onClick={props.onCopy}
        >
          <span className="tb-swap" aria-hidden="true">
            <Copy size={18} className="tb-swap-a" />
            <Check size={18} className="tb-swap-b" />
          </span>
          <span className="tb-label-stack" aria-hidden="true">
            <span className="tb-label-a">Copy</span>
            <span className="tb-label-b">Copied</span>
          </span>
        </button>
        <span className="tb-popover-anchor tb-split">
          <IconButton
            label="Save"
            shortcut={`${mod}S`}
            disabled={props.busy}
            primary
            onClick={props.onSave}
          >
            <Download size={18} />
            <span>Save</span>
          </IconButton>
          <button
            type="button"
            className="tb-button tb-primary tb-split-more"
            aria-label="More save options"
            aria-haspopup="menu"
            aria-expanded={open === "save"}
            data-tooltip={`Save as… · ${shift}${mod}S`}
            disabled={props.busy}
            onClick={() => toggle("save")}
          >
            <ChevronDown size={16} />
          </button>
          {open === "save" && (
            <Menu label="Save options" side={props.side} onClose={() => setOpen(null)}>
              <MenuItem
                icon={<Download size={18} />}
                label="Save"
                shortcut={`${mod}S`}
                onClick={() => {
                  setOpen(null);
                  props.onSave();
                }}
              />
              <MenuItem
                icon={<FolderDown size={18} />}
                label="Save as…"
                shortcut={`${shift}${mod}S`}
                onClick={() => {
                  setOpen(null);
                  props.onSaveAs();
                }}
              />
            </Menu>
          )}
        </span>
      </div>
    </div>
  );
});

/**
 * Menu under (or over) its toolbar button. Focus moves to the first item;
 * ↑ / ↓ move between items, Esc closes (handled by the toolbar).
 */
export function Menu({
  label,
  side,
  onClose,
  children,
}: {
  label: string;
  side: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Focus the first item once the popover is placed (it is hidden until then).
  const focusFirst = useCallback(() => {
    ref.current
      ?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')
      ?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const menu = ref.current;
    const anchor = menu?.parentElement?.querySelector<HTMLElement>("[aria-haspopup]");
    // Return focus to the menu button when the menu closes with focus inside it.
    return () => {
      const active = document.activeElement;
      if (!active || active === document.body || menu?.contains(active))
        anchor?.focus({ preventScroll: true });
    };
  }, []);
  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Tab") return;
    const items = [
      ...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []),
    ];
    if (e.key === "Tab") {
      onClose();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    items[next]?.focus();
  }
  return (
    <Popover
      className="tb-menu"
      label={label}
      role="menu"
      preferred={side === "above" ? "above" : "below"}
      innerRef={ref}
      onKeyDown={onKeyDown}
      onPlaced={focusFirst}
    >
      {children}
    </Popover>
  );
}

export function MenuItem({
  icon,
  label,
  shortcut,
  disabled,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className="tb-menu-item"
      aria-keyshortcuts={shortcut}
      disabled={disabled}
      onClick={onClick}
    >
      {icon}
      <span>{label}</span>
      {shortcut && <kbd className="tb-menu-key">{shortcut}</kbd>}
    </button>
  );
}

export function ColorControl({
  color,
  open,
  side,
  onToggle,
  onPick,
}: {
  color: string;
  open: boolean;
  side: string;
  onToggle: () => void;
  onPick: (color: string) => void;
}) {
  const current = color.toLowerCase();
  const name = PALETTE.find((c) => c.value === current)?.name ?? color.toUpperCase();
  return (
    <span className="tb-popover-anchor">
      <button
        type="button"
        className="tb-button"
        aria-label="Color"
        aria-expanded={open}
        aria-haspopup="dialog"
        data-tooltip={`Color · ${name}`}
        onClick={onToggle}
      >
        <span className="tb-color-dot" style={{ background: color }} />
      </button>
      {open && (
        <Popover
          className="tb-palette"
          label="Colors"
          preferred={side === "above" ? "above" : "below"}
        >
          <div className="tb-palette-grid">
            {PALETTE.map((c) => (
              <button
                key={c.value}
                type="button"
                className="tb-swatch"
                aria-label={c.name}
                aria-pressed={current === c.value}
                title={c.name}
                style={{ "--swatch": c.value } as CSSProperties}
                onClick={() => onPick(c.value)}
              />
            ))}
          </div>
          <div className="tb-palette-footer">
            <label className="tb-custom">
              <input
                type="color"
                aria-label="Custom color"
                value={/^#[0-9a-f]{6}$/i.test(color) ? color : "#000000"}
                onChange={(e) => onPick(e.target.value)}
              />
              Custom…
            </label>
            <span className="tb-hex">{color.toUpperCase()}</span>
          </div>
        </Popover>
      )}
    </span>
  );
}

export function SizeControl({
  value,
  range,
  open,
  side,
  gesture,
  onToggle,
  onChange,
}: {
  value: number;
  range: SizeRange;
  open: boolean;
  side: string;
  gesture: number;
  onToggle: () => void;
  onChange: (value: number, mergeKey?: string) => void;
}) {
  const clamp = (v: number) => Math.min(range.max, Math.max(range.min, v));
  const key = `slider-${gesture}`;
  // Scrolling over the Size button or its slider changes the size.
  const wheel = useRef(0);
  function onWheel(e: React.WheelEvent) {
    wheel.current += e.deltaMode === 1 ? e.deltaY * 25 : e.deltaY;
    const notches = Math.trunc(wheel.current / 25);
    if (notches === 0) return;
    wheel.current -= notches * 25;
    const next = clamp(value - notches * range.step);
    if (next !== value) onChange(next, `wheel-${key}`);
  }
  return (
    <span className="tb-popover-anchor" onWheel={onWheel}>
      <button
        type="button"
        className="tb-button tb-size"
        aria-expanded={open}
        aria-haspopup="dialog"
        data-tooltip={
          side === "docked"
            ? "Size · scroll here, or on a selected annotation"
            : "Size · scroll to change"
        }
        onClick={onToggle}
      >
        <span className="sr-only">Size </span>
        {value}
        <small>{range.unit}</small>
      </button>
      {open && (
        <Popover
          className="tb-slider"
          label="Size"
          preferred={side === "above" ? "above" : "below"}
        >
          <button
            type="button"
            className="tb-button"
            aria-label="Smaller"
            data-tooltip="Smaller · scroll down"
            onClick={() => onChange(clamp(value - range.step), key)}
          >
            −
          </button>
          <input
            type="range"
            aria-label="Size"
            min={range.min}
            max={range.max}
            step={1}
            value={value}
            onChange={(e) => onChange(clamp(Number(e.target.value)), key)}
          />
          <button
            type="button"
            className="tb-button"
            aria-label="Bigger"
            data-tooltip="Bigger · scroll up"
            onClick={() => onChange(clamp(value + range.step), key)}
          >
            +
          </button>
          <output className="tb-size-value">
            {value} {range.unit}
          </output>
        </Popover>
      )}
    </span>
  );
}

/**
 * Popover under or over its toolbar button, whichever side fits on screen,
 * shifted sideways if needed. Hidden until measured, so it never flashes
 * in the wrong place.
 */
function Popover({
  className,
  label,
  preferred,
  role = "dialog",
  innerRef,
  onKeyDown,
  onPlaced,
  children,
}: {
  className: string;
  label: string;
  preferred: PopoverSide;
  role?: "dialog" | "menu";
  innerRef?: React.RefObject<HTMLDivElement | null>;
  onKeyDown?: (e: React.KeyboardEvent) => void;
  /** Called once the popover is placed and visible. */
  onPlaced?: () => void;
  children: ReactNode;
}) {
  const ownRef = useRef<HTMLDivElement>(null);
  const ref = innerRef ?? ownRef;
  const [place, setPlace] = useState<{ side: PopoverSide; shiftX: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    const anchor = el?.parentElement;
    if (!el || !anchor) return;
    const a = anchor.getBoundingClientRect();
    const next = placePopover(
      { x: a.left, y: a.top, width: a.width, height: a.height },
      { width: el.offsetWidth, height: el.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
      preferred,
    );
    setPlace((p) => (p && p.side === next.side && p.shiftX === next.shiftX ? p : next));
  }, [preferred, ref]);

  const placed = place !== null;
  useEffect(() => {
    if (placed) onPlaced?.();
  }, [placed, onPlaced]);

  return (
    <div
      ref={ref}
      className={`tb-popover ${className}`}
      role={role}
      onKeyDown={onKeyDown}
      aria-label={label}
      data-side={place?.side ?? preferred}
      style={{
        visibility: place ? "visible" : "hidden",
        transform: `translateX(calc(-50% + ${place?.shiftX ?? 0}px))`,
      }}
    >
      {children}
    </div>
  );
}
