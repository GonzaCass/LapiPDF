import { ArrowLeft, ArrowRight, Combine, Copy, FileOutput, Hash, Paperclip, Plus, RotateCcw, RotateCw, Star, Trash2, X } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import * as act from "./actions";
import { cn, fmtBytes, plural } from "./kit/lib";
import { Button, Empty, Input, Tabs } from "./kit/ui";
import { scrollToPage } from "./pages";
import { activeTab, patch, render, state, thumbUrl, type Outline, type Side, type Tab } from "./store";
import { GROUPS, TOOLS } from "./tools";

const { run } = act;
const plain = (t: string) => t.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

export function ToolsPanel() {
  const ref = useRef<HTMLInputElement>(null);
  if (!state.toolsOpen) return null;
  const doc = !!activeTab(), favorites = new Set(state.app?.favorite_tools ?? []), q = plain(state.toolsQuery.trim());
  const found = TOOLS.filter(t => !q || plain(`${t.label} ${t.keywords} ${t.group}`).includes(q));
  const sections = [["Favoritos", found.filter(t => favorites.has(t.id))] as const, ...GROUPS.map(g => [g, found.filter(t => t.group === g)] as const)].filter(([, items]) => items.length);
  return (
    <aside className="flex w-64 shrink-0 flex-col border-r bg-rail">
      <div className="p-3"><Input ref={ref} aria-label="Buscar una herramienta" placeholder="Buscar una herramienta" value={state.toolsQuery} onChange={e => patch({ toolsQuery: e.target.value })} /></div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {!sections.length && <Empty>No hay herramientas con ese nombre.</Empty>}
        {sections.map(([group, items]) => (
          <section key={group}><h2 className="px-2 pt-3 pb-1 text-[12px] font-medium text-subtle">{group}</h2>
            {items.map(t => {
              const off = t.doc && !doc, fav = favorites.has(t.id);
              return <div key={t.id} className="group flex items-center rounded-lg hover:bg-hover"><button type="button" disabled={off} title={off ? "Primero abrí un PDF" : undefined} className="flex h-9 min-w-0 flex-1 items-center gap-2.5 pl-2 text-left text-[13.5px] disabled:cursor-default disabled:opacity-45" onClick={() => run(() => { if (window.innerWidth < 1080) act.toggleTools(); return t.action(); })}><t.icon className="size-4 shrink-0 text-accent" /><span className="truncate">{t.label}</span></button><button type="button" aria-pressed={fav} aria-label={fav ? `Quitar ${t.label} de favoritos` : `Agregar ${t.label} a favoritos`} title={fav ? "Quitar de favoritos" : "Agregar a favoritos"} className={cn("grid size-8 place-items-center text-subtle opacity-0 group-hover:opacity-100 hover:text-fg focus-visible:opacity-100", fav && "text-warn opacity-100")} onClick={() => run(() => act.toggleFavorite(t.id))}><Star className={cn("size-3.5", fav && "fill-current")} /></button></div>;
            })}
          </section>
        ))}
      </div>
    </aside>
  );
}

const Thumb = memo(function Thumb({ src, page, active, single }: { src: string; page: number; active: boolean; single: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (active) ref.current?.scrollIntoView({ block: "nearest" }); }, [active]);
  return (
    <div ref={ref} className="group relative flex flex-col items-center gap-1.5">
      <button type="button" aria-label={`Ir a la página ${page + 1}`} aria-current={active ? "page" : undefined} onClick={() => scrollToPage(page)} className={cn("overflow-hidden rounded-md border-2 border-transparent bg-surface shadow-md hover:border-primary/50", active && "border-primary hover:border-primary")}><img src={src} alt="" loading="lazy" className="block min-h-20 w-34" /></button>
      {!single && <Button size="icon" variant="danger" className="absolute top-1.5 right-7 size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" aria-label={`Eliminar la página ${page + 1}`} title="Eliminar la página" onClick={() => run(() => act.deletePage(page))}><X /></Button>}
      <span className={cn("text-[12px] text-subtle tabular-nums", active && "font-semibold text-fg")}>{page + 1}</span>
    </div>
  );
});

const SIDES: { value: Side; label: string }[] = [{ value: "thumbs", label: "Páginas" }, { value: "bookmarks", label: "Índice" }, { value: "comments", label: "Notas" }, { value: "attachments", label: "Adjuntos" }];
export function Sidebar() {
  const tab = activeTab();
  if (!tab || !state.sidebarOpen || state.organizeOpen) return null;
  const q = plain(state.commentsFilter.trim()), notes = tab.comments ?? [], shown = notes.filter(c => plain(c.text).includes(q));
  const index = (items: Outline[], depth: number): React.ReactNode => items.map((it, i) => <div key={i}><button type="button" className="w-full rounded-md py-1.5 pr-2 text-left text-[13px] hover:bg-hover" style={{ paddingLeft: 8 + depth * 14 }} onClick={() => { if (typeof it.page_index === "number") scrollToPage(it.page_index); }}>{it.title}</button>{!!it.children?.length && index(it.children, depth + 1)}</div>);
  return (
    <aside className="flex w-72 shrink-0 flex-col gap-3 border-l bg-rail p-3">
      <div className="[&_button]:px-1.5"><Tabs value={state.sidebarTab} onChange={sidebarTab => patch({ sidebarTab })} options={SIDES} /></div>
      {state.sidebarTab === "thumbs" && <div className="grid grid-cols-2 gap-2"><Button size="sm" icon={<Plus />} onClick={() => run(() => act.addPage(state.currentPage + 1))}>Página</Button><Button size="sm" icon={<Combine />} onClick={() => run(act.mergePdf)}>Unir PDF</Button></div>}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {state.sidebarTab === "thumbs" && <div className="grid gap-4 py-1">{Array.from({ length: tab.page_count }, (_, i) => <Thumb key={i} page={i} src={thumbUrl(tab, i)} active={i === state.currentPage} single={tab.page_count === 1} />)}</div>}
        {state.sidebarTab === "bookmarks" && (tab.outline?.length ? index(tab.outline, 0) : <Empty>Este PDF no tiene índice.</Empty>)}
        {state.sidebarTab === "comments" && <div className="grid gap-2">
          {notes.length > 0 && <Input aria-label="Buscar en las notas" placeholder="Buscar en las notas" value={state.commentsFilter} onChange={e => patch({ commentsFilter: e.target.value })} />}
          {!shown.length && <Empty>{notes.length ? "No hay notas con ese texto." : "Todavía no hay notas. Elegí la herramienta Nota y hacé clic en la página."}</Empty>}
          {shown.map(c => <div key={c.id} className="relative rounded-lg border bg-surface text-[13px] hover:border-line-strong"><button type="button" className="selectable w-full p-3 pr-9 text-left break-words" onClick={() => scrollToPage(c.page_index)}><span className="mb-1 block text-[12px] text-subtle">Página {c.page_index + 1}</span>{c.text}</button><Button size="icon" variant="ghost" className="absolute top-1 right-1 size-7" aria-label="Eliminar la nota" onClick={() => run(() => act.deleteComment(c.id))}><X /></Button></div>)}
        </div>}
        {state.sidebarTab === "attachments" && (tab.attachments?.length ? <ul className="grid gap-2">{tab.attachments.map(a => <li key={a.index} className="flex items-center gap-2.5 rounded-lg border bg-surface p-3"><Paperclip className="size-4 shrink-0 text-accent" /><span className="min-w-0 flex-1"><span className="block text-[13px] font-medium break-all">{a.name}</span><span className="text-[12px] text-subtle">{fmtBytes(a.size_bytes)}</span></span><Button size="sm" onClick={() => run(() => act.extractAttachment(a.index))}>Guardar</Button></li>)}</ul> : <Empty>Este PDF no tiene archivos adjuntos.</Empty>)}
      </div>
    </aside>
  );
}

/** Mesa para ordenar las páginas arrastrándolas. */
export function Organizer() {
  const tab = activeTab();
  const [drag, setDrag] = useState<{ from: number; x: number; y: number; over: number | null } | null>(null);
  if (!tab || !state.organizeOpen) return null;
  const n = state.orgSelected.size;
  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b bg-rail px-4 py-2">
        <div className="mr-auto"><strong className="text-[14px] font-semibold">Organizar páginas</strong><p className="text-[12.5px] text-muted">{n ? `${plural(n, "marcada", "marcadas")} de ${tab.page_count}` : "Arrastrá una página para cambiarla de lugar."}</p></div>
        <Button size="sm" icon={<Plus />} onClick={() => run(() => act.addPage(tab.page_count))}>Página en blanco</Button><Button size="sm" icon={<Combine />} onClick={() => run(act.mergePdf)}>Unir PDF</Button><Button size="sm" icon={<Hash />} onClick={() => run(act.numberPages)}>Numerar</Button>
        <Button size="sm" icon={<FileOutput />} disabled={!n} onClick={() => run(act.extractSelected)}>Extraer</Button><Button size="sm" variant="dangerOutline" icon={<Trash2 />} disabled={!n || n >= tab.page_count} onClick={() => run(act.deleteSelected)}>Eliminar</Button><Button size="sm" variant="primary" onClick={act.toggleOrganize}>Listo</Button>
      </div>
      <div className="grid flex-1 grid-cols-[repeat(auto-fill,minmax(180px,1fr))] content-start gap-4 overflow-y-auto p-5">{Array.from({ length: tab.page_count }, (_, i) => <OrgCard key={i} tab={tab} page={i} drag={drag} setDrag={setDrag} />)}</div>
      {drag && <div style={{ left: drag.x, top: drag.y }} className="pointer-events-none fixed z-90 w-32 -translate-1/2 rotate-2 rounded-lg border-2 border-primary bg-surface p-2 shadow-2xl"><img src={thumbUrl(tab, drag.from, 0)} alt="" className="w-full bg-white" /></div>}
    </section>
  );
}
type Drag = { from: number; x: number; y: number; over: number | null } | null;
function OrgCard({ tab, page, drag, setDrag }: { tab: Tab; page: number; drag: Drag; setDrag: (d: Drag) => void }) {
  const on = state.orgSelected.has(page), moved = useRef(false);
  const toggle = () => { if (!state.orgSelected.delete(page)) state.orgSelected.add(page); render(); };
  const down = (e: React.MouseEvent) => {
    moved.current = false;
    if (e.button || (e.target as Element).closest("button, input, label")) return;
    e.preventDefault();
    let over: number | null = null;
    const move = (ev: MouseEvent) => {
      if (!moved.current && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 7) return;
      moved.current = true;
      const card = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>("[data-org]");
      over = card && Number(card.dataset.org) !== page ? Number(card.dataset.org) : null;
      setDrag({ from: page, x: ev.clientX, y: ev.clientY, over });
    };
    const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); setDrag(null); if (over !== null) { const to = over; run(() => act.movePage(page, to)); } };
    window.addEventListener("mousemove", move); window.addEventListener("mouseup", up);
  };
  const act1 = (label: string, Icon: typeof X, go: () => unknown, disabled = false) => <Button size="icon" variant="ghost" className="size-7" aria-label={`${label}, página ${page + 1}`} title={label} disabled={disabled} onClick={() => run(go)}><Icon /></Button>;
  return (
    <article data-org={page} onMouseDown={down} onClick={e => { if (!moved.current && !(e.target as Element).closest("button, input, label")) toggle(); }}
      onDoubleClick={e => { if ((e.target as Element).closest("button, input, label")) return; state.currentPage = page; act.toggleOrganize(); setTimeout(() => scrollToPage(page), 50); }}
      className={cn("cursor-grab rounded-xl border-2 border-line bg-surface p-2.5 transition-colors hover:border-line-strong", on && "border-primary bg-primary/8 hover:border-primary", drag?.from === page && "opacity-40", drag?.over === page && "border-accent bg-primary/20")}>
      <div className="grid h-48 place-items-center"><img src={thumbUrl(tab, page, 0)} alt="" loading="lazy" draggable={false} className="max-h-48 max-w-full bg-white shadow-md" /></div>
      <label className="mt-2.5 flex w-fit cursor-pointer items-center gap-2 text-[13px]"><input type="checkbox" className="size-4" checked={on} onChange={toggle} />Página {page + 1}</label>
      <div className="mt-1.5 flex justify-between">{act1("Mover antes", ArrowLeft, () => act.movePage(page, page - 1), !page)}{act1("Mover después", ArrowRight, () => act.movePage(page, page + 1), page === tab.page_count - 1)}{act1("Girar a la izquierda", RotateCcw, () => act.rotatePage(page, -1))}{act1("Girar a la derecha", RotateCw, () => act.rotatePage(page, 1))}{act1("Duplicar", Copy, () => act.duplicatePage(page))}{act1("Eliminar", Trash2, () => act.deletePage(page), tab.page_count === 1)}</div>
    </article>
  );
}
