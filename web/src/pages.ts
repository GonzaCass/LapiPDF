/** Páginas del documento: dibujo, herramientas y edición de texto. Trabaja sobre el DOM porque son cientos de elementos que cambian con el mouse. */
import { toast, toastError } from "./kit/feedback";
import { snapToRuler } from "./ruler";
import { openSide, setTool } from "./actions";
import { activeTab, api, askText, hideLoading, inverted, patch, post, render, state, type Block, type FontInfo, type PlacedSig, type Rgba, type Tab, type TextStyle } from "./store";

const viewport = () => document.getElementById("viewport")!;
const container = () => document.getElementById("pages")!;
let pageObserver: IntersectionObserver | null = null;
let drawnTab = "";

function computeScale(tab: Tab) {
  const vp = viewport();
  const availW = Math.max(320, vp.clientWidth - 64);
  const sz = tab.page_sizes[state.currentPage] || { width_pt: 595, height_pt: 842 };
  const isSideways = state.rotation % 180 !== 0;
  const baseW = (isSideways ? sz.height_pt : sz.width_pt) * (96 / 72);
  if (state.zoomMode === "fit-width") {
    return Math.min(2.6, Math.max(0.35, availW / baseW));
  }
  return state.zoom;
}

export function renderPages(tab: Tab) {
  const vp = viewport(), holder = container();
  if (pageObserver) pageObserver.disconnect();
  // Se conserva el lugar de lectura al cambiar el zoom o editar; un documento nuevo arranca arriba.
  const position = drawnTab === tab.id && vp.scrollHeight ? vp.scrollTop / vp.scrollHeight : 0;
  drawnTab = tab.id;
  const scale = computeScale(tab);
  holder.innerHTML = "";
  state.zoom = scale;
  const dpr = Math.min(1.75, window.devicePixelRatio || 1);
  const inv = inverted();
  const lazyImgs: HTMLImageElement[] = [];

  for (let i = 0; i < tab.page_count; i++) {
    const sz = tab.page_sizes[i] || { width_pt: 595, height_pt: 842 };
    const isSideways = state.rotation % 180 !== 0;
    const wPt = isSideways ? sz.height_pt : sz.width_pt;
    const hPt = isSideways ? sz.width_pt : sz.height_pt;
    const dispW = Math.round(wPt * (96 / 72) * scale);
    const dispH = Math.round(hPt * (96 / 72) * scale);
    const renderW = Math.min(1800, Math.round(dispW * dpr));

    const wrap = document.createElement("div");
    wrap.className = "page-wrapper loading-page";
    wrap.dataset.page = String(i);
    wrap.style.width = `${dispW}px`;
    wrap.style.height = `${dispH}px`;

    const img = document.createElement("img");
    img.className = "page-img";
    const pageUrl = `/render/${tab.id}/${i}?w=${renderW}&rot=${state.rotation}&inv=${inv}&rev=${tab.revision}`;
    img.onload = () => {
      wrap.classList.remove("loading-page");
      if (i === state.currentPage || i === 0) hideLoading();
    };
    img.onerror = () => {
      wrap.classList.remove("loading-page");
      if (i === state.currentPage || i === 0) hideLoading();
    };

    // La página actual se carga ya; las demás, al acercarse.
    if (i === state.currentPage) {
      img.src = pageUrl;
    } else {
      img.dataset.src = pageUrl;
      lazyImgs.push(img);
    }

    const overlay = document.createElement("div");
    overlay.className = "page-overlay";
    overlay.dataset.page = String(i);

    setupOverlayInteractions(overlay, tab, i, dispW, dispH);

    wrap.append(img, overlay);
    holder.appendChild(wrap);
    renderPlacedSignaturesOnPage(overlay, tab, i, dispW, dispH);
    renderCommentsOnPage(overlay, tab, i);
  }

  vp.scrollTop = position * vp.scrollHeight;
  vp.scrollLeft = (vp.scrollWidth - vp.clientWidth) / 2;

  if (lazyImgs.length > 0) {
    pageObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const im = entry.target as HTMLImageElement;
          if (im.dataset.src && !im.src) {
            im.src = im.dataset.src;
            pageObserver?.unobserve(im);
          }
        });
      },
      { root: viewport(), rootMargin: "700px 0px" }
    );
    lazyImgs.forEach((im) => pageObserver!.observe(im));
  }

  paintSearchHighlights();
  if (state.tool === "edit") {
    loadBlocksForVisiblePages();
  }
}

// Firmas e imágenes que se pueden mover y agrandar
async function bakeSignature(sigObj: PlacedSig) {
  await post("place-signature", {
    tab_id: sigObj.tabId,
    page_index: sigObj.pageIdx,
    rect: {
      left: sigObj.left,
      top: sigObj.top,
      right: sigObj.left + sigObj.width,
      bottom: sigObj.top + sigObj.height,
    },
    data_url: sigObj.dataUrl,
  });
  state.placedSigs = state.placedSigs.filter((s) => s.uid !== sigObj.uid);
  const t = activeTab()!;
  if (t && t.id === sigObj.tabId) {
    refreshPageImage(t, sigObj.pageIdx);
    const overlay = document.querySelector<HTMLElement>(`.page-overlay[data-page="${sigObj.pageIdx}"]`);
    if (overlay) {
      const w = overlay.closest<HTMLElement>(".page-wrapper")!;
      renderPlacedSignaturesOnPage(overlay, t, sigObj.pageIdx, w.clientWidth, w.clientHeight);
    }
  }
}

export async function bakeAllSignaturesForTab(tabId: string) {
  const mine = state.placedSigs.filter((s) => s.tabId === tabId);
  for (const sigObj of mine) {
    await bakeSignature(sigObj);
  }
}

export function renderPlacedSignaturesOnPage(overlay: Element, tab: Tab, pageIdx: number, dispW: number, dispH: number) {
  overlay.querySelectorAll(".placed-sig").forEach((el) => el.remove());
  const sigs = state.placedSigs.filter((s) => s.tabId === tab.id && s.pageIdx === pageIdx);

  sigs.forEach((sigObj) => {
    const el = document.createElement("div");
    el.className = "placed-sig";
    const syncStyle = () => {
      el.style.left = `${sigObj.left * 100}%`;
      el.style.top = `${sigObj.top * 100}%`;
      el.style.width = `${sigObj.width * 100}%`;
      el.style.height = `${sigObj.height * 100}%`;
    };
    syncStyle();

    el.innerHTML = `
      <img src="${sigObj.dataUrl}" />
      <div class="sig-actions">
        <button class="sig-act-btn sig-bake" title="Fijar firma permanentemente en el PDF">✓ Fijar</button>
        <button class="sig-act-btn danger sig-del" title="Quitar firma">×</button>
      </div>
      <div class="sig-handle nw" data-dir="nw"></div>
      <div class="sig-handle ne" data-dir="ne"></div>
      <div class="sig-handle sw" data-dir="sw"></div>
      <div class="sig-handle se" data-dir="se"></div>`;

    el.querySelector<HTMLElement>(".sig-bake")!.onclick = async (e) => {
      e.stopPropagation();
      await bakeSignature(sigObj);
      toast("Firma fijada en el PDF (Ctrl+S o Ctrl+G para guardar)");
    };

    el.querySelector<HTMLElement>(".sig-del")!.onclick = (e) => {
      e.stopPropagation();
      state.placedSigs = state.placedSigs.filter((s) => s.uid !== sigObj.uid);
      el.remove();
      render();
    };

    // Arrastrar el cuerpo mueve
    el.addEventListener("mousedown", (e) => {
      if ((e.target as Element).closest(".sig-handle") || (e.target as Element).closest(".sig-actions")) return;
      e.preventDefault();
      e.stopPropagation();
      el.classList.add("active");
      const startX = e.clientX;
      const startY = e.clientY;
      const origL = sigObj.left;
      const origT = sigObj.top;
      const onMove = (ev: MouseEvent) => {
        sigObj.left = Math.max(0, Math.min(1 - sigObj.width, origL + (ev.clientX - startX) / dispW));
        sigObj.top = Math.max(0, Math.min(1 - sigObj.height, origT + (ev.clientY - startY) / dispH));
        syncStyle();
      };
      const onUp = () => {
        el.classList.remove("active");
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });

    // Arrastrar una esquina cambia el tamaño
    el.querySelectorAll<HTMLElement>(".sig-handle").forEach((handle) => {
      handle.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.classList.add("active");
        const dir = handle.dataset.dir!;
        const startX = e.clientX;
        const origL = sigObj.left;
        const origT = sigObj.top;
        const origW = sigObj.width;
        const origH = sigObj.height;
        const aspect = (origW * dispW) / (origH * dispH);

        const onMove = (ev: MouseEvent) => {
          const dx = (ev.clientX - startX) / dispW;
          let newW = origW;
          let newL = origL;
          let newT = origT;

          if (dir.includes("e")) newW = Math.max(0.06, Math.min(0.85, origW + dx));
          if (dir.includes("w")) {
            newW = Math.max(0.06, Math.min(0.85, origW - dx));
            newL = origL + (origW - newW);
          }
          const newH = (newW * dispW) / aspect / dispH;
          if (dir.includes("n")) {
            newT = origT + (origH - newH);
          }

          sigObj.left = Math.max(0, Math.min(1 - newW, newL));
          sigObj.top = Math.max(0, Math.min(1 - newH, newT));
          sigObj.width = newW;
          sigObj.height = newH;
          syncStyle();
        };
        const onUp = () => {
          el.classList.remove("active");
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    });

    overlay.appendChild(el);
  });
}

function refreshPageImage(tab: Tab, pageIdx: number) {
  const wrap = document.querySelector<HTMLElement>(`.page-wrapper[data-page="${pageIdx}"]`);
  if (!wrap) return;
  const img = wrap.querySelector<HTMLImageElement>(".page-img")!;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const renderW = Math.min(2400, Math.round(wrap.clientWidth * dpr));
  const inv = inverted();
  img.src = `/render/${tab.id}/${pageIdx}?w=${renderW}&rot=${state.rotation}&inv=${inv}&rev=${tab.revision}`;

  state.pageRevision.set(pageIdx, tab.revision);
  render();
}

/** Con la vista girada, pasa un punto de la pantalla a la página (o al revés, con `back`). */
function turnPoint([x, y]: [number, number], back = false): [number, number] {
  const turn = back ? state.rotation : (360 - state.rotation) % 360;
  return turn === 90 ? [1 - y, x] : turn === 180 ? [1 - x, 1 - y] : turn === 270 ? [y, 1 - x] : [x, y];
}

function renderCommentsOnPage(overlay: Element, tab: Tab, pageIdx: number) {
  overlay.querySelectorAll(".comment-pin").forEach((el) => el.remove());
  const comments = (tab.comments || []).filter((c) => c.page_index === pageIdx);
  comments.forEach((c, idx) => {
    const pin = document.createElement("div");
    pin.className = "comment-pin";
    const [x, y] = turnPoint([c.norm_x, c.norm_y], true);
    pin.style.left = `${x * 100}%`;
    pin.style.top = `${y * 100}%`;
    pin.style.setProperty("--size", `${20 * (96 / 72) * state.zoom}px`);
    pin.title = c.text;
    // El ícono es parte del PDF; acá va solo el número y la zona para hacer clic.
    pin.innerHTML = `<b>${idx + 1}</b>`;
    pin.onclick = (e) => {
      e.stopPropagation();
      openSide("comments");
      toast(`Nota: ${c.text}`);
    };
    overlay.appendChild(pin);
  });
}

function setupOverlayInteractions(overlay: HTMLElement, tab: Tab, pageIdx: number, dispW: number, dispH: number) {
  overlay.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    if ((e.target as Element).closest(".placed-sig") || (e.target as Element).closest(".comment-pin")) return;
    const bounds = overlay.getBoundingClientRect();
    const toNorm = (cx: number, cy: number): [number, number] => [
      Math.max(0, Math.min(1, (cx - bounds.left) / bounds.width)),
      Math.max(0, Math.min(1, (cy - bounds.top) / bounds.height)),
    ];
    const [sx, sy] = toNorm(e.clientX, e.clientY);

    // Nota
    if (state.tool === "comment") {
      const [nx, ny] = turnPoint([sx, sy]);
      askText("Agregar una nota", "Texto de la nota", "Agregar").then(text => text?.trim() ? post("add-comment", {
        tab_id: tab.id,
        page_index: pageIdx,
        norm_x: nx,
        norm_y: ny,
        text: text.trim(),
      })
        .then(() => {
          renderCommentsOnPage(overlay, activeTab()!, pageIdx);
          refreshPageImage(activeTab()!, pageIdx);
          toast("Nota agregada");
        })
        .catch(toastError) : undefined);
      return;
    }

    // Censurar: saca el texto de abajo y deja una barra negra
    if (state.tool === "redact") {
      const preview = document.createElement("div");
      preview.className = "draw-rect";
      preview.style.border = "2px dashed #e5484d";
      preview.style.background = "rgba(0, 0, 0, 0.55)";
      overlay.appendChild(preview);

      let ex = sx, ey = sy;
      const onMove = (ev: MouseEvent) => {
        [ex, ey] = toNorm(ev.clientX, ev.clientY);
        preview.style.left = `${Math.min(sx, ex) * 100}%`;
        preview.style.top = `${Math.min(sy, ey) * 100}%`;
        preview.style.width = `${Math.abs(ex - sx) * 100}%`;
        preview.style.height = `${Math.abs(ey - sy) * 100}%`;
      };
      const onUp = async () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        preview.remove();
        const rect = {
          left: Math.min(sx, ex),
          top: Math.min(sy, ey),
          right: Math.max(sx, ex),
          bottom: Math.max(sy, ey),
        };
        if (rect.right - rect.left < 0.008 || rect.bottom - rect.top < 0.005) return;
        try {
          await post("redact", {
            tab_id: tab.id,
            page_index: pageIdx,
            rect,
          });
          state.blocksByPage.clear();
          refreshPageImage(activeTab()!, pageIdx);
          toast("Área censurada permanentemente (Ctrl+Z para deshacer)");
        } catch (err) {
          toastError(err);
        }
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      return;
    }

    // Medir
    if (state.tool === "measure") {
      overlay.querySelectorAll(".measure-svg, .measure-badge").forEach((n) => n.remove());
      const sz = tab.page_sizes[pageIdx] || { width_pt: 595, height_pt: 842 };
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "draw-svg measure-svg");
      const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
      line.setAttribute("stroke", "#3b82f6");
      line.setAttribute("stroke-width", "2");
      line.setAttribute("stroke-dasharray", "6 4");
      line.setAttribute("x1", String(sx * dispW));
      line.setAttribute("y1", String(sy * dispH));
      line.setAttribute("x2", String(sx * dispW));
      line.setAttribute("y2", String(sy * dispH));
      svg.appendChild(line);
      overlay.appendChild(svg);

      const badge = document.createElement("div");
      badge.className = "measure-badge";
      badge.style.left = `${sx * 100}%`;
      badge.style.top = `${sy * 100}%`;
      badge.textContent = "0.0 mm";
      overlay.appendChild(badge);

      const fmt = (distPt: number, angleDeg: number) => {
        let val = distPt;
        let unit = state.measureUnit;
        if (unit === "mm") val = (distPt / 72) * 25.4;
        else if (unit === "cm") val = (distPt / 72) * 2.54;
        else if (unit === "in") val = distPt / 72;
        return `${val.toFixed(1)} ${unit}  •  ${angleDeg.toFixed(1)}°`;
      };

      const onMove = (ev: MouseEvent) => {
        const [ex, ey] = toNorm(ev.clientX, ev.clientY);
        line.setAttribute("x2", String(ex * dispW));
        line.setAttribute("y2", String(ey * dispH));
        const dxPt = (ex - sx) * sz.width_pt;
        const dyPt = (ey - sy) * sz.height_pt;
        const distPt = Math.hypot(dxPt, dyPt);
        const angleDeg = (Math.atan2(-dyPt, dxPt) * 180) / Math.PI;
        badge.style.left = `${((sx + ex) / 2) * 100}%`;
        badge.style.top = `${((sy + ey) / 2) * 100}%`;
        badge.textContent = fmt(distPt, angleDeg);
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      return;
    }

    // Firmar
    if (state.tool === "sign") {
      const sigs = state.app?.signatures || [];
      const sig = sigs.find((s) => s.id === state.selectedSigId) || sigs[0];
      if (!sig) {
        patch({ dialog: "sign" });
        return;
      }
      const w = state.sigWidthNorm;
      const h = w * 0.34 * (dispW / dispH);
      const left = Math.max(0.01, Math.min(1 - w - 0.01, sx - w / 2));
      const top = Math.max(0.01, Math.min(1 - h - 0.01, sy - h / 2));
      state.placedSigs.push({
        uid: `ps_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        tabId: tab.id,
        pageIdx,
        left,
        top,
        width: w,
        height: h,
        dataUrl: sig.data_url,
      });
      renderPlacedSignaturesOnPage(overlay, tab, pageIdx, dispW, dispH);
      render();
      setTool("select");
      toast("Arrastrá la firma para moverla y usá las esquinas para el tamaño.");
      return;
    }

    // Sello
    if (state.tool === "stamp") {
      post("add-stamp", {
        tab_id: tab.id,
        page_index: pageIdx,
        norm_x: sx,
        norm_y: sy,
        label: state.stampLabel,
        color_rgba: state.stampColor,
      })
        .then(() => {
          refreshPageImage(activeTab()!, pageIdx);
          toast(`Sello "${state.stampLabel}" agregado`);
        })
        .catch((err) => toastError(err));
      return;
    }

    // Lápiz, o resaltador pegado a la regla
    const rulerSnapStart = snapToRuler(e.clientX, e.clientY);
    if (state.tool === "draw" || (state.tool === "highlight" && rulerSnapStart.edge)) {
      const isHlStroke = state.tool === "highlight";
      const lockedEdge = rulerSnapStart.edge;
      const [p0x, p0y] = toNorm(rulerSnapStart.x, rulerSnapStart.y);
      const pts: [number, number][] = [[p0x, p0y]];
      const strokeColor = isHlStroke ? state.highlightRgba : state.drawColor;
      const strokePt = isHlStroke ? 12.0 : state.strokeWidth;

      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "draw-svg");
      const poly = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
      poly.setAttribute("fill", "none");
      poly.setAttribute(
        "stroke",
        `rgba(${strokeColor[0]},${strokeColor[1]},${strokeColor[2]},${strokeColor[3] / 255})`
      );
      poly.setAttribute("stroke-width", String(strokePt * state.zoom));
      poly.setAttribute("stroke-linecap", "round");
      poly.setAttribute("stroke-linejoin", "round");
      svg.appendChild(poly);
      overlay.appendChild(svg);

      const updateSvg = () => {
        poly.setAttribute("points", pts.map(([x, y]) => `${x * dispW},${y * dispH}`).join(" "));
      };
      const onMove = (ev: MouseEvent) => {
        const snapped = lockedEdge
          ? snapToRuler(ev.clientX, ev.clientY, lockedEdge)
          : { x: ev.clientX, y: ev.clientY };
        const [cx, cy] = toNorm(snapped.x, snapped.y);
        const last = pts[pts.length - 1];
        if (Math.hypot((cx - last[0]) * dispW, (cy - last[1]) * dispH) > 2.2) {
          if (lockedEdge && pts.length >= 2) {
            pts[1] = [cx, cy]; // pegada a la regla queda recta
          } else {
            pts.push([cx, cy]);
          }
          updateSvg();
        }
      };
      const onUp = async () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        svg.remove();
        if (pts.length < 2) return;
        try {
          await (lockedEdge
            ? await post("draw-line", {
                tab_id: tab.id,
                page_index: pageIdx,
                start: pts[0],
                end: pts[pts.length - 1],
                stroke_width_pt: strokePt,
                color_rgba: strokeColor,
              })
            : await post("draw-freehand", {
                tab_id: tab.id,
                page_index: pageIdx,
                points: pts,
                stroke_width_pt: strokePt,
                color_rgba: strokeColor,
              }));
          refreshPageImage(activeTab()!, pageIdx);
        } catch (err) {
          toastError(err);
        }
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      return;
    }

    // Línea
    if (state.tool === "line") {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "draw-svg");
      const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
      const [r, g, b] = state.drawColor;
      line.setAttribute("stroke", `rgb(${r},${g},${b})`);
      line.setAttribute("stroke-width", String(state.strokeWidth * state.zoom));
      line.setAttribute("x1", String(sx * dispW));
      line.setAttribute("y1", String(sy * dispH));
      line.setAttribute("x2", String(sx * dispW));
      line.setAttribute("y2", String(sy * dispH));
      svg.appendChild(line);
      overlay.appendChild(svg);

      let ex = sx, ey = sy;
      const onMove = (ev: MouseEvent) => {
        [ex, ey] = toNorm(ev.clientX, ev.clientY);
        line.setAttribute("x2", String(ex * dispW));
        line.setAttribute("y2", String(ey * dispH));
      };
      const onUp = async () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        svg.remove();
        if (Math.hypot((ex - sx) * dispW, (ey - sy) * dispH) < 4) return;
        try {
          await post("draw-line", {
            tab_id: tab.id,
            page_index: pageIdx,
            start: [sx, sy],
            end: [ex, ey],
            stroke_width_pt: state.strokeWidth,
            color_rgba: state.drawColor,
          });
          refreshPageImage(activeTab()!, pageIdx);
        } catch (err) {
          toastError(err);
        }
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      return;
    }

    // Rectángulo o resaltado de área
    if (state.tool === "rect" || state.tool === "highlight") {
      const isHl = state.tool === "highlight";
      const preview = document.createElement("div");
      preview.className = "draw-rect";
      if (isHl) {
        const [r, g, b] = state.highlightRgba;
        preview.style.background = `rgba(${r},${g},${b},0.42)`;
      } else {
        const [r, g, b] = state.drawColor;
        preview.style.border = `${state.strokeWidth}px solid rgb(${r},${g},${b})`;
        preview.style.background = "transparent";
      }
      overlay.appendChild(preview);

      let ex = sx, ey = sy;
      const onMove = (ev: MouseEvent) => {
        [ex, ey] = toNorm(ev.clientX, ev.clientY);
        preview.style.left = `${Math.min(sx, ex) * 100}%`;
        preview.style.top = `${Math.min(sy, ey) * 100}%`;
        preview.style.width = `${Math.abs(ex - sx) * 100}%`;
        preview.style.height = `${Math.abs(ey - sy) * 100}%`;
      };
      const onUp = async () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        preview.remove();
        const rect = {
          left: Math.min(sx, ex),
          top: Math.min(sy, ey),
          right: Math.max(sx, ex),
          bottom: Math.max(sy, ey),
        };
        if (rect.right - rect.left < 0.008 || rect.bottom - rect.top < 0.005) return;
        try {
          await (isHl
            ? await post("highlight", {
                tab_id: tab.id,
                page_index: pageIdx,
                rect,
                color_rgba: state.highlightRgba,
              })
            : await post("draw-rect", {
                tab_id: tab.id,
                page_index: pageIdx,
                rect,
                stroke_width_pt: state.strokeWidth,
                stroke_rgba: state.drawColor,
                fill_rgba: null,
              }));
          refreshPageImage(activeTab()!, pageIdx);
        } catch (err) {
          toastError(err);
        }
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    }
  });

  // Vista previa de la firma bajo el mouse
  let sigGhost: HTMLElement | null = null;
  overlay.addEventListener("mousemove", (e) => {
    if (state.tool !== "sign") {
      sigGhost?.remove();
      sigGhost = null;
      return;
    }
    const sigs = state.app?.signatures || [];
    const sig = sigs.find((s) => s.id === state.selectedSigId) || sigs[0];
    if (!sig) return;
    if (!sigGhost) {
      sigGhost = document.createElement("div");
      sigGhost.className = "sig-ghost";
      sigGhost.innerHTML = `<img src="${sig.data_url}" />`;
      overlay.appendChild(sigGhost);
    } else if ((sigGhost.firstChild as HTMLImageElement).src !== sig.data_url) {
      (sigGhost.firstChild as HTMLImageElement).src = sig.data_url;
    }
    const bounds = overlay.getBoundingClientRect();
    const sx = (e.clientX - bounds.left) / bounds.width;
    const sy = (e.clientY - bounds.top) / bounds.height;
    const w = state.sigWidthNorm;
    const h = w * 0.34 * (dispW / dispH);
    sigGhost.style.left = `${(sx - w / 2) * 100}%`;
    sigGhost.style.top = `${(sy - h / 2) * 100}%`;
    sigGhost.style.width = `${w * 100}%`;
    sigGhost.style.height = `${h * 100}%`;
  });
  overlay.addEventListener("mouseleave", () => {
    sigGhost?.remove();
    sigGhost = null;
  });

  // Doble clic en un lugar vacío: texto nuevo
  overlay.addEventListener("dblclick", (e) => {
    if (state.tool !== "edit" || e.target !== overlay) return;
    const bounds = overlay.getBoundingClientRect();
    const nx = (e.clientX - bounds.left) / bounds.width;
    const ny = (e.clientY - bounds.top) / bounds.height;
    openNewTextBox(overlay, tab, pageIdx, nx, ny);
  });
}

export function clearEditOverlays() {
  document.querySelectorAll(".edit-box").forEach((el) => el.remove());
}

export async function loadBlocksForVisiblePages() {
  const tab = activeTab();
  if (!tab || state.tool !== "edit") return;
  const wrappers = document.querySelectorAll<HTMLElement>(".page-wrapper");
  const vpRect = viewport().getBoundingClientRect();

  for (const wrap of wrappers) {
    const r = wrap.getBoundingClientRect();
    if (r.bottom < vpRect.top - 400 || r.top > vpRect.bottom + 400) continue;
    const pageIdx = Number(wrap.dataset.page);
    const cacheKey = `${tab.id}_${pageIdx}_${tab.revision}`;
    let blocks = state.blocksByPage.get(cacheKey);
    if (!blocks) {
      try {
        blocks = await api<Block[]>("GET", `/api/blocks/${tab.id}/${pageIdx}`);
        state.blocksByPage.set(cacheKey, blocks);
      } catch {
        continue;
      }
    }
    renderEditBoxesOnPage(wrap, tab, pageIdx, blocks);
  }
}

function cssFontFamily(block: FontInfo) {
  // Primero la fuente real del PDF (si está instalada la usa el navegador), después una genérica parecida.
  const real = block.font_family ? `"${block.font_family.replace(/"/g, "")}", ` : "";
  if (block.is_mono) return `${real}"Consolas", "Courier New", monospace`;
  if (block.is_serif) return `${real}"Georgia", "Times New Roman", serif`;
  return `${real}Helvetica, Arial, "Segoe UI", sans-serif`;
}

function textStyleOf(block: Block): TextStyle {
  return {
    font_name: block.font_name || "",
    is_bold: !!block.is_bold,
    is_italic: !!block.is_italic,
    is_serif: !!block.is_serif,
    is_mono: !!block.is_mono,
  };
}

function fontLabel(block: Block) {
  const name = block.font_family || (block.is_mono ? "Monoespaciada" : block.is_serif ? "Serif" : "Sans");
  const extras = [block.is_bold ? "negrita" : "", block.is_italic ? "cursiva" : ""].filter(Boolean).join(", ");
  const size = Math.round(block.font_size_pt * 10) / 10;
  return `${name}${extras ? " " + extras : ""} · ${size} pt`;
}

function renderEditBoxesOnPage(wrap: HTMLElement, tab: Tab, pageIdx: number, blocks: Block[]) {
  const overlay = wrap.querySelector<HTMLElement>(".page-overlay")!;
  overlay.querySelectorAll(".edit-box").forEach((el) => el.remove());
  const dispW = wrap.clientWidth;
  const dispH = wrap.clientHeight;
  const scale = state.zoom;

  blocks.forEach((block) => {
    const box = document.createElement("div");
    box.className = "edit-box";
    box.style.left = `${block.rect.left * 100}%`;
    box.style.top = `${block.rect.top * 100}%`;
    box.style.width = `${Math.max(2, (block.rect.right - block.rect.left) * 100)}%`;
    box.style.height = `${Math.max(1.4, (block.rect.bottom - block.rect.top) * 100)}%`;
    // Al editar, el cuadro crece con el texto (ver .edit-box.selected) y nunca queda más chico que el original.
    box.style.minWidth = box.style.width;
    box.style.minHeight = box.style.height;

    box.addEventListener("click", (e) => {
      e.stopPropagation();
      if (box.classList.contains("selected")) return;
      activateEditBox(box, wrap, tab, pageIdx, block, dispW, dispH, scale);
    });

    overlay.appendChild(box);
  });
}

function activateEditBox(box: HTMLElement, wrap: HTMLElement, tab: Tab, pageIdx: number, block: Block, dispW: number, dispH: number, scale: number) {
  if (state.activeEditor) state.activeEditor.commit();
  box.classList.add("selected");
  box.innerHTML = "";

  const grip = document.createElement("div");
  grip.className = "edit-box-grip";
  grip.innerHTML = `<span>⋮⋮ Mover</span>`;
  if (block.is_native) {
    const fontChip = document.createElement("span");
    fontChip.className = "edit-box-font";
    fontChip.textContent = fontLabel(block);
    fontChip.title = block.font_name ? `Fuente del PDF: ${block.font_name}` : "";
    grip.appendChild(fontChip);
  }
  const delBtn = document.createElement("button");
  delBtn.className = "edit-box-delete";
  delBtn.textContent = "×";
  delBtn.title = "Borrar texto";
  grip.appendChild(delBtn);

  const input = document.createElement("div");
  input.className = "edit-box-input";
  input.contentEditable = "true";
  input.spellcheck = false;
  input.textContent = block.text;

  const fontPx = Math.max(9, block.font_size_pt * (96 / 72) * scale);
  const [cr, cg, cb] = block.color_rgba;
  input.style.fontFamily = cssFontFamily(block);
  input.style.fontSize = `${fontPx}px`;
  input.style.fontWeight = block.is_bold ? "700" : "400";
  input.style.fontStyle = block.is_italic ? "italic" : "normal";
  input.style.color = `rgb(${cr},${cg},${cb})`;

  box.append(grip, input);
  input.focus();
  state.lastTextStyle = {
    style: textStyleOf(block),
    font_family: block.font_family,
    font_size_pt: block.font_size_pt,
    color_rgba: block.color_rgba,
    is_bold: block.is_bold,
    is_italic: block.is_italic,
    is_serif: block.is_serif,
    is_mono: block.is_mono,
  };

  const range = document.createRange();
  range.selectNodeContents(input);
  range.collapse(false);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);

  let committed = false;
  let moved = false;

  grip.addEventListener("mousedown", (e) => {
    if (e.target === delBtn) return;
    e.preventDefault();
    e.stopPropagation();
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const origLeftPx = block.rect.left * dispW;
    const origTopPx = block.rect.top * dispH;

    const onMove = (ev: MouseEvent) => {
      box.style.left = `${((origLeftPx + (ev.clientX - startClientX)) / dispW) * 100}%`;
      box.style.top = `${((origTopPx + (ev.clientY - startClientY)) / dispH) * 100}%`;
    };
    const onUp = async (ev: MouseEvent) => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      const dxNorm = (ev.clientX - startClientX) / dispW;
      const dyNorm = (ev.clientY - startClientY) / dispH;
      if (Math.abs(dxNorm) < 0.002 && Math.abs(dyNorm) < 0.002) return;
      moved = true;
      committed = true;
      state.activeEditor = null;
      try {
        const res = await post("move-text", {
          tab_id: tab.id,
          page_index: pageIdx,
          object_index: block.object_index,
          old_rect: block.rect,
          dx_norm: dxNorm,
          dy_norm: dyNorm,
          text: input.textContent,
          font_size_pt: block.font_size_pt,
          color_rgba: block.color_rgba,
          style: textStyleOf(block),
          group_indices: block.group_indices || [],
        });
        const t = activeTab()!;
        state.blocksByPage.set(`${t.id}_${pageIdx}_${t.revision}`, res.blocks!);
        refreshPageImage(t, pageIdx);
        renderEditBoxesOnPage(wrap, t, pageIdx, res.blocks!);
      } catch (err) {
        toastError(err);
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });

  const commit = async (overrideText?: string) => {
    if (committed || moved) return;
    committed = true;
    state.activeEditor = null;
    const newText = overrideText !== undefined ? overrideText : input.textContent;
    box.classList.remove("selected");
    box.innerHTML = "";
    if (newText === block.text) return;
    try {
      const res = await post("edit-text", {
        tab_id: tab.id,
        page_index: pageIdx,
        object_index: block.object_index,
        rect: block.rect,
        text: newText,
        font_size_pt: block.font_size_pt,
        color_rgba: block.color_rgba,
        style: textStyleOf(block),
        group_indices: block.group_indices || [],
      });
      const t = activeTab()!;
      state.blocksByPage.set(`${t.id}_${pageIdx}_${t.revision}`, res.blocks!);
      refreshPageImage(t, pageIdx);
      renderEditBoxesOnPage(wrap, t, pageIdx, res.blocks!);
    } catch (err) {
      toastError(err);
    }
  };

  const cancel = () => {
    if (committed) return;
    committed = true;
    state.activeEditor = null;
    box.classList.remove("selected");
    box.innerHTML = "";
  };

  delBtn.onclick = (e) => {
    e.stopPropagation();
    void commit("");
  };

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      commit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    }
  });

  state.activeEditor = { commit, cancel };
}

function openNewTextBox(overlay: HTMLElement, tab: Tab, pageIdx: number, nx: number, ny: number) {
  if (state.activeEditor) state.activeEditor.commit();
  const box = document.createElement("div");
  box.className = "edit-box selected";
  box.style.left = `${nx * 100}%`;
  box.style.top = `${ny * 100}%`;
  box.style.minWidth = "140px";

  const input = document.createElement("div");
  input.className = "edit-box-input";
  input.contentEditable = "true";
  const last = state.lastTextStyle;
  const newSizePt = last ? last.font_size_pt : 13.0;
  const newColor: Rgba = last ? last.color_rgba : [20, 22, 28, 255];
  input.style.fontFamily = last ? cssFontFamily(last) : 'Helvetica, Arial, "Segoe UI", sans-serif';
  input.style.fontWeight = last && last.is_bold ? "700" : "400";
  input.style.fontStyle = last && last.is_italic ? "italic" : "normal";
  input.style.fontSize = `${Math.round(newSizePt * (96 / 72) * state.zoom)}px`;
  input.style.color = `rgb(${newColor[0]},${newColor[1]},${newColor[2]})`;
  box.appendChild(input);
  overlay.appendChild(box);
  input.focus();

  let done = false;
  const commit = async () => {
    if (done) return;
    done = true;
    state.activeEditor = null;
    const txt = input.textContent!.trim();
    box.remove();
    if (!txt) return;
    try {
      const res = await post("add-text", {
        tab_id: tab.id,
        page_index: pageIdx,
        norm_x: nx,
        norm_y: ny,
        text: txt,
        font_size_pt: newSizePt,
        color_rgba: newColor,
        style: last ? last.style : undefined,
      });
      const t = activeTab()!;
      const wrap = overlay.closest<HTMLElement>(".page-wrapper")!;
      state.blocksByPage.set(`${t.id}_${pageIdx}_${t.revision}`, res.blocks!);
      refreshPageImage(t, pageIdx);
      renderEditBoxesOnPage(wrap, t, pageIdx, res.blocks!);
    } catch (err) {
      toastError(err);
    }
  };
  const cancel = () => {
    if (done) return;
    done = true;
    state.activeEditor = null;
    box.remove();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      commit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    }
  });
  state.activeEditor = { commit, cancel };
}

export function scrollToPage(pageIdx: number) {
  const tab = activeTab();
  if (!tab) return;
  const clamped = Math.max(0, Math.min(tab.page_count - 1, pageIdx));
  state.currentPage = clamped;
  render();
  const wrap = document.querySelector<HTMLElement>(`.page-wrapper[data-page="${clamped}"]`);
  if (wrap) wrap.scrollIntoView({ behavior: "smooth", block: "start" });
}

export function paintSearchHighlights() {
  document.querySelectorAll(".search-rect").forEach((el) => el.remove());
  state.searchMatches.forEach((m, idx) => {
    const overlay = document.querySelector<HTMLElement>(`.page-overlay[data-page="${m.page_index}"]`);
    if (!overlay) return;
    m.rects.forEach((r) => {
      const div = document.createElement("div");
      div.className = "search-rect" + (idx === state.activeMatch ? " active" : "");
      div.style.left = `${r.left * 100}%`;
      div.style.top = `${r.top * 100}%`;
      div.style.width = `${(r.right - r.left) * 100}%`;
      div.style.height = `${(r.bottom - r.top) * 100}%`;
      overlay.appendChild(div);
    });
  });
}
