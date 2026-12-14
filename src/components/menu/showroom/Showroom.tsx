"use client";

import React, { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { useFocusNav } from "../useFocusNav";
import type { ShowroomShot } from "@/lib/render/showroom-camera";
import { type ShowroomProps, useShowroomModel } from "./showroom-data";
import { ShowroomPage, ViewerLayout } from "./ShowroomLayouts";

/**
 * The showroom, for looking at the cars: the car in the garage, filmed in cuts as a broadcast would, with what it is;
 * the car viewer turns it by hand. Its setup is the title menu's Garage
 */
export const Showroom: React.FC<ShowroomProps> = (props) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [viewer, setViewer] = useState(false);
  const [viewerShot, setViewerShot] = useState<Extract<ShowroomShot, "viewer" | "cinematic">>("viewer");
  const model = useShowroomModel(props);
  const tp = useTranslations("menu.prompts");
  const tx = useTranslations("menu.showroom");
  const { onCamera, onNudge, onPanels } = props;

  // The camera: the filmed cuts while the page is up, the viewer's own when it is open, the whole screen for the car.
  // Closed, the title menu hands it its backdrop again
  useEffect(() => {
    onCamera({ shot: viewer ? viewerShot : "cinematic", frameX: 0, space: 1 });
  }, [onCamera, viewer, viewerShot]);

  // The doors and bonnet open in the viewer only: they shut again as it closes, or the showroom does
  useEffect(() => {
    if (!viewer || !onPanels) return;
    return () => onPanels(false);
  }, [viewer, onPanels]);

  const openViewer = () => {
    setViewerShot("viewer");
    setViewer(true);
  };
  const closeViewer = () => setViewer(false);
  useFocusNav(rootRef, {
    onBack: viewer ? closeViewer : props.onClose,
    onPrevTab: !viewer && model.cycleCar ? () => model.cycleCar!(-1) : undefined,
    onNextTab: !viewer && model.cycleCar ? () => model.cycleCar!(1) : undefined,
    onStart: props.onDrive,
    onAlt: viewer ? () => setViewerShot((s) => (s === "viewer" ? "cinematic" : "viewer")) : openViewer,
  });

  // Keys turn and zoom the viewer. The arrows move no focus there: this takes them first (capture) and marks them
  // handled, which useFocusNav leaves alone, so the viewer's buttons are reached with Tab or the pad
  useEffect(() => {
    if (!viewer) return;
    const onKey = (e: KeyboardEvent) => {
      // The browser's own shortcuts (Ctrl/Cmd with + or − to zoom, Alt with ← to go back) stay the browser's
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const step = e.shiftKey ? 0.14 : 0.06;
      switch (e.code) {
        case "ArrowLeft":
          onNudge(step, 0, 0);
          break;
        case "ArrowRight":
          onNudge(-step, 0, 0);
          break;
        case "ArrowUp":
          onNudge(0, step * 0.6, 0);
          break;
        case "ArrowDown":
          onNudge(0, -step * 0.6, 0);
          break;
        case "KeyZ":
        case "Minus":
          onNudge(0, 0, 0.08);
          break;
        case "KeyC":
        case "Equal":
          onNudge(0, 0, -0.08);
          break;
        default:
          return;
      }
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [viewer, onNudge]);

  const shared = { model, props, onViewer: openViewer, tp, tx };
  return (
    <div
      ref={rootRef}
      data-title-menu=""
      data-showroom=""
      className="lc-ui-zoom pointer-events-auto fixed inset-0 z-(--z-lc-shell) overflow-hidden text-lc-chalk"
    >
      {/* Under the layout: dragging the scene turns the car, the wheel and a pinch zoom (the layout's own controls
          sit above it and take their own presses) */}
      <OrbitSurface onNudge={onNudge} />
      {viewer ? (
        <ViewerLayout {...shared} shot={viewerShot} onShot={setViewerShot} onClose={closeViewer} />
      ) : (
        <ShowroomPage {...shared} />
      )}
    </div>
  );
};

/** The scene under the showroom: a drag turns and tilts the camera, the wheel and a two-finger pinch zoom it */
const OrbitSurface: React.FC<{ onNudge: ShowroomProps["onNudge"] }> = ({ onNudge }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const points = new Map<number, { x: number; y: number }>();
    let pinch = 0;
    const spread = () => {
      const [a, b] = [...points.values()];
      return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
    };
    const down = (e: PointerEvent) => {
      el.setPointerCapture(e.pointerId);
      points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (points.size === 2) pinch = spread();
    };
    const move = (e: PointerEvent) => {
      const p = points.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      p.x = e.clientX;
      p.y = e.clientY;
      if (points.size === 1) onNudge(-dx * 0.0065, dy * 0.0045, 0);
      else if (points.size === 2) {
        const now = spread();
        if (pinch > 0 && now > 0) onNudge(0, 0, Math.log(pinch / now));
        pinch = now;
      }
    };
    const up = (e: PointerEvent) => {
      points.delete(e.pointerId);
      pinch = points.size === 2 ? spread() : 0;
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      onNudge(0, 0, Math.max(-0.3, Math.min(0.3, e.deltaY * 0.0012)));
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("wheel", wheel);
    };
  }, [onNudge]);
  return <div ref={ref} aria-hidden className="absolute inset-0 cursor-grab touch-none active:cursor-grabbing" />;
};
