/** Shared zoom/pan behavior for the map cards: wheel zoom at the cursor,
 * single-pointer drag pan, and two-finger pinch zoom anchored at the pinch
 * midpoint. Transform is in viewBox units: screen = geo * k + (tx, ty). Zoom
 * never rotates, so any angle computed in the geo frame is zoom-invariant.
 * `moved` distinguishes drags/pinches from clicks (pointer capture engages
 * only after a 3 px threshold so glyph click handlers keep working). */
import { useEffect, useRef, useState } from "react";
import type { RegionView } from "./projection";

const K_MIN = 1, K_MAX = 12;

export function useMapZoom(view: RegionView, resetKey: unknown) {
  const [zoom, setZoom] = useState({ k: 1, tx: 0, ty: 0 });
  const svgRef = useRef<SVGSVGElement | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const moved = useRef(false);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; midX: number; midY: number } | null>(null);

  useEffect(() => {
    setZoom({ k: 1, tx: 0, ty: 0 });
    pointers.current.clear();
    pinch.current = null;
    drag.current = null;
  }, [resetKey]);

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
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      // second finger down: switch from pan to pinch; a pinch is never a click
      const [a, b] = [...pointers.current.values()];
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y),
        midX: (a.x + b.x) / 2, midY: (a.y + b.y) / 2 };
      drag.current = null;
      moved.current = true;
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    } else if (pointers.current.size === 1) {
      // do NOT capture here: capture retargets the eventual click to the svg,
      // which would bypass glyph onClick/stopPropagation entirely
      drag.current = { x: e.clientX, y: e.clientY };
      moved.current = false;
    }
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (pointers.current.has(e.pointerId)) {
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = view.vb[0] / rect.width, sy = view.vb[1] / rect.height;

    if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const midX = (a.x + b.x) / 2, midY = (a.y + b.y) / 2;
      const p = pinch.current;
      const s = p.dist > 0 ? dist / p.dist : 1;
      const mx = (midX - rect.left) * sx, my = (midY - rect.top) * sy;
      setZoom((z) => {
        const k = Math.min(K_MAX, Math.max(K_MIN, z.k * s));
        const eff = k / z.k; // actual factor after clamping
        return clampZ(
          k,
          mx - (mx - z.tx) * eff + (midX - p.midX) * sx,
          my - (my - z.ty) * eff + (midY - p.midY) * sy,
        );
      });
      pinch.current = { dist, midX, midY };
      return;
    }

    if (!drag.current) return;
    const dxc = e.clientX - drag.current.x, dyc = e.clientY - drag.current.y;
    if (Math.abs(dxc) + Math.abs(dyc) > 3) moved.current = true;
    if (!moved.current) return;
    // capture only once an actual drag starts, so the pan survives leaving the svg
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    drag.current = { x: e.clientX, y: e.clientY };
    setZoom((z) => clampZ(z.k, z.tx + dxc * sx, z.ty + dyc * sy));
  };

  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size === 1) {
      // one finger lifted mid-pinch: continue as a pan from the survivor
      const [rest] = [...pointers.current.values()];
      drag.current = { x: rest.x, y: rest.y };
    } else {
      drag.current = null;
    }
  };

  return {
    zoom, svgRef, moved,
    handlers: {
      onPointerDown, onPointerMove, onPointerUp,
      onPointerLeave: onPointerUp, onPointerCancel: onPointerUp,
    },
    reset: () => setZoom({ k: 1, tx: 0, ty: 0 }),
  };
}
