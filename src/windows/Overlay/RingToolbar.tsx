import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import {
  Check,
  Copy,
  Download,
  FolderDown,
  MoreHorizontal,
  Redo2,
  ScanText,
  ScrollText,
  Undo2,
  Video,
} from "lucide-react";
import {
  HUB_RADIUS,
  MARGIN,
  placeArc,
  placeRadial,
  tipSide,
  type RingPlacement,
} from "../../overlay/placement";
import type { Rect, Size } from "../../overlay/selection";
import { sizeOf, sizeProp, sizeRange, toolInfo } from "../../editor/tools";
import type { Tool } from "../../editor/types";
import {
  ColorControl,
  HubButton,
  IconButton,
  Menu,
  MenuItem,
  SizeControl,
  type ToolbarProps,
} from "./Toolbar";
import {
  FIXED,
  FLEX,
  ICONS,
  useCollapse,
  useCopied,
  useEscapeReopens,
  usePopovers,
} from "./toolbarState";

export type RingShape = "radial" | "arc";

interface Props extends ToolbarProps {
  shape: RingShape;
  /** The selection, in CSS pixels of the window. */
  selection: Rect;
  viewport: Size;
}

/** Ring open / close length (CSS `--dur-5`). */
export const RING_MS = 480;

/**
 * Radial: ten slots 36° apart on a 62 px circle (0° = right, 90° = down).
 * Tools run along the top from the left; Save, Copy, Undo and More along the bottom.
 */
const RADIAL_RADIUS = 62;
const RADIAL_ANGLES = [-162, -126, -90, -54, -18, 18, 54, 90, 126, 162];

/**
 * Arc, drawn opening downward: eight buttons on a 104 px half ring from the
 * left (166°) to the right (14°), Copy and Save on an inner ring at 58 px.
 * Other directions turn these angles.
 */
const ARC_RADIUS = 104;
const ARC_ANGLES = Array.from({ length: 8 }, (_, i) => 166 - (i * 152) / 7);
const ARC_INNER_RADIUS = 58;
const ARC_INNER_ANGLES = [120, 60];

/** Turns an angle of the downward arc to the side the arc opens to. */
function turn(angle: number, side: RingPlacement["side"]): number {
  switch (side) {
    case "up":
    case "inside":
      return -angle;
    case "right":
      return angle - 90;
    case "left":
      return angle + 90;
    default:
      return angle;
  }
}

interface Slot {
  key: string;
  angle: number;
  radius: number;
  node: React.ReactNode;
  className?: string;
}

/**
 * Radial bloom and Arc fan toolbars (Settings → Toolbar). A round button sits
 * next to the selection; the tools open around it (radial) or on a half ring
 * away from the selection (arc). Picking a tool closes the ring, and a small
 * pill next to the button then shows that tool's options and Redo.
 */
export function RingToolbar(props: Props) {
  const { tool, style, isMac, onStyle, shape } = props;
  const place =
    shape === "radial"
      ? placeRadial(props.selection, props.viewport)
      : placeArc(props.selection, props.viewport);
  const { open, setOpen, toggle, gesture } = usePopovers();
  const ring = useCollapse(RING_MS, true);
  const { setExpanded } = ring;
  const reopen = useCallback(() => setExpanded(true), [setExpanded]);
  useEscapeReopens(ring.phase === "closed", open !== null, reopen);
  const copied = useCopied(props.copiedAt);
  const [slot, setSlot] = useState<Tool>(FLEX.includes(tool) ? tool : "blur");
  const [warm, setWarm] = useState(false);
  const warmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A different tool has different options: close any open popover. A tool
  // from the "More" menu (or its letter) takes the sixth slot.
  const [lastTool, setLastTool] = useState(tool);
  if (lastTool !== tool) {
    setLastTool(tool);
    setOpen(null);
    if (FLEX.includes(tool)) setSlot(tool);
  }

  const mod = isMac ? "⌘" : "Ctrl+";
  const shift = isMac ? "⇧" : "Shift+";
  const hasModes = Boolean(props.onScrollCapture || props.onRecord);

  function pick(id: Tool) {
    setOpen(null);
    props.onTool(id);
    ring.setExpanded(false);
  }

  function toolButton(id: Tool) {
    const t = toolInfo(id);
    return (
      <button
        type="button"
        className="tb-button tb-tool"
        data-tool={id}
        aria-label={t.label}
        aria-pressed={tool === id}
        aria-keyshortcuts={t.key}
        data-tooltip={`${t.label} · ${t.key}`}
        onClick={() => pick(id)}
      >
        {ICONS[id]}
      </button>
    );
  }

  const more = (
    <>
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
        <Menu
          label="More tools"
          side={place.y > props.viewport.height / 2 ? "above" : "below"}
          onClose={() => setOpen(null)}
        >
          {FLEX.filter((id) => id !== slot).map((id) => (
            <MenuItem
              key={id}
              icon={ICONS[id]}
              label={toolInfo(id).label}
              shortcut={toolInfo(id).key}
              onClick={() => pick(id)}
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
          <div className="tb-menu-sep" role="separator" />
          {props.onCopyText && (
            <MenuItem
              icon={<ScanText size={18} />}
              label="Copy text"
              shortcut={`${shift}${mod}C`}
              disabled={props.busy}
              onClick={() => {
                setOpen(null);
                props.onCopyText?.();
              }}
            />
          )}
          <MenuItem
            icon={<FolderDown size={18} />}
            label="Save as…"
            shortcut={`${shift}${mod}S`}
            disabled={props.busy}
            onClick={() => {
              setOpen(null);
              props.onSaveAs();
            }}
          />
        </Menu>
      )}
    </>
  );

  const undo = (
    <IconButton label="Undo" shortcut={`${mod}Z`} disabled={!props.canUndo} onClick={props.onUndo}>
      <Undo2 size={18} />
    </IconButton>
  );

  const copy = (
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
    </button>
  );

  const save = (
    <IconButton
      label="Save"
      shortcut={`${mod}S`}
      disabled={props.busy}
      primary
      onClick={props.onSave}
    >
      <Download size={18} />
    </IconButton>
  );

  const tools = [...FIXED, slot].map((id) => ({ key: id, node: toolButton(id) }));
  const slots: Slot[] =
    shape === "radial"
      ? [
          ...tools,
          { key: "save", node: save },
          { key: "copy", node: copy },
          { key: "undo", node: undo },
          { key: "more", node: more },
        ].map((s, i) => ({ ...s, angle: RADIAL_ANGLES[i], radius: RADIAL_RADIUS }))
      : [
          ...[...tools, { key: "more", node: more }, { key: "undo", node: undo }].map((s, i) => ({
            ...s,
            angle: turn(ARC_ANGLES[i], place.side),
            radius: ARC_RADIUS,
          })),
          ...[
            { key: "copy", node: copy },
            { key: "save", node: save },
          ].map((s, i) => ({
            ...s,
            angle: turn(ARC_INNER_ANGLES[i], place.side),
            radius: ARC_INNER_RADIUS,
            className: "ring-inner",
          })),
        ];
  // The arc deals its buttons out from the middle of the half ring.
  const centre = turn(90, place.side);

  // --- Options pill: shown next to the round button while the ring is closed.
  const options = toolInfo(tool).options;
  const range = sizeRange(tool);
  const size = sizeOf(tool, style);
  const prop = sizeProp(tool);
  const hasRedo = props.canUndo || props.canRedo;
  const hasPill =
    Boolean(options.color || (range && size !== null) || tool === "ruler" || tool === "picker") ||
    hasRedo;
  const showPill = ring.phase === "closed" && hasPill;
  const popSide = place.y > props.viewport.height / 2 ? "above" : "below";
  const pillRef = useRef<HTMLDivElement>(null);
  const [pillLeft, setPillLeft] = useState(true);
  // The pill goes on the side away from the selection, or wherever it fits.
  useLayoutEffect(() => {
    const el = pillRef.current;
    if (!el) return;
    const width = el.offsetWidth;
    const fitsRight = place.x + HUB_RADIUS + 8 + width + MARGIN <= props.viewport.width;
    const fitsLeft = place.x - HUB_RADIUS - 8 - width >= MARGIN;
    const preferLeft = place.side === "left";
    const left = preferLeft ? fitsLeft || !fitsRight : !fitsRight && fitsLeft;
    setPillLeft((p) => (p === left ? p : left));
  }, [showPill, tool, place.x, place.side, props.viewport.width, hasRedo]);

  return (
    <div
      className={["ring", `ring-${shape}`, warm ? "tb-warm" : ""].join(" ")}
      role="toolbar"
      aria-label="Annotation tools"
      data-phase={ring.phase}
      data-side={place.side}
      data-tip={popSide}
      style={{ left: place.x, top: place.y, "--centre": `${centre}deg` } as CSSProperties}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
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
      {shape === "radial" ? (
        <span className="ring-disc" aria-hidden="true" />
      ) : (
        <svg className="ring-band" viewBox="-140 -140 280 280" aria-hidden="true">
          <circle r={ARC_RADIUS} pathLength={100} transform={`rotate(${centre})`} />
          <circle r={ARC_RADIUS} pathLength={100} transform={`rotate(${centre}) scale(1,-1)`} />
        </svg>
      )}
      <div className="ring-items" inert={!ring.expanded} aria-hidden={!ring.expanded || undefined}>
        {slots.map((s, i) => (
          <span
            key={s.key}
            className={
              s.className
                ? `ring-item tb-popover-anchor ${s.className}`
                : "ring-item tb-popover-anchor"
            }
            data-slot={s.key}
            data-tip-v={tipSide(s.angle).v}
            data-tip-h={tipSide(s.angle).h}
            style={
              {
                "--ta": `${s.angle.toFixed(1)}deg`,
                "--tr": `${s.radius}px`,
                "--i": shape === "arc" ? Math.round(Math.abs(s.angle - centre) / 22) : i,
              } as CSSProperties
            }
          >
            {s.node}
          </span>
        ))}
      </div>
      <HubButton
        tool={tool}
        expanded={ring.expanded}
        className="ring-hub"
        onClick={() => {
          setOpen(null);
          ring.setExpanded(!ring.expanded);
        }}
      />
      {showPill && (
        <div
          ref={pillRef}
          className="ring-pill"
          data-place={pillLeft ? "left" : "right"}
          aria-label={`${toolInfo(tool).label} options`}
        >
          {options.color && (
            <ColorControl
              color={style.color}
              open={open === "color"}
              side={popSide}
              onToggle={() => toggle("color")}
              onPick={(color) => onStyle({ color })}
            />
          )}
          {range && size !== null && (
            <SizeControl
              value={size}
              range={range}
              open={open === "size"}
              side={popSide}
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
                {props.picked.hex}
              </span>
            ) : (
              <span className="tb-hint">Click a pixel</span>
            ))}
          {hasRedo && (
            <IconButton
              label="Redo"
              shortcut={`${shift}${mod}Z`}
              disabled={!props.canRedo}
              onClick={props.onRedo}
            >
              <Redo2 size={18} />
            </IconButton>
          )}
        </div>
      )}
    </div>
  );
}
