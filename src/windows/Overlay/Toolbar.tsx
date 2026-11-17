import {
  forwardRef,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { placePopover, type PopoverSide } from "../../overlay/placement";
import {
  Circle,
  Copy,
  Download,
  EyeOff,
  FolderDown,
  Grid3x3,
  Hash,
  Highlighter,
  MoveUpRight,
  Pencil,
  Pipette,
  Redo2,
  Ruler,
  ScrollText,
  Video,
  Square,
  Type,
  Undo2,
} from "lucide-react";
import type { ToolStyle } from "../../lib/ipc";
import {
  PALETTE,
  TOOLS,
  sizeOf,
  sizeProp,
  sizeRange,
  toolInfo,
  type SizeRange,
} from "../../editor/tools";
import type { Tool } from "../../editor/types";

const ICONS: Record<Tool, ReactNode> = {
  arrow: <MoveUpRight size={18} />,
  rect: <Square size={18} />,
  ellipse: <Circle size={18} />,
  pen: <Pencil size={18} />,
  highlighter: <Highlighter size={18} />,
  text: <Type size={18} />,
  step: <Hash size={18} />,
  blur: <Grid3x3 size={18} />,
  redact: <EyeOff size={18} />,
  ruler: <Ruler size={18} />,
  picker: <Pipette size={18} />,
};

export interface PickedColor {
  hex: string;
  rgb: [number, number, number];
}

interface Props {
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
  left: number;
  top: number;
  side: string;
}

function IconButton({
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

/** Annotation toolbar (SPEC §4a): tools, options of the active tool, undo/redo, Copy/Save. */
export const Toolbar = forwardRef<HTMLDivElement, Props>(function Toolbar(props, ref) {
  const { tool, style, isMac, onStyle } = props;
  const options = toolInfo(tool).options;
  const prop = sizeProp(tool);
  const range = sizeRange(tool);
  const size = sizeOf(tool, style);
  const [open, setOpen] = useState<"color" | "size" | null>(null);
  // Each time a popover opens, slider moves merge into one undo step.
  const [gesture, setGesture] = useState(0);

  function toggle(which: "color" | "size") {
    setOpen((o) => (o === which ? null : which));
    setGesture((g) => g + 1);
  }

  // Close the popover on Esc (before the editor sees the key) or a click elsewhere.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setOpen(null);
      }
    }
    function onDown(e: PointerEvent) {
      if (!(e.target as Element | null)?.closest?.(".tb-popover, .tb-popover-anchor"))
        setOpen(null);
    }
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [open]);

  // A different tool has different options: close any open popover.
  const [lastTool, setLastTool] = useState(tool);
  if (lastTool !== tool) {
    setLastTool(tool);
    setOpen(null);
  }
  const mod = isMac ? "⌘" : "Ctrl+";
  const shift = isMac ? "⇧" : "Shift+";

  return (
    <div
      ref={ref}
      className="toolbar"
      role="toolbar"
      aria-label="Annotation tools"
      data-side={props.side}
      style={{ left: props.left, top: props.top }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      // Scrolling over the toolbar or a popover must not resize anything.
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="tb-group">
        {TOOLS.map((t) => (
          <IconButton
            key={t.id}
            label={t.label}
            shortcut={t.key}
            pressed={tool === t.id}
            onClick={() => props.onTool(t.id)}
          >
            {ICONS[t.id]}
          </IconButton>
        ))}
      </div>

      {(options.color ||
        options.width ||
        options.fontSize ||
        tool === "ruler" ||
        tool === "picker") && (
        <div className="tb-group tb-options" aria-label={`${toolInfo(tool).label} options`}>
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
              In image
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

      {(props.onScrollCapture || props.onRecord) && (
        <div className="tb-group">
          {props.onScrollCapture && (
            <IconButton
              label="Scrolling capture"
              shortcut={props.scrollShortcut}
              disabled={props.busy}
              onClick={props.onScrollCapture}
            >
              <ScrollText size={18} />
            </IconButton>
          )}
          {props.onRecord && (
            <IconButton
              label="Record GIF"
              shortcut={props.recordShortcut}
              disabled={props.busy}
              onClick={props.onRecord}
            >
              <Video size={18} />
            </IconButton>
          )}
        </div>
      )}

      <div className="tb-group">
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

      <div className="tb-group tb-actions">
        <IconButton
          label="Save as…"
          shortcut={`${shift}${mod}S`}
          disabled={props.busy}
          onClick={props.onSaveAs}
        >
          <FolderDown size={18} />
        </IconButton>
        <IconButton
          label="Copy"
          shortcut={`${mod}C`}
          disabled={props.busy}
          primary
          onClick={props.onCopy}
        >
          <Copy size={18} />
          <span>Copy</span>
        </IconButton>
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
      </div>
    </div>
  );
});

function ColorControl({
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

function SizeControl({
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
        aria-label="Size"
        aria-expanded={open}
        aria-haspopup="dialog"
        data-tooltip={
          side === "docked"
            ? "Size · scroll here, or on a selected annotation"
            : "Size · scroll to change"
        }
        onClick={onToggle}
      >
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
  children,
}: {
  className: string;
  label: string;
  preferred: PopoverSide;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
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
  }, [preferred]);

  return (
    <div
      ref={ref}
      className={`tb-popover ${className}`}
      role="dialog"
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
