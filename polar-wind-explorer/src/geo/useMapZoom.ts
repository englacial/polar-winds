/** Shared wheel-zoom + drag-pan behavior for the map cards.
 * Transform is in viewBox units: screen = geo * k + (tx, ty). Zoom never
 * rotates, so any angle computed in the geo frame is zoom-invariant.
 * `moved` distinguishes drags from clicks (pointer capture engages only after
 * a 3 px threshold so glyph click handlers keep working). */
import { useEffect, useRef, useState } from "react";
import type { RegionView } from "./projection";

const K_MIN = 1, K_MAX = 12;

export function useMapZoom(view: RegionView, resetKey: unknown) {
  const [zoom, setZoom] = useState({ k: 1, tx: 0, ty: 0 });
  const svgRef = useRef<SVGSVGElement | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const moved = useRef(false);

  useEffect(() => { setZoom({ k: 1, tx: 0, ty: 0 }); }, [resetKey]);

  const clampZ = (k: number, tx: number, ty: number) => ({
    k,
    tx: Math.min(0, Math.max(view.vb[0] * (1 - k), tx)),
    ty: Math.min(0, Math.max(view.vb[1] * (1 - k), ty)),
  });

  // native listener: React attaches wheel passively, so preventDefault needs this
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const mx = ((e.clientX - rect.left) / rect.width) * view.vb[0];
      const my = ((e.clientY - rect.top) / rect.height) * view.vb[1];
      setZoom((z) => {
        const k = Math.min(K_MAX, Math.max(K_MIN, z.k * Math.exp(-e.deltaY * 0.0018)));
        if (k === z.k) return z;
        return clampZ(k, mx - ((mx - z.tx) / z.k) * k, my - ((my - z.ty) / z.k) * k);
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    // do NOT capture here: capture retargets the eventual click to the svg,
    // which would bypass glyph onClick/stopPropagation entirely
    drag.current = { x: e.clientX, y: e.clientY };
    moved.current = false;
  };
  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drag.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const dxc = e.clientX - drag.current.x, dyc = e.clientY - drag.current.y;
    if (Math.abs(dxc) + Math.abs(dyc) > 3) moved.current = true;
    if (!moved.current) return;
    // capture only once an actual drag starts, so the pan survives leaving the svg
    e.currentTarget.setPointerCapture(e.pointerId);
    const dx = (dxc / rect.width) * view.vb[0];
    const dy = (dyc / rect.height) * view.vb[1];
    drag.current = { x: e.clientX, y: e.clientY };
    setZoom((z) => clampZ(z.k, z.tx + dx, z.ty + dy));
  };
  const onPointerUp = () => { drag.current = null; };

  return {
    zoom, svgRef, moved,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerLeave: onPointerUp },
    reset: () => setZoom({ k: 1, tx: 0, ty: 0 }),
  };
}

