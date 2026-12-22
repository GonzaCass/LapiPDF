import { ArrowUp, Download, FolderOpen, Hand, Highlighter, Info, LayoutGrid, MessageSquare, MousePointer2, PanelRight, Pencil, PenLine, Plus, Printer, Redo2, RefreshCw, RotateCcw, RotateCw, Ruler, Save, Search, Signature, Undo2, Wrench, X, type LucideIcon } from "lucide-react";
import { useEffect } from "react";
import * as act from "./actions";
import { Dialogs } from "./Dialogs";
import { LoadingCover, PageControls, SearchBar, ToolOptions, Viewport, VirtualRuler, Welcome } from "./Document";
import { Feedback } from "./kit/feedback";
import { cn } from "./kit/lib";
import { Button } from "./kit/ui";
import { ResizeEdges, useWindowChrome, WindowControls } from "./kit/window";
import { Organizer, Sidebar, ToolsPanel } from "./Panels";
import { activeTab, patch, state, useApp, type Tool } from "./store";

const { run } = act;
const MODES: [Tool, LucideIcon, string][] = [["select", MousePointer2, "Leer"], ["hand", Hand, "Mover la vista"], ["draw", Pencil, "Lápiz"], ["highlight", Highlighter, "Resaltar"], ["comment", MessageSquare, "Nota"], ["sign", Signature, "Firmar"]];

function useShortcuts() {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase(), el = document.activeElement as HTMLElement | null, typing = !!el?.isContentEditable || el?.tagName === "INPUT", doc = activeTab();
      if (!(e.ctrlKey || e.metaKey)) { if (k === "escape" && state.searchOpen && !document.querySelector("dialog[open]")) act.closeSearch(); return; }
      const action: (() => unknown) | null | undefined = {
        s: () => act.save(e.shiftKey), g: () => act.save(e.shiftKey), o: act.openDialog, z: typing ? null : () => act.history(e.shiftKey ? "redo" : "undo"), y: typing ? null : () => act.history("redo"),
        f: () => { if (doc) patch({ searchOpen: true }); }, p: act.print, d: () => { if (doc) patch({ dialog: "props" }); }, "+": () => act.setZoom(state.zoom * 1.2), "=": () => act.setZoom(state.zoom * 1.2), "-": () => act.setZoom(state.zoom / 1.2), "0": () => act.setZoom(1),
      }[k];
      if (!action) return;
      e.preventDefault();
      if (k === "f") document.querySelector<HTMLInputElement>("[data-search]")?.focus();
      run(action);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
}

export function App() {
  const s = useApp(), tab = activeTab(), maximized = useWindowChrome();
  useShortcuts();
  const on = "border-primary/50 bg-primary/14 text-fg hover:bg-primary/20 [&_svg]:text-accent";
  const icon = (label: string, Icon: LucideIcon, go: () => unknown, off = !tab, active = false) => <Button size="icon" variant="ghost" aria-label={label} title={label} aria-pressed={active || undefined} disabled={off} className={cn(active && on)} onClick={() => run(go)}><Icon /></Button>;
  return (
    <>
      <ResizeEdges maximized={maximized} />
      <div className="flex h-full flex-col">
        <header data-drag className="flex h-12 shrink-0 items-center gap-2 border-b bg-rail px-2.5">
          <img src="/icon.png" alt="LapiPDF" className="mx-1 size-6.5" />
          <Button size="sm" icon={<FolderOpen />} title="Abrir (Ctrl+O)" onClick={() => run(act.openDialog)}>Abrir</Button>
          {tab && <><Button size="sm" variant={tab.modified ? "primary" : "outline"} icon={<Save />} title="Guardar (Ctrl+S)" onClick={() => run(() => act.save())}>Guardar</Button><Button size="sm" variant="ghost" icon={<Download />} onClick={() => patch({ dialog: "export" })}>Exportar</Button><Button size="sm" variant="ghost" icon={<Printer />} title="Imprimir (Ctrl+P)" onClick={() => run(act.print)}>Imprimir</Button></>}
          <div data-drag className="flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto pl-2 [scrollbar-width:none]">{tab && <>{s.app!.tabs.map(t => { const dirty = t.modified || s.placedSigs.some(p => p.tabId === t.id); return <div key={t.id} className={cn("flex h-8 max-w-56 min-w-24 items-center rounded-lg text-[13px] text-muted hover:bg-hover", t.id === tab.id && "bg-raised font-medium text-fg")}><button type="button" className="min-w-0 flex-1 truncate pl-3 text-left" title={t.path || t.title} onClick={() => run(() => act.selectTab(t.id))}>{dirty && <span className="text-warn" title="Tiene cambios sin guardar">● </span>}{t.title}</button><button type="button" aria-label={`Cerrar ${t.title}`} className="mx-1 grid size-6 shrink-0 place-items-center rounded-md hover:bg-hover hover:text-fg" onClick={() => run(() => act.closeTab(t.id))}><X className="size-3.5" /></button></div>; })}<Button size="icon" variant="ghost" aria-label="Abrir otro PDF" title="Abrir otro PDF" onClick={() => run(act.openDialog)}><Plus /></Button></>}</div>
          {s.update?.has_update ? <Button size="sm" variant="primary" icon={<ArrowUp />} onClick={() => patch({ dialog: "update" })}>Actualizar a {s.update.latest_version}</Button> : icon("Buscar actualizaciones", RefreshCw, () => act.checkUpdates(), false)}
          <select aria-label="Tema" className="h-8 rounded-lg border border-line-strong bg-surface px-2 text-[13px] outline-none focus-visible:border-primary" value={s.themePref} onChange={e => run(() => act.chooseTheme(e.target.value))}><option value="system">Como Windows</option><option value="dark">Oscuro</option><option value="light">Claro</option><option value="sepia">Sepia</option><option value="night">Noche</option></select>
          <WindowControls maximized={maximized} />
        </header>
        <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b bg-rail px-2.5 py-1.5">
          <Button size="sm" aria-pressed={s.toolsOpen} icon={<Wrench />} className={cn(s.toolsOpen && on)} onClick={act.toggleTools}>Herramientas</Button>
          {icon("Deshacer (Ctrl+Z)", Undo2, () => act.history("undo"), !tab?.can_undo)}{icon("Rehacer (Ctrl+Y)", Redo2, () => act.history("redo"), !tab?.can_redo)}
          {tab && <div className="mx-auto flex items-center gap-1.5">
            {!s.organizeOpen && <><div role="group" aria-label="Modo" className="flex gap-0.5 rounded-lg border bg-surface p-0.5">{MODES.map(([tool, Icon, label]) => <button key={tool} type="button" aria-pressed={s.tool === tool} aria-label={label} title={label} onClick={() => act.setTool(tool)} className={cn("flex h-7.5 items-center gap-1.5 rounded-md px-2.5 text-[13px] text-muted hover:text-fg [&_svg]:size-4", s.tool === tool && "bg-raised font-medium text-fg [&_svg]:text-accent")}><Icon />{tool !== "hand" && <span className="max-[1200px]:hidden">{label}</span>}</button>)}</div>
              <Button size="sm" icon={<Ruler />} aria-pressed={s.rulerVisible} title="Regla" className={cn(s.rulerVisible && on)} onClick={act.toggleRuler}><span className="max-[1200px]:hidden">Regla</span></Button></>}
            <Button size="sm" icon={<LayoutGrid />} aria-pressed={s.organizeOpen} title="Organizar páginas" className={cn(s.organizeOpen && on)} onClick={act.toggleOrganize}>Organizar</Button>
            {!s.organizeOpen && <Button size="sm" variant={s.tool === "edit" ? "outline" : "primary"} icon={<PenLine />} aria-pressed={s.tool === "edit"} className={cn(s.tool === "edit" && on)} onClick={() => act.setTool(s.tool === "edit" ? "select" : "edit")}>{s.tool === "edit" ? "Editando" : "Editar texto"}</Button>}
          </div>}
          {tab && <div className="flex">{icon("Buscar (Ctrl+F)", Search, () => (s.searchOpen ? act.closeSearch() : patch({ searchOpen: true })), s.organizeOpen, s.searchOpen)}{icon("Girar la vista a la izquierda", RotateCcw, () => act.rotate(-90))}{icon("Girar la vista a la derecha", RotateCw, () => act.rotate(90))}{icon("Propiedades (Ctrl+D)", Info, () => patch({ dialog: "props" }))}{icon("Panel de páginas y notas", PanelRight, act.toggleSidebar, s.organizeOpen, s.sidebarOpen && !s.organizeOpen)}</div>}
        </div>
        <div className="flex min-h-0 flex-1">
          <ToolsPanel />
          <main className="flex min-w-0 flex-1 flex-col"><ToolOptions /><div id="surface" className="relative flex min-h-0 flex-1 flex-col overflow-hidden"><Welcome /><Viewport /><Organizer /><VirtualRuler /><PageControls /><SearchBar /><LoadingCover /></div></main>
          <Sidebar />
        </div>
      </div>
      <Dialogs />
      <Feedback />
    </>
  );
}
