import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, FileText, LoaderCircle, Minus, Plus, RotateCcw, RotateCw, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as act from "./actions";
import { cn } from "./kit/lib";
import { Button, Input } from "./kit/ui";
import { loadBlocksForVisiblePages, renderPages, scrollToPage } from "./pages";
import { RULER_H, RULER_W } from "./ruler";
import { activeTab, patch, render, state, type Rgba } from "./store";

const { run } = act;
const SELECT = "h-8 rounded-lg border border-line-strong bg-rail px-2 text-[13px] outline-none focus:border-primary/60";

export function Viewport() {
  const tab = activeTab(), ref = useRef<HTMLDivElement>(null), hidden = !tab || state.organizeOpen;
  // Las páginas se dibujan cuando el panel ya tiene su ancho final.
  useLayoutEffect(() => { const t = activeTab(); if (t && !state.organizeOpen) renderPages(t); }, [state.pagesKey]);
  useEffect(() => {
    const vp = ref.current!;
    let from: [number, number, number, number] | null = null, timer = 0;
    // Al cambiar el ancho del panel, la página se vuelve a ajustar (salvo mientras se edita un texto).
    let width = vp.clientWidth, resizing = 0;
    const observer = new ResizeObserver(() => {
      clearTimeout(resizing);
      resizing = window.setTimeout(() => {
        const t = activeTab();
        if (!t || state.organizeOpen || state.zoomMode !== "fit-width" || state.activeEditor || !vp.clientWidth || Math.abs(vp.clientWidth - width) < 12) return;
        width = vp.clientWidth; renderPages(t); render();
      }, 180);
    });
    observer.observe(vp);
    const down = (e: MouseEvent) => { if (state.tool !== "hand" || e.button) return; from = [e.clientX, e.clientY, vp.scrollLeft, vp.scrollTop]; vp.classList.add("grabbing"); };
    const move = (e: MouseEvent) => { if (from) vp.scrollTo(from[2] - (e.clientX - from[0]), from[3] - (e.clientY - from[1])); };
    const up = () => { from = null; vp.classList.remove("grabbing"); };
    const scroll = () => {
      if (!activeTab()) return;
      const box = vp.getBoundingClientRect(), middle = box.top + box.height * 0.4;
      let best = state.currentPage, distance = Infinity;
      for (const page of vp.querySelectorAll<HTMLElement>(".page-wrapper")) { const r = page.getBoundingClientRect(), d = Math.abs(r.top + r.height / 2 - middle); if (d < distance) { distance = d; best = Number(page.dataset.page); } }
      if (best !== state.currentPage) patch({ currentPage: best });
      if (state.tool === "edit") { clearTimeout(timer); timer = window.setTimeout(loadBlocksForVisiblePages, 120); }
    };
    const wheel = (e: WheelEvent) => { if (!e.ctrlKey) return; e.preventDefault(); act.setZoom(state.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15)); };
    vp.addEventListener("mousedown", down); vp.addEventListener("scroll", scroll); vp.addEventListener("wheel", wheel, { passive: false });
    window.addEventListener("mousemove", move); window.addEventListener("mouseup", up);
    return () => { observer.disconnect(); clearTimeout(resizing); vp.removeEventListener("mousedown", down); vp.removeEventListener("scroll", scroll); vp.removeEventListener("wheel", wheel); window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); };
  }, []);
  return <div ref={ref} id="viewport" hidden={hidden} className={cn("min-h-0 flex-1 overflow-auto bg-bg", state.tool === "hand" && "hand-mode")}><div id="pages" className="flex min-w-fit flex-col items-center gap-5 px-6.5 pt-6.5 pb-22" /></div>;
}

const COLORS: Rgba[] = [[20, 22, 28, 255], [37, 99, 235, 255], [229, 72, 77, 255], [22, 163, 74, 255], [245, 158, 11, 255]];
const MARKERS: Rgba[] = [[255, 224, 66, 115], [82, 224, 145, 110], [255, 128, 171, 110], [96, 179, 255, 110]];
const STAMPS: [string, Rgba][] = [["APROBADO", [22, 163, 74, 255]], ["CONFIDENCIAL", [220, 38, 38, 255]], ["BORRADOR", [217, 119, 6, 255]], ["REVISADO", [37, 99, 235, 255]]];
export const Swatches = ({ colors, value, onPick }: { colors: readonly string[]; value: string; onPick: (i: number) => void }) => (
  <div role="radiogroup" aria-label="Color" className="flex gap-1.5">{colors.map((c, i) => <button key={c} type="button" role="radio" aria-checked={c === value} aria-label={`Color ${i + 1}`} onClick={() => onPick(i)} style={{ background: c }} className={cn("size-5.5 rounded-full border-2 border-line-strong", c === value && "ring-2 ring-primary ring-offset-2 ring-offset-rail")} />)}</div>
);
const css = (c: Rgba) => `rgb(${c[0]},${c[1]},${c[2]})`;

/** Opciones de la herramienta elegida. */
export function ToolOptions() {
  const s = state, hint = (text: string) => <span className="min-w-0 text-muted">{text}</span>;
  if (!activeTab() || s.organizeOpen || s.tool === "select" || s.tool === "hand") return null;
  const body = {
    edit: <>{hint("Clic en un texto para cambiarlo, doble clic en un lugar vacío para agregar. Enter confirma, Esc cancela.")}</>,
    draw: null, line: null, rect: null,
    highlight: <><Swatches colors={MARKERS.map(css)} value={css(s.highlightRgba)} onPick={i => patch({ highlightRgba: MARKERS[i] })} />{hint("Arrastrá sobre lo que quieras resaltar.")}</>,
    stamp: <>{STAMPS.map(([label, color]) => <Button key={label} size="sm" aria-pressed={s.stampLabel === label} className={cn(s.stampLabel === label && "border-primary bg-primary/14")} onClick={() => patch({ stampLabel: label, stampColor: color })}>{label}</Button>)}{hint("Hacé clic en la página.")}</>,
    sign: <>
      {s.app?.signatures?.map(sig => { const on = sig.id === (s.selectedSigId ?? s.app!.signatures![0].id); return <span key={sig.id} className={cn("flex h-9 items-center rounded-lg border-2 bg-white", on ? "border-primary" : "border-line-strong")}><button type="button" aria-label="Usar esta firma" aria-pressed={on} className="h-full px-2" onClick={() => patch({ selectedSigId: sig.id })}><img src={sig.data_url} alt="" className="h-6 max-w-22 object-contain" /></button><button type="button" aria-label="Eliminar esta firma" title="Eliminar esta firma" className="grid h-full w-6 place-items-center text-zinc-500 hover:text-danger" onClick={() => run(() => act.deleteSignature(sig.id))}><X className="size-3.5" /></button></span>; })}
      <Button size="sm" icon={<Plus />} onClick={() => patch({ dialog: "sign" })}>Crear firma</Button>{hint(s.app?.signatures?.length ? "Hacé clic en la página para ponerla." : "Primero creá tu firma.")}
    </>,
    comment: <>{hint("Hacé clic en la página donde va la nota.")}</>,
    redact: <>{hint("Arrastrá sobre lo que quieras ocultar. El texto de abajo se elimina de verdad, no queda tapado.")}</>,
    measure: <><select aria-label="Unidad" className={SELECT} value={s.measureUnit} onChange={e => patch({ measureUnit: e.target.value })}><option value="mm">mm</option><option value="cm">cm</option><option value="in">pulgadas</option><option value="pt">puntos</option></select>{hint("Arrastrá entre dos puntos.")}</>,
  }[s.tool] ?? <>
    <Swatches colors={COLORS.map(css)} value={css(s.drawColor)} onPick={i => patch({ drawColor: COLORS[i] })} />
    <label className="flex items-center gap-2 text-muted">Grosor<input type="range" min={1} max={12} step={0.5} value={s.strokeWidth} className="w-28" onChange={e => patch({ strokeWidth: Number(e.target.value) })} /><span className="w-12 text-fg tabular-nums">{s.strokeWidth} pt</span></label>
  </>;
  const names = { edit: "Editar texto", draw: "Lápiz", line: "Línea", rect: "Rectángulo", highlight: "Resaltar", stamp: "Sello", sign: "Firmar", comment: "Nota", redact: "Censurar", measure: "Medir" };
  return <div className="flex min-h-12 shrink-0 items-center gap-3 border-b bg-rail px-4 py-1.5 text-[13px]"><strong className="font-semibold">{names[s.tool]}</strong>{body}<Button size="sm" className="ml-auto" onClick={() => act.setTool("select")}>Listo</Button></div>;
}

export function PageControls() {
  const tab = activeTab();
  const [text, setText] = useState<string | null>(null);
  if (!tab || state.organizeOpen) return null;
  const steps = [0.5, 0.75, 1, 1.25, 1.5, 2], fit = state.zoomMode === "fit-width", known = steps.includes(state.zoom);
  const icon = "rounded-full";
  return (
    <div className="absolute bottom-4.5 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1 rounded-full border border-line-strong bg-surface px-2 py-1 text-[13px] shadow-xl">
      <Button size="icon" variant="ghost" className={icon} aria-label="Página anterior" disabled={!state.currentPage} onClick={() => scrollToPage(state.currentPage - 1)}><ChevronLeft /></Button>
      <input aria-label="Página" inputMode="numeric" className="h-7 w-10 rounded-md border border-line-strong bg-rail text-center tabular-nums outline-none focus:border-primary" value={text ?? state.currentPage + 1} onChange={e => setText(e.target.value)} onBlur={() => setText(null)} onKeyDown={e => { if (e.key !== "Enter") return; const n = parseInt(text ?? "", 10); if (n) scrollToPage(n - 1); setText(null); }} />
      <span className="px-1 whitespace-nowrap text-muted tabular-nums">de {tab.page_count}</span>
      <Button size="icon" variant="ghost" className={icon} aria-label="Página siguiente" disabled={state.currentPage >= tab.page_count - 1} onClick={() => scrollToPage(state.currentPage + 1)}><ChevronRight /></Button>
      <span className="mx-1 h-5 w-px bg-line-strong" />
      <Button size="icon" variant="ghost" className={icon} aria-label="Alejar" title="Alejar (Ctrl -)" onClick={() => act.setZoom(state.zoom / 1.2)}><Minus /></Button>
      <select aria-label="Zoom" className="h-7 rounded-md bg-surface text-center outline-none focus-visible:ring-2 focus-visible:ring-primary" value={fit ? "fit-width" : state.zoom} onChange={e => act.setZoom(e.target.value === "fit-width" ? "fit-width" : Number(e.target.value))}>
        <option value="fit-width">Ajustar ancho</option>{!fit && !known && <option value={state.zoom}>{Math.round(state.zoom * 100)}%</option>}{steps.map(z => <option key={z} value={z}>{z * 100}%</option>)}
      </select>
      <Button size="icon" variant="ghost" className={icon} aria-label="Acercar" title="Acercar (Ctrl +)" onClick={() => act.setZoom(state.zoom * 1.2)}><Plus /></Button>
    </div>
  );
}

export function SearchBar() {
  const ref = useRef<HTMLInputElement>(null), open = state.searchOpen && !!activeTab() && !state.organizeOpen;
  useEffect(() => { if (open) { ref.current?.focus(); ref.current?.select(); } }, [open]);
  if (!open) return null;
  const n = state.searchMatches.length;
  return (
    <div className="absolute top-3 right-5 z-40 flex items-center gap-1 rounded-xl border border-line-strong bg-surface p-1.5 shadow-xl">
      <Input ref={ref} className="h-8 w-60" data-search placeholder="Buscar en el documento" aria-label="Buscar en el documento" value={state.searchQuery} onChange={e => run(() => act.search(e.target.value))} onKeyDown={e => { if (e.key === "Enter") act.stepSearch(e.shiftKey ? -1 : 1); }} />
      <span role="status" className="min-w-16 px-1.5 text-center text-[12.5px] text-muted tabular-nums">{state.searchQuery.trim() ? (n ? `${state.activeMatch + 1} de ${n}` : "Sin resultados") : ""}</span>
      <Button size="icon" variant="ghost" aria-label="Resultado anterior" disabled={!n} onClick={() => act.stepSearch(-1)}><ChevronUp /></Button>
      <Button size="icon" variant="ghost" aria-label="Resultado siguiente" disabled={!n} onClick={() => act.stepSearch(1)}><ChevronDown /></Button>
      <Button size="icon" variant="ghost" aria-label="Cerrar la búsqueda" onClick={act.closeSearch}><X /></Button>
    </div>
  );
}

export function VirtualRuler() {
  const ref = useRef<HTMLDivElement>(null), visible = state.rulerVisible && !!activeTab() && !state.organizeOpen;
  const turn = (angle: number) => { const a = ((angle % 360) + 360) % 360; patch({ rulerAngle: a > 180 ? a - 360 : a }); };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => { e.preventDefault(); e.stopPropagation(); turn(state.rulerAngle + (e.deltaY > 0 ? 1 : -1) * (e.shiftKey ? 1 : 5)); };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [visible]);
  if (!visible) return null;
  const drag = (e: React.MouseEvent) => {
    if ((e.target as Element).closest("button")) return;
    e.preventDefault();
    const x = state.rulerX - e.clientX, y = state.rulerY - e.clientY;
    const move = (ev: MouseEvent) => patch({ rulerX: x + ev.clientX, rulerY: y + ev.clientY });
    const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); };
    window.addEventListener("mousemove", move); window.addEventListener("mouseup", up);
  };
  const ticks = "pointer-events-none absolute inset-x-0 h-3.5 bg-[repeating-linear-gradient(to_right,currentColor_0_1px,transparent_1px_10px)] opacity-45";
  return (
    <div ref={ref} onMouseDown={drag} style={{ left: state.rulerX, top: state.rulerY, width: RULER_W, height: RULER_H, transform: `translate(-50%,-50%) rotate(${state.rulerAngle}deg)` }} className="absolute z-36 flex cursor-grab items-center justify-center gap-2 rounded-md border-2 border-primary/60 bg-surface/88 shadow-xl active:cursor-grabbing">
      <i className={cn(ticks, "top-0 [clip-path:inset(0_0_40%_0)]")} /><i className={cn(ticks, "bottom-0 [clip-path:inset(40%_0_0_0)]")} />
      <Button size="icon" aria-label="Girar a la izquierda" className="bg-surface" onClick={() => turn(state.rulerAngle - 15)}><RotateCcw /></Button>
      <Button size="sm" title="Enderezar" className="w-16 bg-surface tabular-nums" onClick={() => turn(0)}>{Math.round(state.rulerAngle)}°</Button>
      <Button size="icon" aria-label="Girar a la derecha" className="bg-surface" onClick={() => turn(state.rulerAngle + 15)}><RotateCw /></Button>
    </div>
  );
}

export function Welcome() {
  if (activeTab() || !state.app) return null;
  const recent = state.app.recent_files?.slice(0, 6) ?? [];
  return (
    <section className="grid flex-1 place-items-center overflow-y-auto p-8">
      <div className="w-full max-w-xl animate-enter">
        <img src="/icon.png" alt="" className="size-16" />
        <h1 className="mt-4 text-3xl font-semibold">Abrí un PDF para empezar</h1>
        <p className="mt-2 text-[15px] text-muted">También podés arrastrarlo hasta esta ventana. Todo se hace en tu PC.</p>
        <div className="mt-6 flex gap-2.5"><Button size="lg" variant="primary" onClick={() => run(act.openDialog)}>Abrir PDF</Button><Button size="lg" onClick={() => run(act.openSample)}>Ver un ejemplo</Button></div>
        {recent.length > 0 && <div className="mt-9"><h2 className="mb-2 text-[13.5px] font-semibold text-muted">Recientes</h2><ul className="divide-y rounded-xl border bg-surface">{recent.map(p => <li key={p}><button type="button" className="flex w-full items-center gap-3 px-4 py-2.5 text-left first:rounded-t-xl last:rounded-b-xl hover:bg-hover" onClick={() => run(() => act.openPath(p))}><FileText className="size-4.5 shrink-0 text-accent" /><span className="min-w-0"><span className="block truncate text-[13.5px] font-medium">{p.split(/[\\/]/).pop()}</span><span className="block truncate text-[12px] text-subtle">{p}</span></span></button></li>)}</ul></div>}
      </div>
    </section>
  );
}

export const LoadingCover = () => state.loading && <div role="status" className="absolute inset-0 z-50 grid place-items-center bg-bg/70 backdrop-blur-xs"><div className="flex items-center gap-3 rounded-xl border border-line-strong bg-surface px-5 py-4 text-[14px] shadow-xl"><LoaderCircle className="size-5 animate-spin text-accent" />{state.loading}</div></div>;
