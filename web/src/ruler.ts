import { state } from "./store";

export const RULER_W = 680;
export const RULER_H = 68;
export const surface = () => document.getElementById("surface")!;

type Edge = "top" | "bottom";
/** Si el puntero está cerca de un borde de la regla, lo pega a ese borde. */
export function snapToRuler(clientX: number, clientY: number, lockEdge: Edge | null = null): { x: number; y: number; edge: Edge | null } {
  if (!state.rulerVisible) return { x: clientX, y: clientY, edge: null };
  const box = surface().getBoundingClientRect();
  const cx = box.left + state.rulerX, cy = box.top + state.rulerY;
  const rad = (state.rulerAngle * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  const dx = clientX - cx, dy = clientY - cy;
  const lx = dx * cos + dy * sin, ly = -dx * sin + dy * cos;
  const half = RULER_H / 2, snap = 30;
  let edge = lockEdge;
  if (!edge && Math.abs(lx) <= RULER_W / 2 + 24) edge = Math.abs(ly + half) <= snap ? "top" : Math.abs(ly - half) <= snap ? "bottom" : null;
  if (!edge) return { x: clientX, y: clientY, edge: null };
  const sy = edge === "top" ? -half - 2 : half + 2;
  const sx = Math.max(-RULER_W / 2, Math.min(RULER_W / 2, lx));
  return { x: cx + sx * cos - sy * sin, y: cy + sx * sin + sy * cos, edge };
}
