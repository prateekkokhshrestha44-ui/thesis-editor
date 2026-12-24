import { useEffect, useRef, useState, type RefObject } from "react";
import * as pdfjs from "pdfjs-dist";
// @ts-ignore the worker is bundled into the app, so it needs no separate file
import PdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker&inline";
import type { Spot } from "./synctex";

pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker();

export type Marker = Spot & { id: number };

type Props = {
  data: Uint8Array;
  marker: Marker | null;
  onPick: (page: number, x: number, y: number) => void;
  onJump: () => void;
};

type Size = { width: number; height: number }; // in PDF points

// One page. It is only drawn while it is near the screen, to save memory.
function Page({
  doc,
  number,
  size,
  scale,
  root,
  marker,
  onPick,
}: {
  doc: pdfjs.PDFDocumentProxy;
  number: number;
  size: Size;
  scale: number;
  root: RefObject<HTMLDivElement | null>;
  marker: Marker | null;
  onPick: Props["onPick"];
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(number <= 2);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const watcher = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      root: root.current,
      rootMargin: "800px 0px",
    });
    watcher.observe(element);
    return () => watcher.disconnect();
  }, [root]);

  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    if (!near) {
      target.width = target.height = 0;
      return;
    }
    let cancelled = false;
    let task: pdfjs.RenderTask | null = null;
    doc.getPage(number).then((page) => {
      if (cancelled) return;
      const ratio = window.devicePixelRatio || 1;
      const viewport = page.getViewport({ scale: scale * ratio });
      target.width = Math.floor(viewport.width);
      target.height = Math.floor(viewport.height);
      task = page.render({ canvas: target, viewport });
      task.promise.catch(() => {}); // cancelling is not a failure
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, number, scale, near]);

  const here = marker && marker.page === number ? marker : null;

  return (
    <div
      ref={box}
      className="page"
      data-page={number}
      style={{ width: size.width * scale, height: size.height * scale }}
      onDoubleClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        onPick(number, (e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale);
      }}
    >
      <canvas ref={canvas} style={{ width: "100%", height: "100%" }} />
      {here && (
        <div
          key={here.id}
          className="marker"
          style={{
            left: here.x * scale - 4,
            top: here.y * scale - 2,
            width: here.w * scale + 8,
            height: here.h * scale + 4,
          }}
        />
      )}
    </div>
  );
}

export default function PdfView({ data, marker, onPick, onJump }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<Size[]>([]);
  const [width, setWidth] = useState(600);
  const [zoom, setZoom] = useState(1);

  // load the new PDF; the old one stays on screen until it is ready
  useEffect(() => {
    let cancelled = false;
    const task = pdfjs.getDocument({ data: data.slice() }); // pdf.js takes ownership of the bytes
    task.promise.then(async (loaded) => {
      const found: Size[] = [];
      for (let i = 1; i <= loaded.numPages; i++) {
        const view = (await loaded.getPage(i)).getViewport({ scale: 1 });
        found.push({ width: view.width, height: view.height });
      }
      if (cancelled) {
        task.destroy();
        return;
      }
      setDoc((old) => {
        if (old && old.loadingTask !== task) setTimeout(() => old.loadingTask.destroy(), 1000);
        return loaded;
      });
      setSizes(found);
    }, () => {});
    return () => {
      cancelled = true;
    };
  }, [data]);

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const watcher = new ResizeObserver(() => setWidth(element.clientWidth));
    watcher.observe(element);
    setWidth(element.clientWidth);
    return () => watcher.disconnect();
  }, []);

  // the widest page fills the panel at 100%
  const widest = Math.max(1, ...sizes.map((s) => s.width));
  const scale = (Math.max(200, width - 32) / widest) * zoom;

  // bring the marked place into view
  useEffect(() => {
    const element = root.current;
    if (!marker || !element || !doc) return;
    const page = element.querySelector<HTMLElement>(`[data-page="${marker.page}"]`);
    if (!page) return;
    element.scrollTo({
      top: page.offsetTop + marker.y * scale - element.clientHeight / 3,
      behavior: "smooth",
    });
    // only when a new marker is set, not when the zoom changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marker?.id]);

  return (
    <div className="pdfview">
      <div className="pdfbar">
        <button onClick={onJump} title="Show the cursor line in the PDF (Ctrl+J)">
          Jump to PDF
        </button>
        <span className="hint">Double-click the PDF to jump to its code</span>
        <span className="space" />
        <button onClick={() => setZoom(Math.max(0.5, +(zoom - 0.1).toFixed(2)))} title="Zoom out">−</button>
        <button onClick={() => setZoom(1)} title="Fit to width">{Math.round(zoom * 100)}%</button>
        <button onClick={() => setZoom(Math.min(3, +(zoom + 0.1).toFixed(2)))} title="Zoom in">+</button>
      </div>
      <div className="pages" ref={root}>
        {doc &&
          sizes.map((size, index) => (
            <Page
              key={index}
              doc={doc}
              number={index + 1}
              size={size}
              scale={scale}
              root={root}
              marker={marker}
              onPick={onPick}
            />
          ))}
      </div>
    </div>
  );
}
