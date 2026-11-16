// Pixel ruler maths (SPEC F8). Device pixels in, labels in both units out.

import type { Point } from "./types";

/** Snap to horizontal / vertical when within this many degrees. */
export const SNAP_DEGREES = 5;

/** Snap `end` to horizontal or vertical from `start` when close (≈5°). */
export function snapRuler(start: Point, end: Point): Point {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (dx === 0 && dy === 0) return end;
  const angle = (Math.abs(Math.atan2(dy, dx)) * 180) / Math.PI; // 0..180
  const fromHorizontal = Math.min(angle, 180 - angle);
  if (fromHorizontal <= SNAP_DEGREES) return { x: end.x, y: start.y };
  if (Math.abs(angle - 90) <= SNAP_DEGREES) return { x: start.x, y: end.y };
  return end;
}

export interface RulerMeasure {
  /** Device pixels. */
  device: { distance: number; dx: number; dy: number };
  /** Logical (CSS / pt) pixels: device / scale. */
  logical: { distance: number; dx: number; dy: number };
}

export function measure(start: Point, end: Point, scale: number): RulerMeasure {
  const dx = Math.abs(end.x - start.x);
  const dy = Math.abs(end.y - start.y);
  const distance = Math.hypot(dx, dy);
  return {
    device: { distance, dx, dy },
    logical: { distance: distance / scale, dx: dx / scale, dy: dy / scale },
  };
}

function fmt(n: number): string {
  // Whole numbers stay whole; otherwise one decimal (1.25x gives fractions).
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

function fmtScale(scale: number): string {
  return `@${fmt(scale)}x`;
}

/**
 * Label like `240 px @2x (480 device px) · Δx 240 · Δy 0`.
 * At scale 1 logical and device pixels are the same, so only one is shown.
 */
export function rulerLabel(start: Point, end: Point, scale: number): string {
  const m = measure(start, end, scale);
  const main =
    scale === 1
      ? `${fmt(m.device.distance)} px`
      : `${fmt(m.logical.distance)} px ${fmtScale(scale)} (${fmt(m.device.distance)} device px)`;
  return `${main} · Δx ${fmt(m.logical.dx)} · Δy ${fmt(m.logical.dy)}`;
}
