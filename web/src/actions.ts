import { toast, toastError } from "./kit/feedback";
import { bakeAllSignaturesForTab, clearEditOverlays, loadBlocksForVisiblePages, paintSearchHighlights, renderPages, renderPlacedSignaturesOnPage, scrollToPage } from "./pages";
import { activeTab, api, askText, hideLoading, patch, post, render, renderAll, showLoading, state, type PlacedSig, type Reply, type Side, type Tool, type UpdateInfo } from "./store";
import { surface } from "./ruler";

/** Corre una acción y muestra el error si falla. */
export const run = (action: () => unknown) => {
  const failed = (e: unknown) => { hideLoading(); toastError(e); };
  // Arranca en el momento: después del evento, React ya devolvió el valor anterior al campo.
  try { Promise.resolve(action()).catch(failed); } catch (e) { failed(e); }
};
const narrow = () => window.innerWidth < 1080;
const fileName = (path: string) => path.split(/[\\/]/).pop() || path;

// ── Tema ────────────────────────────────────────────────────────────────────
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
export function applyTheme(pref: string) {
  state.themePref = pref || "system";
  document.documentElement.dataset.theme = state.themePref === "system" ? (systemDark.matches ? "dark" : "light") : state.themePref;
  render();
}
systemDark.addEventListener("change", () => { if (state.themePref === "system") applyTheme("system"); });
export async function chooseTheme(theme: string) { applyTheme(theme); renderAll(); await api("POST", "/api/theme", { theme }); }

// ── Documentos ──────────────────────────────────────────────────────────────
function opened(res: Reply) {
  if (res.password_required) { patch({ loading: null, password: { path: res.password_required, error: res.password_error } }); return; }
  Object.assign(state, { password: null, currentPage: 0, loading: "Preparando la primera página…" });
  renderAll();
}
export async function openDialog() {
  showLoading("Abriendo el PDF…");
  const before = state.app?.active_tab_id;
  const res = await post("open-dialog");
  // Se canceló o ya estaba abierto: las páginas no se vuelven a cargar.
  if (!res.password_required && (!state.app?.active_tab_id || state.app.active_tab_id === before)) { state.loading = null; return renderAll(); }
  opened(res);
}
export async function openPath(path: string, password?: string) { showLoading(`Abriendo ${fileName(path)}…`); opened(await post("open-path", { path, password })); }
export async function openSample() { await post("open-sample"); state.currentPage = 0; renderAll(); }
export async function selectTab(id: string) { if (id === state.app?.active_tab_id) return; await finishEditing(); await post("select-tab", { tab_id: id }); state.currentPage = 0; clearSearch(); renderAll(); }
export async function closeTab(id: string) { state.placedSigs = state.placedSigs.filter(s => s.tabId !== id); await post("close-tab", { tab_id: id }); state.currentPage = 0; clearSearch(); renderAll(); }
const finishEditing = async () => { await state.activeEditor?.commit(); };
/** Termina lo que se está editando y fija las firmas antes de sacar el documento. */
async function ready() { await finishEditing(); const tab = activeTab(); if (tab) await bakeAllSignaturesForTab(tab.id); return activeTab(); }
export async function save(saveAs = false) {
  const tab = await ready();
  if (!tab) return;
  const res = await post("save", { tab_id: tab.id, save_as: saveAs });
  render();
  if (res.saved_path) toast(`Guardado en ${res.saved_path}`);
}
export async function createBlank() { await post("create-blank", { width_pt: 595, height_pt: 842 }); state.currentPage = 0; renderAll(); toast("PDF en blanco creado."); }
export async function imagesToPdf() { const before = state.app?.active_tab_id; await post("images-to-pdf"); if (state.app?.active_tab_id === before) return; state.currentPage = 0; renderAll(); toast("PDF creado con tus imágenes."); }
export async function mergePdf() {
  const tab = activeTab();
  showLoading("Uniendo los PDF…");
  const res = await post("merge-pdf", { tab_id: tab?.id ?? null });
  state.loading = null;
  if (res.added_pages) { state.blocksByPage.clear(); toast(tab ? `Se sumaron ${res.added_pages} páginas al final.` : `PDF creado con ${res.added_pages} páginas.`); }
  renderAll();
}
export async function history(kind: "undo" | "redo") {
  const tab = activeTab();
  if (!tab) return;
  state.activeEditor?.cancel();
  if (!(await post(kind, { tab_id: tab.id })).changed) return;
  state.blocksByPage.clear();
  state.currentPage = Math.min(state.currentPage, activeTab()!.page_count - 1);
  renderAll();
  toast(kind === "undo" ? "Deshecho." : "Rehecho.");
}

// ── Exportar e imprimir ─────────────────────────────────────────────────────
export async function exportAs(kind: "docx" | "xlsx" | "page-png" | "all-png" | "txt" | "pdf") {
  patch({ dialog: null });
  if (kind === "pdf") return save(true);
  const tab = await ready();
  if (!tab) return;
  toast(kind === "docx" ? "Abriendo en Microsoft Word…" : "Exportando…");
  const res = await post("export-" + kind, kind === "page-png" ? { tab_id: tab.id, page_index: state.currentPage } : { tab_id: tab.id });
  if (res.folder) toast(`${res.count} imágenes guardadas en ${res.folder}`);
  else if (res.path) toast(kind === "docx" ? res.path : `Guardado en ${res.path}`);
}
export async function print() {
  const tab = await ready();
  if (!tab) return;
  toast("Preparando la impresión…");
  const root = document.getElementById("print-root")!;
  root.replaceChildren();
  await Promise.all(Array.from({ length: tab.page_count }, (_, i) => new Promise(done => {
    const page = document.createElement("div"), img = document.createElement("img");
    page.className = "print-page";
    img.onload = img.onerror = done;
    img.src = `/render/${tab.id}/${i}?w=1800&rot=${state.rotation}&inv=0&rev=${tab.revision}`;
    page.append(img);
    root.append(page);
  })));
  window.print();
}
window.addEventListener("afterprint", () => document.getElementById("print-root")?.replaceChildren());

// ── Herramientas ────────────────────────────────────────────────────────────
export function setTool(tool: Tool) {
  void state.activeEditor?.commit();
  state.tool = tool;
  render();
  if (tool === "edit" && activeTab()) loadBlocksForVisiblePages(); else clearEditOverlays();
}
export function openSide(tab: Side) {
  if (!activeTab()) return;
  state.sidebarTab = tab;
  if (state.sidebarOpen) return render();
  toggleSidebar();
}
export function toggleSidebar() { state.sidebarOpen = !state.sidebarOpen; if (state.sidebarOpen && narrow()) state.toolsOpen = false; renderAll(); }
export function toggleTools() { state.toolsOpen = !state.toolsOpen; if (state.toolsOpen && narrow()) state.sidebarOpen = false; renderAll(); }
export function toggleOrganize() {
  if (!activeTab()) return;
  void state.activeEditor?.commit();
  state.organizeOpen = !state.organizeOpen;
  state.orgSelected.clear();
  if (state.organizeOpen) state.rulerVisible = false;
  renderAll();
}
export function toggleRuler() {
  state.rulerVisible = !state.rulerVisible;
  if (state.rulerVisible) {
    if (!state.rulerInitialized) Object.assign(state, { rulerX: surface().clientWidth / 2, rulerY: surface().clientHeight * 0.42, rulerInitialized: true });
    if (state.tool === "select" || state.tool === "hand") setTool("draw");
    toast("Arrastrá la regla para moverla y usá la rueda del mouse para girarla.");
  }
  render();
}
export function setZoom(zoom: number | "fit-width") {
  if (zoom === "fit-width") state.zoomMode = zoom; else Object.assign(state, { zoomMode: "custom", zoom: Math.max(0.35, Math.min(3.5, zoom)) });
  const tab = activeTab();
  if (tab && !state.organizeOpen) renderPages(tab);
  render();
}
export function rotate(by: number) { state.rotation = (state.rotation + by + 360) % 360; renderAll(); }
export async function toggleFavorite(id: string) { await post("toggle-favorite", { tool_id: id }); render(); }
export async function insertImage() {
  const tab = activeTab();
  if (!tab) return;
  const res = await post("pick-image");
  if (!res.data_url) return;
  const pageIdx = state.currentPage;
  const sig: PlacedSig = { uid: `img_${Date.now()}`, tabId: tab.id, pageIdx, left: 0.36, top: 0.28, width: 0.28, height: 0.22, dataUrl: res.data_url };
  state.placedSigs.push(sig);
  const overlay = document.querySelector<HTMLElement>(`.page-overlay[data-page="${pageIdx}"]`);
  if (overlay) renderPlacedSignaturesOnPage(overlay, tab, pageIdx, overlay.clientWidth, overlay.clientHeight);
  setTool("select");
  toast("Arrastrala para moverla, usá las esquinas para el tamaño y tocá Fijar.");
}
export async function watermark() {
  const tab = activeTab();
  const text = tab && (await askText("Marca de agua", "Se aplica a todas las páginas", "Aplicar", "CONFIDENCIAL"));
  if (!tab || !text?.trim()) return;
  await post("watermark", { tab_id: tab.id, text: text.trim(), color_rgba: [130, 138, 152, 85] });
  renderAll();
  toast("Marca de agua aplicada.");
}
export async function saveSignature(dataUrl: string) {
  const res = await post("save-signature", { name: "Mi firma", data_url: dataUrl });
  Object.assign(state, { selectedSigId: res.signature!.id, dialog: null });
  setTool("sign");
  toast("Firma guardada. Hacé clic en la página para ponerla.");
}
export async function deleteSignature(id: string) { await post("delete-signature", { id }); if (state.selectedSigId === id) state.selectedSigId = null; render(); }
export async function extractAttachment(index: number) { const res = await post("extract-attachment", { tab_id: activeTab()!.id, index }); if (res.path) toast(`Guardado en ${res.path}`); }
export async function deleteComment(id: string) { await post("delete-comment", { tab_id: activeTab()!.id, comment_id: id }); renderAll(); }

// ── Páginas ─────────────────────────────────────────────────────────────────
async function changePages(path: string, body: object, done?: string) {
  const tab = activeTab();
  if (!tab) return;
  await ready(); // una firma sin fijar quedaría en el lugar viejo
  await post(path, { tab_id: tab.id, ...body });
  state.blocksByPage.clear();
  state.currentPage = Math.min(state.currentPage, activeTab()!.page_count - 1);
  renderAll();
  if (done) toast(done);
}
export const addPage = async (at: number) => { await changePages("add-page", { page_index: at }, "Página en blanco agregada."); if (!state.organizeOpen) scrollToPage(at); };
export const deletePage = (i: number) => { state.orgSelected.clear(); return changePages("delete-page", { page_index: i }, `Página ${i + 1} eliminada. Ctrl+Z la recupera.`); };
export const duplicatePage = (i: number) => changePages("duplicate-page", { page_index: i }, `Página ${i + 1} duplicada.`);
export const rotatePage = (i: number, turn: 1 | -1) => changePages("rotate-page", { page_index: i, delta_cw_90: turn });
export const numberPages = () => changePages("add-page-numbers", { prefix: "Página" }, "Páginas numeradas.");
export async function movePage(from: number, to: number) {
  const tab = activeTab();
  if (!tab || from === to || to < 0 || to >= tab.page_count) return;
  state.orgSelected.clear();
  await changePages("reorder-page", { from_index: from, to_index: to }, `Página ${from + 1} movida al lugar ${to + 1}.`);
}
export async function extractSelected() { const res = await post("extract-pages", { tab_id: activeTab()!.id, page_indices: [...state.orgSelected].sort((a, b) => a - b) }); if (res.path) toast(`Páginas guardadas en ${res.path}`); }
export async function deleteSelected() {
  const pages = [...state.orgSelected].sort((a, b) => b - a), tab = (await ready())!;
  try { for (const i of pages) await post("delete-page", { tab_id: tab.id, page_index: i }); }
  finally { state.orgSelected.clear(); state.blocksByPage.clear(); state.currentPage = 0; renderAll(); }
  toast(pages.length === 1 ? "Página eliminada." : `${pages.length} páginas eliminadas.`);
}

// ── Buscar ──────────────────────────────────────────────────────────────────
let searchRun = 0;
export async function search(query: string) {
  const id = ++searchRun, tab = activeTab();
  patch({ searchQuery: query });
  const found = tab && query.trim() ? await api<typeof state.searchMatches>("GET", `/api/search/${tab.id}?q=${encodeURIComponent(query.trim())}&case=0`) : [];
  if (id !== searchRun) return;
  patch({ searchMatches: found, activeMatch: found.length ? 0 : -1 });
  paintSearchHighlights();
  if (found.length) scrollToPage(found[0].page_index);
}
export function stepSearch(by: number) {
  const n = state.searchMatches.length;
  if (!n) return;
  patch({ activeMatch: (state.activeMatch + by + n) % n });
  paintSearchHighlights();
  scrollToPage(state.searchMatches[state.activeMatch].page_index);
}
function clearSearch() { searchRun++; Object.assign(state, { searchOpen: false, searchQuery: "", searchMatches: [], activeMatch: -1 }); }
export function closeSearch() { clearSearch(); paintSearchHighlights(); render(); }

// ── Actualizaciones ─────────────────────────────────────────────────────────
export async function checkUpdates(silent = false) {
  try { const info = await api<UpdateInfo>("GET", "/api/check-update"); patch({ update: info, dialog: silent ? state.dialog : "update" }); }
  catch (e) { if (!silent) throw e; }
}
export async function installUpdate() {
  const url = state.update?.installer_url || state.update?.portable_url;
  const res = await post("install-update", { download_url: url });
  patch({ dialog: null });
  toast(`Actualización descargada: ${res.path}`);
}

declare global { interface Window { openDroppedPdf?: (path: string) => void } }
export async function start() {
  window.openDroppedPdf = path => run(() => openPath(path));
  document.addEventListener("mousedown", e => { if (state.activeEditor && !(e.target as Element).closest(".edit-box.selected")) void state.activeEditor.commit(); });
  try { state.app = await api("GET", "/api/state"); } catch (e) { toastError(e); }
  applyTheme(state.app?.theme || "system");
  renderAll();
  setTimeout(() => checkUpdates(true), 3000);
}
