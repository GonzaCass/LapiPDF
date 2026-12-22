import { useSyncExternalStore } from "react";

export type Rgba = [number, number, number, number];
export type Rect = { left: number; top: number; right: number; bottom: number };
export type Outline = { title: string; page_index?: number | null; children?: Outline[] };
export type Comment = { id: string; page_index: number; norm_x: number; norm_y: number; text: string };
export type Tab = {
  id: string; title: string; path?: string | null; page_count: number; page_sizes: { width_pt: number; height_pt: number }[]; revision: number; modified: boolean; can_undo: boolean; can_redo: boolean;
  outline?: Outline[]; comments?: Comment[]; attachments?: { index: number; name: string; size_bytes: number }[];
  metadata: { title?: string; author?: string; subject?: string; producer?: string; pdf_version?: string; page_count: number; is_encrypted: boolean };
};
export type Signature = { id: string; data_url: string };
export type AppData = { tabs: Tab[]; active_tab_id?: string | null; recent_files?: string[]; favorite_tools?: string[]; signatures?: Signature[]; theme?: string };
export type FontInfo = { font_family?: string; font_size_pt: number; color_rgba: Rgba; is_bold?: boolean; is_italic?: boolean; is_serif?: boolean; is_mono?: boolean };
export type Block = FontInfo & { font_name?: string; is_native?: boolean; text: string; rect: Rect; object_index: number; group_indices?: number[] };
export type TextStyle = { font_name: string; is_bold: boolean; is_italic: boolean; is_serif: boolean; is_mono: boolean };
export type PlacedSig = { uid: string; tabId: string; pageIdx: number; left: number; top: number; width: number; height: number; dataUrl: string };
export type Tool = "select" | "hand" | "draw" | "line" | "rect" | "highlight" | "stamp" | "sign" | "edit" | "comment" | "redact" | "measure";
export type Side = "thumbs" | "bookmarks" | "comments" | "attachments";
export type Dialog = "export" | "props" | "sign" | "update";
export type UpdateInfo = { has_update: boolean; latest_version: string; current_version: string; notes?: string; installer_url?: string; portable_url?: string };
export type Reply = { state: AppData; changed?: boolean; blocks?: Block[]; path?: string; folder?: string; count?: number; saved_path?: string; added_pages?: number; data_url?: string; signature?: Signature; password_required?: string; password_error?: string };

const initial = {
  app: null as AppData | null, themePref: "system", tool: "select" as Tool,
  /** Estilo del último texto editado: el texto nuevo sigue con esa misma fuente, tamaño y color. */
  lastTextStyle: null as (FontInfo & { style: TextStyle }) | null,
  toolsOpen: window.innerWidth >= 1080, toolsQuery: "", sidebarOpen: true, sidebarTab: "thumbs" as Side, commentsFilter: "", organizeOpen: false, orgSelected: new Set<number>(),
  measureUnit: "mm", drawColor: [37, 99, 235, 255] as Rgba, strokeWidth: 2.5, highlightRgba: [255, 224, 66, 115] as Rgba, stampLabel: "APROBADO", stampColor: [22, 163, 74, 255] as Rgba,
  selectedSigId: null as string | null, sigWidthNorm: 0.24,
  /** Firmas e imágenes que todavía se pueden mover; se fijan solas al guardar, exportar o imprimir. */
  placedSigs: [] as PlacedSig[],
  rulerVisible: false, rulerX: 0, rulerY: 0, rulerAngle: 0, rulerInitialized: false,
  zoomMode: "fit-width" as "fit-width" | "custom", zoom: 1, rotation: 0, currentPage: 0,
  searchOpen: false, searchQuery: "", searchMatches: [] as { page_index: number; rects: Rect[] }[], activeMatch: -1,
  blocksByPage: new Map<string, Block[]>(), activeEditor: null as { commit: (text?: string) => Promise<void>; cancel: () => void } | null,
  dialog: null as Dialog | null, update: null as UpdateInfo | null, password: null as { path: string; error?: string } | null,
  prompt: null as { title: string; label: string; initial: string; ok: string; resolve: (text: string | null) => void } | null,
  loading: null as string | null,
  /** Cambia cuando hay que volver a dibujar todas las páginas. */
  pagesKey: 0, baseRevision: 0, pageRevision: new Map<number, number>(),
};
export const state = initial;

let version = 0;
const listeners = new Set<() => void>();
/** El estado se modifica directo y después se llama a render() para avisarle a React. */
export function render() { version++; listeners.forEach(f => f()); }
/** Además de la interfaz, vuelve a dibujar las páginas del documento. */
export function renderAll() {
  const tab = activeTab();
  if (!tab) { state.organizeOpen = false; state.rulerVisible = false; }
  state.baseRevision = tab?.revision ?? 0;
  state.pageRevision.clear();
  state.pagesKey++;
  render();
}
export function useApp() { useSyncExternalStore(cb => { listeners.add(cb); return () => listeners.delete(cb); }, () => version); return state; }
export function patch(values: Partial<typeof initial>) { Object.assign(state, values); render(); }

export async function api<T = Reply>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined ? { method } : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "No se pudo completar.");
  return data;
}
/** POST que devuelve el estado nuevo de la app. */
export async function post(path: string, body?: unknown): Promise<Reply> { const res = await api("POST", "/api/" + path, body); if (res.state) state.app = res.state; return res; }

export const activeTab = () => state.app?.tabs.find(t => t.id === state.app!.active_tab_id) ?? null;
export const inverted = () => (document.documentElement.dataset.theme === "night" ? 1 : 0);
export const showLoading = (text: string) => patch({ loading: text });
export const hideLoading = () => { if (state.loading) patch({ loading: null }); };
export const askText = (title: string, label: string, ok: string, initial = "") => new Promise<string | null>(resolve => patch({ prompt: { title, label, initial, ok, resolve } }));
export const thumbUrl = (tab: Tab, page: number, rotation = state.rotation) => `/thumb/${tab.id}/${page}?rot=${rotation}&inv=${inverted()}&rev=${state.pageRevision.get(page) ?? state.baseRevision}`;
