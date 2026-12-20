(() => {
  const systemDarkQuery = window.matchMedia("(prefers-color-scheme: dark)");

  const state = {
    app: null,
    // Estilo del último texto editado: el texto nuevo sigue con esa misma fuente, tamaño y color.
    lastTextStyle: null,
    themePref: "system",
    tool: "select", // select | hand | draw | line | rect | highlight | stamp | sign | edit | comment | redact | measure
    toolsCatalogOpen: true,
    toolsQuery: "",
    measureUnit: "mm",
    commentsFilter: "",
    drawColor: [37, 99, 235, 255],
    strokeWidth: 2.5,
    highlightRgba: [255, 224, 66, 115],
    stampLabel: "APROBADO",
    stampColor: [22, 163, 74, 255],
    selectedSigId: null,
    sigWidthNorm: 0.24,
    sigColor: "#111318",
    sigMode: "draw",
    sigUploadDataUrl: null,
    // Interactive movable & resizable placed signatures (auto-baked on Save/Export/Print or "Fijar")
    placedSigs: [], // { uid, tabId, pageIdx, left, top, width, height, dataUrl }
    organizeOpen: false,
    orgSelected: new Set(),
    updateInfo: null,
    // Microsoft Snipping Tool-style physical virtual ruler
    rulerVisible: false,
    rulerX: 0, // px relative to content-surface
    rulerY: 0,
    rulerAngle: 0, // degrees
    rulerInitialized: false,
    zoomMode: "fit-width",
    zoom: 1.0,
    rotation: 0,
    currentPage: 0,
    sidebarOpen: true,
    sidebarTab: "thumbs",
    searchMatches: [],
    activeMatch: -1,
    blocksByPage: new Map(),
    activeEditor: null,
    pendingPasswordPath: null,
  };

  const $ = (id) => document.getElementById(id);

  async function api(method, path, body) {
    const opts = { method };
    if (body !== undefined) {
      opts.headers = { "Content-Type": "application/json" };
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(path, opts);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Error");
    return data;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2800);
  }

  function showLoading(msg = "Abriendo documento...") {
    const el = $("loading-overlay");
    if (!el) return;
    $("loading-text").textContent = msg;
    el.classList.remove("hidden");
  }

  function hideLoading() {
    const el = $("loading-overlay");
    if (el) el.classList.add("hidden");
  }

  function activeTab() {
    if (!state.app || !state.app.active_tab_id) return null;
    return state.app.tabs.find((t) => t.id === state.app.active_tab_id) || null;
  }

  function resolvedTheme(pref) {
    if (pref === "system") {
      return systemDarkQuery.matches ? "dark" : "light";
    }
    return pref;
  }

  function applyTheme(pref) {
    state.themePref = pref || "system";
    document.documentElement.setAttribute("data-theme", resolvedTheme(state.themePref));
    $("theme-select").value = state.themePref;
  }

  systemDarkQuery.addEventListener("change", () => {
    if (state.themePref === "system") applyTheme("system");
  });

  // =========================================================================
  // Microsoft Snipping Tool-style Virtual Physical Ruler
  // =========================================================================
  const rulerEl = $("virtual-ruler");
  const RULER_W = 680;
  const RULER_H = 68;

  function updateRulerTransform() {
    const surf = document.querySelector(".content-surface");
    if (!state.rulerInitialized && surf) {
      state.rulerX = surf.clientWidth / 2;
      state.rulerY = surf.clientHeight * 0.42;
      state.rulerInitialized = true;
    }
    rulerEl.style.left = `${state.rulerX}px`;
    rulerEl.style.top = `${state.rulerY}px`;
    rulerEl.style.transform = `translate(-50%, -50%) rotate(${state.rulerAngle}deg)`;
    $("ruler-angle").textContent = `${Math.round(state.rulerAngle)}°`;
  }

  function toggleRuler() {
    state.rulerVisible = !state.rulerVisible;
    $("btn-ruler-toggle").classList.toggle("active", state.rulerVisible);
    rulerEl.classList.toggle("hidden", !state.rulerVisible);
    if (state.rulerVisible) {
      updateRulerTransform();
      if (state.tool === "select" || state.tool === "hand") {
        setTool("draw");
      }
      showToast("Regla activa: arrastra para mover, rueda del mouse para rotar, y traza pegado al borde");
    }
  }

  // Drag ruler to reposition
  rulerEl.addEventListener("mousedown", (e) => {
    if (e.target.closest(".ruler-btn")) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = state.rulerX;
    const origY = state.rulerY;
    const onMove = (ev) => {
      state.rulerX = origX + (ev.clientX - startX);
      state.rulerY = origY + (ev.clientY - startY);
      updateRulerTransform();
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });

  // Scroll wheel over ruler to rotate smoothly (like Windows Snipping Tool!)
  rulerEl.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 1 : 5;
      state.rulerAngle = (state.rulerAngle + (e.deltaY > 0 ? step : -step) + 360) % 360;
      if (state.rulerAngle > 180) state.rulerAngle -= 360;
      updateRulerTransform();
    },
    { passive: false }
  );

  $("ruler-rot-minus").onclick = () => {
    state.rulerAngle = Math.round(state.rulerAngle - 15);
    updateRulerTransform();
  };
  $("ruler-rot-zero").onclick = () => {
    state.rulerAngle = 0;
    updateRulerTransform();
  };
  $("ruler-rot-plus").onclick = () => {
    state.rulerAngle = Math.round(state.rulerAngle + 15);
    updateRulerTransform();
  };

  /**
   * If the virtual ruler is visible and (clientX, clientY) is near its top or bottom edge,
   * snap the point cleanly onto that straight edge!
   */
  function snapToRuler(clientX, clientY, lockEdge = null) {
    if (!state.rulerVisible) return { x: clientX, y: clientY, edge: null };
    const surfRect = document.querySelector(".content-surface").getBoundingClientRect();
    const cx = surfRect.left + state.rulerX;
    const cy = surfRect.top + state.rulerY;
    const rad = (state.rulerAngle * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    // Transform pointer into ruler-local coordinates (lx along length, ly perpendicular)
    const dx = clientX - cx;
    const dy = clientY - cy;
    const lx = dx * cos + dy * sin;
    const ly = -dx * sin + dy * cos;

    const halfW = RULER_W / 2 + 24;
    const halfH = RULER_H / 2;
    const snapDist = 30;

    let edge = lockEdge;
    if (!edge && Math.abs(lx) <= halfW) {
      if (Math.abs(ly - -halfH) <= snapDist) edge = "top";
      else if (Math.abs(ly - halfH) <= snapDist) edge = "bottom";
    }

    if (!edge) return { x: clientX, y: clientY, edge: null };

    const snappedLy = edge === "top" ? -halfH - 2 : halfH + 2;
    const clampedLx = Math.max(-RULER_W / 2, Math.min(RULER_W / 2, lx));
    return {
      x: cx + clampedLx * cos - snappedLy * sin,
      y: cy + clampedLx * sin + snappedLy * cos,
      edge,
    };
  }

  // =========================================================================
  // Contextual Sub-Toolbar
  // =========================================================================
  function updateContextBar() {
    const bar = $("context-bar");
    const tab = activeTab();
    if (!tab || state.tool === "select" || state.tool === "hand") {
      bar.classList.add("hidden");
      bar.innerHTML = "";
      return;
    }

    bar.classList.remove("hidden");
    const colorSwatches = [
      [20, 22, 28, 255],
      [37, 99, 235, 255],
      [229, 72, 77, 255],
      [22, 163, 74, 255],
      [245, 158, 11, 255],
    ];

    if (state.tool === "edit") {
      bar.innerHTML = `
        <span><strong>Editar PDF:</strong> clic en cualquier texto para editar conservando la fuente • arrastra <strong>⋮⋮ Mover</strong> para reubicar • doble clic en vacío para añadir texto • <kbd>Ctrl+Z</kbd> deshacer • <kbd>Ctrl+S</kbd>/<kbd>Ctrl+G</kbd> guardar.</span>
        <button class="btn-subtle" id="ctx-done">Listo</button>`;
      $("ctx-done").onclick = () => setTool("select");
    } else if (state.tool === "draw" || state.tool === "line" || state.tool === "rect") {
      const label =
        state.tool === "draw"
          ? "Lápiz (subrayado libre o con Regla):"
          : state.tool === "line"
          ? "Línea recta:"
          : "Rectángulo:";
      bar.innerHTML = `
        <div class="context-group">
          <strong>${label}</strong>
          <span>Color:</span>
          <div class="context-group" id="ctx-colors"></div>
          <span>Grosor:</span>
          <input type="range" id="ctx-width" min="1" max="12" step="0.5" value="${state.strokeWidth}" style="width:90px" />
          <span id="ctx-width-val">${state.strokeWidth} pt</span>
        </div>
        <button class="btn-subtle" id="ctx-done">Listo</button>`;
      const cWrap = $("ctx-colors");
      colorSwatches.forEach((rgba) => {
        const b = document.createElement("button");
        b.className = "swatch" + (rgba.join(",") === state.drawColor.join(",") ? " active" : "");
        b.style.background = `rgb(${rgba[0]},${rgba[1]},${rgba[2]})`;
        b.onclick = () => {
          state.drawColor = rgba;
          updateContextBar();
        };
        cWrap.appendChild(b);
      });
      $("ctx-width").oninput = (e) => {
        state.strokeWidth = parseFloat(e.target.value);
        $("ctx-width-val").textContent = `${state.strokeWidth} pt`;
      };
      $("ctx-done").onclick = () => setTool("select");
    } else if (state.tool === "highlight") {
      const hlSwatches = [
        [255, 224, 66, 115],
        [82, 224, 145, 110],
        [255, 128, 171, 110],
        [96, 179, 255, 110],
      ];
      bar.innerHTML = `
        <div class="context-group">
          <strong>Resaltador:</strong> arrastra libremente o pegado al borde de la Regla
          <div class="context-group" id="ctx-hl-colors"></div>
        </div>
        <button class="btn-subtle" id="ctx-done">Listo</button>`;
      const wrap = $("ctx-hl-colors");
      hlSwatches.forEach((rgba) => {
        const b = document.createElement("button");
        b.className = "swatch" + (rgba.join(",") === state.highlightRgba.join(",") ? " active" : "");
        b.style.background = `rgb(${rgba[0]},${rgba[1]},${rgba[2]})`;
        b.onclick = () => {
          state.highlightRgba = rgba;
          updateContextBar();
        };
        wrap.appendChild(b);
      });
      $("ctx-done").onclick = () => setTool("select");
    } else if (state.tool === "stamp") {
      const stamps = [
        ["APROBADO", [22, 163, 74, 255]],
        ["CONFIDENCIAL", [220, 38, 38, 255]],
        ["BORRADOR", [217, 119, 6, 255]],
        ["REVISADO", [37, 99, 235, 255]],
      ];
      bar.innerHTML = `
        <div class="context-group">
          <strong>Sello:</strong> haz clic en la página para estampar
          <div class="context-group" id="ctx-stamps"></div>
        </div>
        <button class="btn-subtle" id="ctx-done">Listo</button>`;
      const wrap = $("ctx-stamps");
      stamps.forEach(([lbl, col]) => {
        const b = document.createElement("button");
        b.className = "btn-mini";
        b.textContent = lbl;
        if (state.stampLabel === lbl) b.style.borderColor = "var(--accent)";
        b.onclick = () => {
          state.stampLabel = lbl;
          state.stampColor = col;
          updateContextBar();
        };
        wrap.appendChild(b);
      });
      $("ctx-done").onclick = () => setTool("select");
    } else if (state.tool === "sign") {
      const sigs = state.app?.signatures || [];
      if (!state.selectedSigId && sigs.length > 0) state.selectedSigId = sigs[0].id;
      bar.innerHTML = `
        <div class="context-group">
          <strong>Firmar PDF:</strong>
          <div class="context-group" id="ctx-sig-list"></div>
          <button class="btn-mini" id="ctx-new-sig">+ Crear firma</button>
          <span style="color:var(--text-3)">Haz clic para colocarla; luego arrastra sus esquinas para ajustar el tamaño</span>
        </div>
        <button class="btn-subtle" id="ctx-done">Listo</button>`;

      const listEl = $("ctx-sig-list");
      sigs.forEach((sig) => {
        const chip = document.createElement("div");
        chip.className = "sig-chip" + (sig.id === state.selectedSigId ? " active" : "");
        chip.innerHTML = `<img src="${sig.data_url}" /><button class="sig-chip-del" title="Eliminar firma">×</button>`;
        chip.onclick = () => {
          state.selectedSigId = sig.id;
          updateContextBar();
        };
        chip.querySelector(".sig-chip-del").onclick = async (e) => {
          e.stopPropagation();
          const res = await api("POST", "/api/delete-signature", { id: sig.id });
          state.app = res.state;
          if (state.selectedSigId === sig.id) state.selectedSigId = null;
          updateContextBar();
        };
        listEl.appendChild(chip);
      });
      $("ctx-new-sig").onclick = openSignatureModal;
      $("ctx-done").onclick = () => setTool("select");
    } else if (state.tool === "comment") {
      bar.innerHTML = `
        <div class="context-group">
          <strong>Agregar comentario:</strong> haz clic en cualquier punto de la página para fijar una nota adhesiva (se sincroniza con el panel <strong>Notas</strong>).
        </div>
        <button class="btn-subtle" id="ctx-done">Listo</button>`;
      $("ctx-done").onclick = () => setTool("select");
    } else if (state.tool === "redact") {
      bar.innerHTML = `
        <div class="context-group">
          <strong>Censurar (permanente):</strong> arrastra un rectángulo sobre el texto o área a ocultar. Elimina texto nativo subyacente y coloca barra negra opaca.
        </div>
        <button class="btn-subtle" id="ctx-done">Listo</button>`;
      $("ctx-done").onclick = () => setTool("select");
    } else if (state.tool === "measure") {
      bar.innerHTML = `
        <div class="context-group">
          <strong>Medir distancia y ángulo:</strong> arrastra entre dos puntos de la página.
          <span>Unidad:</span>
          <select id="ctx-measure-unit" class="pill-select">
            <option value="mm" ${state.measureUnit === "mm" ? "selected" : ""}>mm</option>
            <option value="cm" ${state.measureUnit === "cm" ? "selected" : ""}>cm</option>
            <option value="in" ${state.measureUnit === "in" ? "selected" : ""}>pulgadas (in)</option>
            <option value="pt" ${state.measureUnit === "pt" ? "selected" : ""}>puntos (pt)</option>
          </select>
        </div>
        <button class="btn-subtle" id="ctx-done">Listo</button>`;
      $("ctx-measure-unit").onchange = (e) => {
        state.measureUnit = e.target.value;
      };
      $("ctx-done").onclick = () => setTool("select");
    }
  }

  function setTool(tool) {
    if (state.activeEditor) state.activeEditor.commit();
    state.tool = tool;
    document.querySelectorAll("#tool-segmented .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.tool === tool);
    });
    const isEdit = tool === "edit";
    $("btn-edit-pdf").classList.toggle("active", isEdit);
    $("btn-edit-pdf-label").textContent = isEdit ? "Editando PDF" : "Editar PDF";
    $("viewport").classList.toggle("hand-mode", tool === "hand");

    updateContextBar();
    if (isEdit && activeTab()) {
      loadBlocksForVisiblePages();
    } else {
      clearEditOverlays();
    }
  }

  function updateUndoRedoButtons(tab) {
    $("btn-undo").disabled = !tab || !tab.can_undo;
    $("btn-redo").disabled = !tab || !tab.can_redo;
  }

  // =========================================================================
  // Left Searchable Tool Catalog (INTERFAZ.md — 6 groups + Favorites)
  // =========================================================================
  async function insertImageIntoCurrentPage() {
    const tab = activeTab();
    if (!tab) return;
    try {
      const res = await api("POST", "/api/pick-image");
      if (!res.data_url) return;
      const pageIdx = state.currentPage;
      const w = 0.28;
      const h = 0.22;
      state.placedSigs.push({
        uid: `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        tabId: tab.id,
        pageIdx,
        left: 0.36,
        top: 0.28,
        width: w,
        height: h,
        dataUrl: res.data_url,
      });
      const overlay = document.querySelector(`.page-overlay[data-page="${pageIdx}"]`);
      if (overlay) {
        const wrap = overlay.closest(".page-wrapper");
        renderPlacedSignaturesOnPage(overlay, tab, pageIdx, wrap.clientWidth, wrap.clientHeight);
      }
      renderTabStrip();
      setTool("select");
      showToast("Imagen insertada: arrastra para mover, usa las esquinas para redimensionar y pulsa ✓ Fijar");
    } catch (err) {
      showToast(err.message);
    }
  }

  const TOOL_CATALOG = [
    // 1. Crear y convertir
    {
      id: "create-blank",
      group: "Crear y convertir",
      label: "Crear PDF en blanco (A4)",
      keywords: "nuevo crear vacio blanco hoja a4",
      requiresDoc: false,
      action: async () => {
        const res = await api("POST", "/api/create-blank", { width_pt: 595.0, height_pt: 842.0 });
        state.app = res.state;
        state.currentPage = 0;
        renderAll();
        showToast("Nuevo PDF en blanco creado");
      },
    },
    {
      id: "images-to-pdf",
      group: "Crear y convertir",
      label: "Convertir imágenes a PDF",
      keywords: "convertir imagen png jpg foto bmp crear pdf",
      requiresDoc: false,
      action: async () => {
        const res = await api("POST", "/api/images-to-pdf");
        state.app = res.state;
        state.currentPage = 0;
        renderAll();
        showToast("PDF creado desde imágenes");
      },
    },
    {
      id: "export-pdf",
      group: "Crear y convertir",
      label: "Exportar PDF (Word, Excel, PNG, TXT)",
      keywords: "exportar docx word xlsx excel png imagen texto",
      requiresDoc: true,
      action: () => $("modal-export").classList.remove("hidden"),
    },
    {
      id: "merge-files",
      group: "Crear y convertir",
      label: "Combinar / unir archivos PDF",
      keywords: "combinar unir juntar anexar merge pdf",
      requiresDoc: false,
      action: mergePdfAction,
    },
    // 2. Editar y organizar
    {
      id: "edit-pdf",
      group: "Editar y organizar",
      label: "Editar texto (OCR automático)",
      keywords: "editar texto ocr fuente mover modificar",
      requiresDoc: true,
      action: () => setTool("edit"),
    },
    {
      id: "organize-pages",
      group: "Editar y organizar",
      label: "Organizar páginas (mesa de trabajo)",
      keywords: "organizar paginas ordenar arrastrar rotar duplicar extraer eliminar",
      requiresDoc: true,
      action: () => {
        if (!state.organizeOpen) toggleOrganize();
      },
    },
    {
      id: "insert-image",
      group: "Editar y organizar",
      label: "Insertar imagen en la página",
      keywords: "insertar imagen foto logo png jpg",
      requiresDoc: true,
      action: insertImageIntoCurrentPage,
    },
    {
      id: "watermark",
      group: "Editar y organizar",
      label: "Marca de agua",
      keywords: "marca agua watermark confidencial borrador fondo",
      requiresDoc: true,
      action: async () => {
        const tab = activeTab();
        if (!tab) return;
        const text = window.prompt("Texto para la marca de agua (se aplica a todas las páginas):", "CONFIDENCIAL");
        if (!text || !text.trim()) return;
        try {
          const res = await api("POST", "/api/watermark", {
            tab_id: tab.id,
            text: text.trim(),
            color_rgba: [130, 138, 152, 85],
          });
          state.app = res.state;
          renderAll();
          showToast("Marca de agua aplicada (Ctrl+Z para deshacer)");
        } catch (err) {
          showToast(err.message);
        }
      },
    },
    {
      id: "page-numbers",
      group: "Editar y organizar",
      label: "Numerar páginas",
      keywords: "numerar paginas encabezado pie numero",
      requiresDoc: true,
      action: () => $("org-page-numbers").click(),
    },
    // 3. Revisar
    {
      id: "comment-note",
      group: "Revisar",
      label: "Agregar comentario (nota)",
      keywords: "comentario nota adhesiva revisar anotacion",
      requiresDoc: true,
      action: () => {
        setTool("comment");
        openInspectorTab("comments");
      },
    },
    {
      id: "draw-pen",
      group: "Revisar",
      label: "Lápiz / dibujo libre",
      keywords: "lapiz dibujar trazo mano alzada subrayar",
      requiresDoc: true,
      action: () => setTool("draw"),
    },
    {
      id: "highlight",
      group: "Revisar",
      label: "Resaltar texto o área",
      keywords: "resaltar marcador amarillo destacar",
      requiresDoc: true,
      action: () => setTool("highlight"),
    },
    {
      id: "draw-line",
      group: "Revisar",
      label: "Línea recta",
      keywords: "linea recta flecha subrayado vector",
      requiresDoc: true,
      action: () => setTool("line"),
    },
    {
      id: "draw-rect",
      group: "Revisar",
      label: "Rectángulo / recuadro",
      keywords: "rectangulo cuadro caja forma",
      requiresDoc: true,
      action: () => setTool("rect"),
    },
    {
      id: "stamp",
      group: "Revisar",
      label: "Estampar sello",
      keywords: "sello aprobado confidencial borrador revisado",
      requiresDoc: true,
      action: () => setTool("stamp"),
    },
    {
      id: "physical-ruler",
      group: "Revisar",
      label: "Regla física (estilo Recortes)",
      keywords: "regla fisica subrayar recortes rotar",
      requiresDoc: true,
      action: toggleRuler,
    },
    {
      id: "measure",
      group: "Revisar",
      label: "Medir distancia y ángulo",
      keywords: "medir distancia mm cm pulgadas angulo calibrar",
      requiresDoc: true,
      action: () => setTool("measure"),
    },
    // 4. Formularios y firmas
    {
      id: "fill-sign",
      group: "Formularios y firmas",
      label: "Rellenar y firmar",
      keywords: "firmar firma rellenar documento",
      requiresDoc: true,
      action: () => setTool("sign"),
    },
    {
      id: "new-signature",
      group: "Formularios y firmas",
      label: "Crear nueva firma",
      keywords: "crear nueva firma dibujar escribir subir",
      requiresDoc: false,
      action: openSignatureModal,
    },
    // 5. Proteger y publicar
    {
      id: "redact",
      group: "Proteger y publicar",
      label: "Censurar texto o área",
      keywords: "censurar redactar ocultar borrar confidencial proteger",
      requiresDoc: true,
      action: () => setTool("redact"),
    },
    {
      id: "doc-props",
      group: "Proteger y publicar",
      label: "Propiedades del documento",
      keywords: "propiedades metadatos autor cifrado informacion",
      requiresDoc: true,
      action: openPropsModal,
    },
    {
      id: "print-doc",
      group: "Proteger y publicar",
      label: "Imprimir documento",
      keywords: "imprimir impresora papel",
      requiresDoc: true,
      action: printCurrentNative,
    },
    // 6. Avanzadas
    {
      id: "search-doc",
      group: "Avanzadas",
      label: "Buscar en el PDF (Ctrl+F)",
      keywords: "buscar encontrar texto palabras",
      requiresDoc: true,
      action: () => {
        $("search-bar").classList.remove("hidden");
        $("search-input").focus();
      },
    },
    {
      id: "check-updates",
      group: "Avanzadas",
      label: "Buscar actualizaciones",
      keywords: "actualizar version github update",
      requiresDoc: false,
      action: () => checkUpdates(false),
    },
  ];

  function openInspectorTab(tabName) {
    if (!activeTab()) return;
    state.sidebarTab = tabName;
    if (!state.sidebarOpen) {
      state.sidebarOpen = true;
      if (window.innerWidth < 1080) state.toolsCatalogOpen = false;
    }
    document.querySelectorAll(".sidebar-tab").forEach((b) => {
      b.classList.toggle("active", b.dataset.side === tabName);
    });
    renderAll();
  }

  function toggleToolsCatalog() {
    state.toolsCatalogOpen = !state.toolsCatalogOpen;
    if (state.toolsCatalogOpen && window.innerWidth < 1080 && state.sidebarOpen) {
      state.sidebarOpen = false;
    }
    renderAll();
    if (state.toolsCatalogOpen) {
      setTimeout(() => $("tools-search")?.focus(), 20);
    }
  }

  function renderToolsCatalog() {
    const panel = $("tools-panel");
    const btn = $("btn-tools-catalog");
    panel.classList.toggle("hidden", !state.toolsCatalogOpen);
    btn.classList.toggle("active", state.toolsCatalogOpen);
    if (!state.toolsCatalogOpen) return;

    const listEl = $("tools-list");
    listEl.innerHTML = "";
    const q = state.toolsQuery.trim().toLowerCase();
    const hasDoc = Boolean(activeTab());
    const favSet = new Set(state.app?.favorite_tools || []);

    const matches = (t) =>
      !q || t.label.toLowerCase().includes(q) || t.keywords.toLowerCase().includes(q) || t.group.toLowerCase().includes(q);

  const TOOL_ICONS = {
    "create-blank": { fg: "#ef4444", bg: "rgba(239,68,68,0.14)", svg: `<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="15" y2="15"/>` },
    "images-to-pdf": { fg: "#f97316", bg: "rgba(249,115,22,0.14)", svg: `<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>` },
    "export-pdf": { fg: "#ec4899", bg: "rgba(236,72,153,0.14)", svg: `<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>` },
    "merge-files": { fg: "#8b5cf6", bg: "rgba(139,92,246,0.14)", svg: `<rect x="8" y="2" width="12" height="14" rx="2"/><path d="M4 8v10a2 2 0 0 0 2 2h10"/>` },
    "edit-pdf": { fg: "#3b82f6", bg: "rgba(59,130,246,0.16)", svg: `<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/>` },
    "organize-pages": { fg: "#10b981", bg: "rgba(16,185,129,0.14)", svg: `<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>` },
    "insert-image": { fg: "#06b6d4", bg: "rgba(6,182,212,0.14)", svg: `<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M21 16l-5-5-6 6"/>` },
    "watermark": { fg: "#6366f1", bg: "rgba(99,102,241,0.14)", svg: `<path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/>` },
    "page-numbers": { fg: "#14b8a6", bg: "rgba(20,184,166,0.14)", svg: `<line x1="4" y1="9" x2="20" y2="9"/><line x1="4" y1="15" x2="20" y2="15"/><line x1="10" y1="3" x2="8" y2="21"/><line x1="16" y1="3" x2="14" y2="21"/>` },
    "comment-note": { fg: "#eab308", bg: "rgba(234,179,8,0.16)", svg: `<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>` },
    "draw-pen": { fg: "#3b82f6", bg: "rgba(59,130,246,0.14)", svg: `<path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/>` },
    "highlight": { fg: "#facc15", bg: "rgba(250,204,21,0.18)", svg: `<path d="M9 11l-6 6v3h9l3-3"/><path d="M22 12l-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>` },
    "draw-line": { fg: "#60a5fa", bg: "rgba(96,165,250,0.14)", svg: `<line x1="5" y1="19" x2="19" y2="5"/><circle cx="5" cy="19" r="1.5"/><circle cx="19" cy="5" r="1.5"/>` },
    "draw-rect": { fg: "#38bdf8", bg: "rgba(56,189,248,0.14)", svg: `<rect x="4" y="5" width="16" height="14" rx="2"/>` },
    "stamp": { fg: "#22c55e", bg: "rgba(34,197,94,0.14)", svg: `<path d="M5 20h14"/><path d="M7 16h10l-1-4H8l-1 4z"/><path d="M10 12V7a2 2 0 1 1 4 0v5"/>` },
    "physical-ruler": { fg: "#f59e0b", bg: "rgba(245,158,11,0.14)", svg: `<path d="M3 8h18v8H3z"/><line x1="7" y1="8" x2="7" y2="12"/><line x1="11" y1="8" x2="11" y2="11"/><line x1="15" y1="8" x2="15" y2="12"/>` },
    "measure": { fg: "#0ea5e9", bg: "rgba(14,165,233,0.14)", svg: `<path d="M21.3 8.7l-6-6a1 1 0 0 0-1.4 0l-11.2 11.2a1 1 0 0 0 0 1.4l6 6a1 1 0 0 0 1.4 0l11.2-11.2a1 1 0 0 0 0-1.4z"/><line x1="7.5" y1="10.5" x2="9.5" y2="12.5"/><line x1="11" y1="7" x2="13" y2="9"/>` },
    "fill-sign": { fg: "#a855f7", bg: "rgba(168,85,247,0.14)", svg: `<path d="M3 17c2-2 4-7 6-7s1 5 3 5 3-4 5-4 2 3 4 3"/><line x1="3" y1="21" x2="21" y2="21"/>` },
    "new-signature": { fg: "#c084fc", bg: "rgba(192,132,252,0.14)", svg: `<circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/>` },
    "redact": { fg: "#e5484d", bg: "rgba(229,72,77,0.16)", svg: `<rect x="3" y="6" width="18" height="12" rx="2"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="9" y1="6" x2="9" y2="18"/>` },
    "doc-props": { fg: "#94a3b8", bg: "rgba(148,163,184,0.14)", svg: `<circle cx="12" cy="12" r="9"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>` },
    "print-doc": { fg: "#64748b", bg: "rgba(100,116,139,0.14)", svg: `<polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>` },
    "search-doc": { fg: "#38bdf8", bg: "rgba(56,189,248,0.14)", svg: `<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>` },
    "check-updates": { fg: "#22c55e", bg: "rgba(34,197,94,0.14)", svg: `<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>` },
  };

  const makeItem = (tool) => {
      const row = document.createElement("div");
      row.className = "tool-cat-item" + (tool.requiresDoc && !hasDoc ? " disabled" : "");
      const left = document.createElement("div");
      left.className = "tool-cat-left";
      const ic = TOOL_ICONS[tool.id] || { fg: "var(--text-2)", bg: "rgba(128,128,140,0.12)", svg: `<circle cx="12" cy="12" r="5"/>` };
      const iconBox = document.createElement("span");
      iconBox.className = "tool-cat-icon";
      iconBox.style.setProperty("--icon-fg", ic.fg);
      iconBox.style.setProperty("--icon-bg", ic.bg);
      iconBox.innerHTML = `<svg viewBox="0 0 24 24">${ic.svg}</svg>`;
      const label = document.createElement("span");
      label.textContent = tool.label;
      left.append(iconBox, label);
      const star = document.createElement("button");
      star.className = "tool-fav-btn" + (favSet.has(tool.id) ? " active" : "");
      star.title = favSet.has(tool.id) ? "Quitar de favoritos" : "Fijar en favoritos";
      star.textContent = favSet.has(tool.id) ? "★" : "☆";
      star.onclick = async (e) => {
        e.stopPropagation();
        try {
          const res = await api("POST", "/api/toggle-favorite", { tool_id: tool.id });
          state.app = res.state;
          renderToolsCatalog();
        } catch (err) {
          showToast(err.message);
        }
      };
      row.onclick = () => {
        if (tool.requiresDoc && !hasDoc) return;
        if (window.innerWidth < 1080) {
          state.toolsCatalogOpen = false;
          renderToolsCatalog();
        }
        tool.action();
      };
      row.append(left, star);
      return row;
    };

    const favTools = TOOL_CATALOG.filter((t) => favSet.has(t.id) && matches(t));
    if (favTools.length > 0) {
      const h = document.createElement("div");
      h.className = "tool-group-title";
      h.textContent = "★ Favoritos";
      listEl.appendChild(h);
      favTools.forEach((t) => listEl.appendChild(makeItem(t)));
    }

    const groups = [
      "Crear y convertir",
      "Editar y organizar",
      "Revisar",
      "Formularios y firmas",
      "Proteger y publicar",
      "Avanzadas",
    ];
    let totalRendered = favTools.length;
    groups.forEach((grp) => {
      const items = TOOL_CATALOG.filter((t) => t.group === grp && matches(t));
      if (items.length === 0) return;
      totalRendered += items.length;
      const h = document.createElement("div");
      h.className = "tool-group-title";
      h.textContent = grp;
      listEl.appendChild(h);
      items.forEach((t) => listEl.appendChild(makeItem(t)));
    });

    if (totalRendered === 0) {
      listEl.innerHTML = `<div style="color:var(--text-3);font-size:12px;padding:12px 8px;">No se encontraron herramientas para "${state.toolsQuery}".</div>`;
    }
  }

  function renderAll() {
    const tab = activeTab();
    const hasDoc = Boolean(tab);

    ["btn-save", "btn-export", "btn-print", "btn-search", "btn-rot-ccw", "btn-rot-cw", "btn-props", "btn-sidebar"].forEach(
      (id) => ($(id).disabled = !hasDoc)
    );
    updateUndoRedoButtons(tab);

    $("doc-only-tools").classList.toggle("hidden", !hasDoc);
    $("btn-sidebar").classList.toggle("active", state.sidebarOpen && hasDoc && !state.organizeOpen);
    $("sidebar").classList.toggle("hidden", !state.sidebarOpen || !hasDoc || state.organizeOpen);
    $("tabstrip").classList.toggle("hidden", !hasDoc);
    $("welcome").classList.toggle("hidden", hasDoc);
    $("viewport").classList.toggle("hidden", !hasDoc || state.organizeOpen);
    $("organizer").classList.toggle("hidden", !hasDoc || !state.organizeOpen);
    $("btn-organize-toggle").classList.toggle("active", state.organizeOpen && hasDoc);
    $("floating-pill").classList.toggle("hidden", !hasDoc || state.organizeOpen);
    if (!hasDoc) {
      state.organizeOpen = false;
      state.rulerVisible = false;
      rulerEl.classList.add("hidden");
    }
    renderToolsCatalog();
    updateContextBar();

    if (!hasDoc) {
      renderRecents();
      return;
    }

    renderTabStrip();
    if (state.organizeOpen) {
      renderOrganizer(tab);
    } else {
      renderSidebar(tab);
      renderPages(tab);
      updatePageControls(tab);
    }
  }

  // =========================================================================
  // Dedicated Organize Pages Light-Table Workbench (Drag & Drop Reorder!)
  // =========================================================================
  function toggleOrganize() {
    if (!activeTab()) return;
    if (state.activeEditor) state.activeEditor.commit();
    state.organizeOpen = !state.organizeOpen;
    state.orgSelected.clear();
    if (state.organizeOpen) {
      state.rulerVisible = false;
      rulerEl.classList.add("hidden");
      $("btn-ruler-toggle").classList.remove("active");
    }
    renderAll();
  }

  function updateOrgSelectionUi(tab) {
    const count = state.orgSelected.size;
    $("org-sel-count").textContent =
      count > 0
        ? `${count} página(s) seleccionada(s) — arrastra para reordenar`
        : `${tab.page_count} página(s) — arrastra cualquier hoja para cambiar el orden`;
    $("org-extract").disabled = count === 0;
    $("org-delete-sel").disabled = count === 0 || count >= tab.page_count;
  }

  function renderOrganizer(tab) {
    const grid = $("organizer-grid");
    grid.innerHTML = "";
    const inv = document.documentElement.getAttribute("data-theme") === "night" ? 1 : 0;

    const doReorder = async (from, to) => {
      if (from === to || from < 0 || to < 0 || to >= tab.page_count) return;
      showLoading(`Moviendo página ${from + 1} a posición ${to + 1}...`);
      try {
        const res = await api("POST", "/api/reorder-page", {
          tab_id: tab.id,
          from_index: from,
          to_index: to,
        });
        state.app = res.state;
        state.orgSelected.clear();
        state.blocksByPage.clear();
        renderAll();
        showToast(`Página ${from + 1} movida a posición ${to + 1}`);
      } catch (err) {
        showToast(err.message);
      } finally {
        hideLoading();
      }
    };

    for (let i = 0; i < tab.page_count; i++) {
      const card = document.createElement("div");
      card.className = "org-card" + (state.orgSelected.has(i) ? " selected" : "");
      card.dataset.page = i;
      const thumbSrc = `/thumb/${tab.id}/${i}?rot=0&inv=${inv}&rev=${tab.revision}`;

      card.innerHTML = `
        <div class="org-card-actions">
          ${i > 0 ? `<button class="org-act org-move-left" title="Mover a la izquierda">◀</button>` : ""}
          ${i < tab.page_count - 1 ? `<button class="org-act org-move-right" title="Mover a la derecha">▶</button>` : ""}
          <button class="org-act org-rot-ccw" title="Rotar 90° izquierda">↺</button>
          <button class="org-act org-rot-cw" title="Rotar 90° derecha">↻</button>
          <button class="org-act org-dup" title="Duplicar página">⧉</button>
          ${tab.page_count > 1 ? `<button class="org-act danger org-del" title="Eliminar página">×</button>` : ""}
        </div>
        <div class="org-thumb-box">
          <img src="${thumbSrc}" draggable="false" />
        </div>
        <div class="org-card-footer">
          <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="checkbox" class="org-chk" ${state.orgSelected.has(i) ? "checked" : ""} />
            <span>Página ${i + 1}</span>
          </label>
        </div>`;

      const toggleSel = () => {
        if (state.orgSelected.has(i)) state.orgSelected.delete(i);
        else state.orgSelected.add(i);
        card.classList.toggle("selected", state.orgSelected.has(i));
        card.querySelector(".org-chk").checked = state.orgSelected.has(i);
        updateOrgSelectionUi(tab);
      };

      // Pure pointer/mouse drag-and-drop (100% reliable in Windows WebView2!)
      let didDrag = false;
      card.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        if (e.target.closest(".org-act") || e.target.classList.contains("org-chk") || e.target.tagName === "LABEL") return;
        const startX = e.clientX;
        const startY = e.clientY;
        didDrag = false;
        let ghost = null;
        let dropTargetIdx = null;

        const clearHighlights = () => {
          document.querySelectorAll(".org-card.drag-over").forEach((c) => c.classList.remove("drag-over"));
        };

        const onMove = (ev) => {
          if (!didDrag && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 7) return;
          if (!didDrag) {
            didDrag = true;
            card.classList.add("dragging");
            ghost = document.createElement("div");
            ghost.className = "org-drag-ghost";
            ghost.innerHTML = `<img src="${thumbSrc}" /><span>Página ${i + 1}</span>`;
            document.body.appendChild(ghost);
          }
          ghost.style.left = `${ev.clientX}px`;
          ghost.style.top = `${ev.clientY}px`;

          clearHighlights();
          dropTargetIdx = null;
          const under = document.elementsFromPoint(ev.clientX, ev.clientY);
          const targetCard = under.find((el) => el.classList && el.classList.contains("org-card"));
          if (targetCard) {
            const idx = Number(targetCard.dataset.page);
            if (!Number.isNaN(idx) && idx !== i) {
              targetCard.classList.add("drag-over");
              dropTargetIdx = idx;
            }
          }
        };

        const onUp = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          card.classList.remove("dragging");
          clearHighlights();
          if (ghost) ghost.remove();
          if (didDrag && dropTargetIdx !== null && dropTargetIdx !== i) {
            doReorder(i, dropTargetIdx);
          }
        };

        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });

      card.onclick = (e) => {
        if (didDrag) {
          didDrag = false;
          return;
        }
        if (e.target.closest(".org-act")) return;
        if (e.target.classList.contains("org-chk")) {
          if (e.target.checked) state.orgSelected.add(i);
          else state.orgSelected.delete(i);
          card.classList.toggle("selected", state.orgSelected.has(i));
          updateOrgSelectionUi(tab);
          return;
        }
        toggleSel();
      };

      card.ondblclick = (e) => {
        if (e.target.closest(".org-act")) return;
        state.currentPage = i;
        state.organizeOpen = false;
        renderAll();
        setTimeout(() => scrollToPage(i), 50);
      };

      // Card quick actions
      const mvLeft = card.querySelector(".org-move-left");
      if (mvLeft) mvLeft.onclick = (e) => { e.stopPropagation(); doReorder(i, i - 1); };
      const mvRight = card.querySelector(".org-move-right");
      if (mvRight) mvRight.onclick = (e) => { e.stopPropagation(); doReorder(i, i + 1); };
      card.querySelector(".org-rot-ccw").onclick = async (e) => {
        e.stopPropagation();
        const res = await api("POST", "/api/rotate-page", { tab_id: tab.id, page_index: i, delta_cw_90: -1 });
        state.app = res.state;
        renderAll();
      };
      card.querySelector(".org-rot-cw").onclick = async (e) => {
        e.stopPropagation();
        const res = await api("POST", "/api/rotate-page", { tab_id: tab.id, page_index: i, delta_cw_90: 1 });
        state.app = res.state;
        renderAll();
      };
      card.querySelector(".org-dup").onclick = async (e) => {
        e.stopPropagation();
        const res = await api("POST", "/api/duplicate-page", { tab_id: tab.id, page_index: i });
        state.app = res.state;
        renderAll();
        showToast(`Página ${i + 1} duplicada`);
      };
      const delBtn = card.querySelector(".org-del");
      if (delBtn) {
        delBtn.onclick = async (e) => {
          e.stopPropagation();
          const res = await api("POST", "/api/delete-page", { tab_id: tab.id, page_index: i });
          state.app = res.state;
          state.orgSelected.clear();
          renderAll();
          showToast(`Página ${i + 1} eliminada (Ctrl+Z deshacer)`);
        };
      }

      grid.appendChild(card);
    }

    updateOrgSelectionUi(tab);
  }

  function renderRecents() {
    const list = state.app?.recent_files || [];
    $("recents-section").classList.toggle("hidden", list.length === 0);
    const container = $("recents-list");
    container.innerHTML = "";
    list.slice(0, 6).forEach((p) => {
      const name = p.split(/[\\/]/).pop() || p;
      const item = document.createElement("div");
      item.className = "recent-item";
      item.innerHTML = `<span class="recent-name"></span><span class="recent-path"></span>`;
      item.querySelector(".recent-name").textContent = name;
      item.querySelector(".recent-path").textContent = p;
      item.onclick = () => openPath(p);
      container.appendChild(item);
    });
  }

  function renderTabStrip() {
    const strip = $("tabstrip");
    strip.innerHTML = "";
    state.app.tabs.forEach((t) => {
      const el = document.createElement("div");
      el.className = "tab-item" + (t.id === state.app.active_tab_id ? " active" : "");
      const hasDraftSigs = state.placedSigs.some((s) => s.tabId === t.id);
      const title = document.createElement("span");
      title.textContent = (t.modified || hasDraftSigs ? "● " : "") + t.title;
      const close = document.createElement("button");
      close.className = "tab-close";
      close.textContent = "×";
      close.onclick = async (e) => {
        e.stopPropagation();
        state.placedSigs = state.placedSigs.filter((s) => s.tabId !== t.id);
        const res = await api("POST", "/api/close-tab", { tab_id: t.id });
        state.app = res.state;
        state.currentPage = 0;
        renderAll();
      };
      el.onclick = async () => {
        if (t.id === state.app.active_tab_id) return;
        const res = await api("POST", "/api/select-tab", { tab_id: t.id });
        state.app = res.state;
        state.currentPage = 0;
        renderAll();
      };
      el.append(title, close);
      strip.appendChild(el);
    });

    const add = document.createElement("button");
    add.className = "pill-icon";
    add.textContent = "+";
    add.title = "Abrir otro PDF";
    add.onclick = openDialog;
    strip.appendChild(add);
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  let thumbObserver = null;
  let pageObserver = null;

  function renderSidebar(tab) {
    const thumbsEl = $("sidebar-thumbs");
    const bmEl = $("sidebar-bookmarks");
    const cmEl = $("sidebar-comments");
    const attEl = $("sidebar-attachments");
    $("page-actions").classList.toggle("hidden", state.sidebarTab !== "thumbs");
    thumbsEl.classList.toggle("hidden", state.sidebarTab !== "thumbs");
    bmEl.classList.toggle("hidden", state.sidebarTab !== "bookmarks");
    cmEl.classList.toggle("hidden", state.sidebarTab !== "comments");
    attEl.classList.toggle("hidden", state.sidebarTab !== "attachments");

    const inv = document.documentElement.getAttribute("data-theme") === "night" ? 1 : 0;
    if (thumbObserver) thumbObserver.disconnect();
    thumbsEl.innerHTML = "";
    const thumbImgs = [];
    for (let i = 0; i < tab.page_count; i++) {
      const item = document.createElement("div");
      item.className = "thumb-item" + (i === state.currentPage ? " active" : "");
      item.dataset.page = i;
      const thumbUrl = `/thumb/${tab.id}/${i}?rot=${state.rotation}&inv=${inv}&rev=${tab.revision}`;
      item.innerHTML = `
        <div class="thumb-frame">
          <img data-src="${thumbUrl}" alt="Página ${i + 1}" />
          ${tab.page_count > 1 ? `<button class="thumb-del" title="Eliminar página">×</button>` : ""}
        </div>
        <span class="thumb-label">${i + 1}</span>`;
      item.onclick = () => scrollToPage(i);
      const del = item.querySelector(".thumb-del");
      if (del) {
        del.onclick = async (e) => {
          e.stopPropagation();
          try {
            const res = await api("POST", "/api/delete-page", { tab_id: tab.id, page_index: i });
            state.app = res.state;
            state.currentPage = Math.min(state.currentPage, activeTab().page_count - 1);
            renderAll();
            showToast(`Página ${i + 1} eliminada (Ctrl+Z para deshacer)`);
          } catch (err) {
            showToast(err.message);
          }
        };
      }
      thumbsEl.appendChild(item);
      thumbImgs.push(item.querySelector("img"));
    }

    // Lazy-load thumbnails only when visible in sidebar, delayed slightly so page 1 renders first!
    setTimeout(() => {
      if (state.sidebarTab !== "thumbs") return;
      thumbObserver = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (!entry.isIntersecting) return;
            const im = entry.target;
            if (im.dataset.src && !im.src) {
              im.src = im.dataset.src;
              thumbObserver.unobserve(im);
            }
          });
        },
        { root: thumbsEl, rootMargin: "220px 0px" }
      );
      thumbImgs.forEach((im) => thumbObserver.observe(im));
    }, 140);

    bmEl.innerHTML = "";
    if (!tab.outline || tab.outline.length === 0) {
      bmEl.innerHTML = `<div style="color:var(--text-3);font-size:12.5px;padding:8px;">Este documento no tiene marcadores.</div>`;
    } else {
      const renderItems = (items, depth) => {
        items.forEach((it) => {
          const row = document.createElement("div");
          row.className = "bookmark-item";
          row.style.paddingLeft = `${8 + depth * 14}px`;
          row.textContent = it.title;
          row.onclick = () => {
            if (typeof it.page_index === "number") scrollToPage(it.page_index);
          };
          bmEl.appendChild(row);
          if (it.children?.length) renderItems(it.children, depth + 1);
        });
      };
      renderItems(tab.outline, 0);
    }

    // Comments tab (bidirectional sync with page pins!)
    cmEl.innerHTML = "";
    const filterWrap = document.createElement("div");
    filterWrap.style.marginBottom = "8px";
    filterWrap.innerHTML = `<input type="text" class="tools-search" placeholder="Filtrar notas..." value="${state.commentsFilter.replace(/"/g, "&quot;")}" />`;
    const filterInput = filterWrap.querySelector("input");
    filterInput.oninput = (e) => {
      state.commentsFilter = e.target.value;
      renderSidebar(activeTab());
    };
    cmEl.appendChild(filterWrap);

    const allComments = tab.comments || [];
    const cq = state.commentsFilter.trim().toLowerCase();
    const filteredComments = allComments.filter((c) => !cq || c.text.toLowerCase().includes(cq));
    if (filteredComments.length === 0) {
      const empty = document.createElement("div");
      empty.style.cssText = "color:var(--text-3);font-size:12.5px;padding:6px 4px;";
      empty.textContent = allComments.length
        ? "Sin notas que coincidan con el filtro."
        : "Sin notas todavía. Usa el botón de comentario y haz clic en la página.";
      cmEl.appendChild(empty);
    } else {
      filteredComments.forEach((c) => {
        const card = document.createElement("div");
        card.className = "comment-card";
        const head = document.createElement("div");
        head.className = "comment-card-head";
        head.innerHTML = `<span>Página ${c.page_index + 1}</span>`;
        const del = document.createElement("button");
        del.className = "tool-fav-btn";
        del.textContent = "×";
        del.title = "Eliminar nota";
        del.onclick = async (e) => {
          e.stopPropagation();
          const res = await api("POST", "/api/delete-comment", { tab_id: tab.id, comment_id: c.id });
          state.app = res.state;
          renderAll();
        };
        head.appendChild(del);
        const body = document.createElement("div");
        body.textContent = c.text;
        card.append(head, body);
        card.onclick = () => scrollToPage(c.page_index);
        cmEl.appendChild(card);
      });
    }

    // Attachments tab
    attEl.innerHTML = "";
    const atts = tab.attachments || [];
    if (atts.length === 0) {
      attEl.innerHTML = `<div style="color:var(--text-3);font-size:12.5px;padding:8px;">Este PDF no contiene archivos adjuntos.</div>`;
    } else {
      atts.forEach((a) => {
        const card = document.createElement("div");
        card.className = "att-card";
        const info = document.createElement("div");
        info.innerHTML = `<div style="font-weight:600;word-break:break-all;"></div><div style="color:var(--text-3);font-size:11px;">${formatBytes(a.size_bytes)}</div>`;
        info.firstChild.textContent = a.name;
        const btn = document.createElement("button");
        btn.className = "btn-mini";
        btn.textContent = "Guardar";
        btn.onclick = async () => {
          try {
            const res = await api("POST", "/api/extract-attachment", { tab_id: tab.id, index: a.index });
            if (res.path) showToast(`Adjunto guardado en ${res.path}`);
          } catch (err) {
            showToast(err.message);
          }
        };
        card.append(info, btn);
        attEl.appendChild(card);
      });
    }
  }

  function computeScale(tab) {
    const vp = $("viewport");
    const availW = Math.max(320, vp.clientWidth - 64);
    const sz = tab.page_sizes[state.currentPage] || { width_pt: 595, height_pt: 842 };
    const isSideways = state.rotation % 180 !== 0;
    const baseW = (isSideways ? sz.height_pt : sz.width_pt) * (96 / 72);
    if (state.zoomMode === "fit-width") {
      return Math.min(2.6, Math.max(0.35, availW / baseW));
    }
    return state.zoom;
  }

  function renderPages(tab) {
    const container = $("pages-container");
    if (pageObserver) pageObserver.disconnect();
    container.innerHTML = "";
    const scale = computeScale(tab);
    state.zoom = scale;
    const dpr = Math.min(1.75, window.devicePixelRatio || 1);
    const inv = document.documentElement.getAttribute("data-theme") === "night" ? 1 : 0;
    const lazyImgs = [];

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
      wrap.dataset.page = i;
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

      // Priority-load the current page immediately; lazy-load all others via IntersectionObserver
      if (i === state.currentPage) {
        img.src = pageUrl;
      } else {
        img.dataset.src = pageUrl;
        lazyImgs.push(img);
      }

      const overlay = document.createElement("div");
      overlay.className = "page-overlay";
      overlay.dataset.page = i;

      setupOverlayInteractions(overlay, tab, i, dispW, dispH);

      wrap.append(img, overlay);
      container.appendChild(wrap);
      renderPlacedSignaturesOnPage(overlay, tab, i, dispW, dispH);
      renderCommentsOnPage(overlay, tab, i);
    }

    if (lazyImgs.length > 0) {
      pageObserver = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (!entry.isIntersecting) return;
            const im = entry.target;
            if (im.dataset.src && !im.src) {
              im.src = im.dataset.src;
              pageObserver.unobserve(im);
            }
          });
        },
        { root: $("viewport"), rootMargin: "700px 0px" }
      );
      lazyImgs.forEach((im) => pageObserver.observe(im));
    }

    paintSearchHighlights();
    if (state.tool === "edit") {
      loadBlocksForVisiblePages();
    }
  }

  // =========================================================================
  // Interactive Movable & Resizable Placed Signatures
  // =========================================================================
  async function bakeSignature(sigObj) {
    const res = await api("POST", "/api/place-signature", {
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
    state.app = res.state;
    state.placedSigs = state.placedSigs.filter((s) => s.uid !== sigObj.uid);
    const t = activeTab();
    if (t && t.id === sigObj.tabId) {
      refreshPageImage(t, sigObj.pageIdx);
      const overlay = document.querySelector(`.page-overlay[data-page="${sigObj.pageIdx}"]`);
      if (overlay) {
        const w = overlay.closest(".page-wrapper");
        renderPlacedSignaturesOnPage(overlay, t, sigObj.pageIdx, w.clientWidth, w.clientHeight);
      }
    }
  }

  async function bakeAllSignaturesForTab(tabId) {
    const mine = state.placedSigs.filter((s) => s.tabId === tabId);
    for (const sigObj of mine) {
      await bakeSignature(sigObj);
    }
  }

  function renderPlacedSignaturesOnPage(overlay, tab, pageIdx, dispW, dispH) {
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

      el.querySelector(".sig-bake").onclick = async (e) => {
        e.stopPropagation();
        await bakeSignature(sigObj);
        showToast("Firma fijada en el PDF (Ctrl+S o Ctrl+G para guardar)");
      };

      el.querySelector(".sig-del").onclick = (e) => {
        e.stopPropagation();
        state.placedSigs = state.placedSigs.filter((s) => s.uid !== sigObj.uid);
        el.remove();
        renderTabStrip();
      };

      // Drag body to MOVE
      el.addEventListener("mousedown", (e) => {
        if (e.target.closest(".sig-handle") || e.target.closest(".sig-actions")) return;
        e.preventDefault();
        e.stopPropagation();
        el.classList.add("active");
        const startX = e.clientX;
        const startY = e.clientY;
        const origL = sigObj.left;
        const origT = sigObj.top;
        const onMove = (ev) => {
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

      // Drag any corner handle to RESIZE intuitively!
      el.querySelectorAll(".sig-handle").forEach((handle) => {
        handle.addEventListener("mousedown", (e) => {
          e.preventDefault();
          e.stopPropagation();
          el.classList.add("active");
          const dir = handle.dataset.dir;
          const startX = e.clientX;
          const startY = e.clientY;
          const origL = sigObj.left;
          const origT = sigObj.top;
          const origW = sigObj.width;
          const origH = sigObj.height;
          const aspect = (origW * dispW) / (origH * dispH);

          const onMove = (ev) => {
            const dx = (ev.clientX - startX) / dispW;
            const dy = (ev.clientY - startY) / dispH;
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

  function refreshPageImage(tab, pageIdx) {
    const wrap = document.querySelector(`.page-wrapper[data-page="${pageIdx}"]`);
    if (!wrap) return;
    const img = wrap.querySelector(".page-img");
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const renderW = Math.min(2400, Math.round(wrap.clientWidth * dpr));
    const inv = document.documentElement.getAttribute("data-theme") === "night" ? 1 : 0;
    img.src = `/render/${tab.id}/${pageIdx}?w=${renderW}&rot=${state.rotation}&inv=${inv}&rev=${tab.revision}`;

    const thumbImg = document.querySelector(`.thumb-item[data-page="${pageIdx}"] img`);
    if (thumbImg) {
      thumbImg.src = `/thumb/${tab.id}/${pageIdx}?rot=${state.rotation}&inv=${inv}&rev=${tab.revision}`;
    }
    renderTabStrip();
    updateUndoRedoButtons(tab);
  }

  function renderCommentsOnPage(overlay, tab, pageIdx) {
    overlay.querySelectorAll(".comment-pin").forEach((el) => el.remove());
    const comments = (tab.comments || []).filter((c) => c.page_index === pageIdx);
    comments.forEach((c, idx) => {
      const pin = document.createElement("div");
      pin.className = "comment-pin";
      pin.style.left = `${c.norm_x * 100}%`;
      pin.style.top = `${c.norm_y * 100}%`;
      pin.title = c.text;
      pin.textContent = String(idx + 1);
      pin.onclick = (e) => {
        e.stopPropagation();
        openInspectorTab("comments");
        showToast(`Nota: ${c.text}`);
      };
      overlay.appendChild(pin);
    });
  }

  function setupOverlayInteractions(overlay, tab, pageIdx, dispW, dispH) {
    overlay.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      if (e.target.closest(".placed-sig") || e.target.closest(".comment-pin")) return;
      const bounds = overlay.getBoundingClientRect();
      const toNorm = (cx, cy) => [
        Math.max(0, Math.min(1, (cx - bounds.left) / bounds.width)),
        Math.max(0, Math.min(1, (cy - bounds.top) / bounds.height)),
      ];
      const [sx, sy] = toNorm(e.clientX, e.clientY);

      // COMMENT tool — places sticky note pin synced with right panel
      if (state.tool === "comment") {
        const text = window.prompt("Escribe el texto de la nota:");
        if (!text || !text.trim()) return;
        api("POST", "/api/add-comment", {
          tab_id: tab.id,
          page_index: pageIdx,
          norm_x: sx,
          norm_y: sy,
          text: text.trim(),
        })
          .then((res) => {
            state.app = res.state;
            renderCommentsOnPage(overlay, activeTab(), pageIdx);
            if (state.sidebarTab === "comments") renderSidebar(activeTab());
            showToast("Nota agregada");
          })
          .catch((err) => showToast(err.message));
        return;
      }

      // REDACT tool — permanent opaque black redaction removing intersecting native text
      if (state.tool === "redact") {
        const preview = document.createElement("div");
        preview.className = "draw-rect";
        preview.style.border = "2px dashed #e5484d";
        preview.style.background = "rgba(0, 0, 0, 0.55)";
        overlay.appendChild(preview);

        let ex = sx, ey = sy;
        const onMove = (ev) => {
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
            const res = await api("POST", "/api/redact", {
              tab_id: tab.id,
              page_index: pageIdx,
              rect,
            });
            state.app = res.state;
            state.blocksByPage.clear();
            refreshPageImage(activeTab(), pageIdx);
            showToast("Área censurada permanentemente (Ctrl+Z para deshacer)");
          } catch (err) {
            showToast(err.message);
          }
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        return;
      }

      // MEASURE tool — live calibrated distance & angle on page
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

        const fmt = (distPt, angleDeg) => {
          let val = distPt;
          let unit = state.measureUnit;
          if (unit === "mm") val = (distPt / 72) * 25.4;
          else if (unit === "cm") val = (distPt / 72) * 2.54;
          else if (unit === "in") val = distPt / 72;
          return `${val.toFixed(1)} ${unit}  •  ${angleDeg.toFixed(1)}°`;
        };

        const onMove = (ev) => {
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

      // SIGN tool — places an interactive, resizable & movable signature right on the page!
      if (state.tool === "sign") {
        const sigs = state.app?.signatures || [];
        const sig = sigs.find((s) => s.id === state.selectedSigId) || sigs[0];
        if (!sig) {
          openSignatureModal();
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
        renderTabStrip();
        setTool("select");
        showToast("Firma colocada: arrastra para mover o usa las esquinas para cambiar el tamaño");
        return;
      }

      // STAMP tool
      if (state.tool === "stamp") {
        api("POST", "/api/add-stamp", {
          tab_id: tab.id,
          page_index: pageIdx,
          norm_x: sx,
          norm_y: sy,
          label: state.stampLabel,
          color_rgba: state.stampColor,
        })
          .then((res) => {
            state.app = res.state;
            refreshPageImage(activeTab(), pageIdx);
            showToast(`Sello "${state.stampLabel}" añadido`);
          })
          .catch((err) => showToast(err.message));
        return;
      }

      // FREEHAND DRAW (or HIGHLIGHT when Ruler is active -> snaps dead-straight along ruler!)
      const rulerSnapStart = snapToRuler(e.clientX, e.clientY);
      if (state.tool === "draw" || (state.tool === "highlight" && rulerSnapStart.edge)) {
        const isHlStroke = state.tool === "highlight";
        const lockedEdge = rulerSnapStart.edge;
        const [p0x, p0y] = toNorm(rulerSnapStart.x, rulerSnapStart.y);
        const pts = [[p0x, p0y]];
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
        const onMove = (ev) => {
          const snapped = lockedEdge
            ? snapToRuler(ev.clientX, ev.clientY, lockedEdge)
            : { x: ev.clientX, y: ev.clientY };
          const [cx, cy] = toNorm(snapped.x, snapped.y);
          const last = pts[pts.length - 1];
          if (Math.hypot((cx - last[0]) * dispW, (cy - last[1]) * dispH) > 2.2) {
            if (lockedEdge && pts.length >= 2) {
              pts[1] = [cx, cy]; // keep ruler line dead straight!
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
            const res = lockedEdge
              ? await api("POST", "/api/draw-line", {
                  tab_id: tab.id,
                  page_index: pageIdx,
                  start: pts[0],
                  end: pts[pts.length - 1],
                  stroke_width_pt: strokePt,
                  color_rgba: strokeColor,
                })
              : await api("POST", "/api/draw-freehand", {
                  tab_id: tab.id,
                  page_index: pageIdx,
                  points: pts,
                  stroke_width_pt: strokePt,
                  color_rgba: strokeColor,
                });
            state.app = res.state;
            refreshPageImage(activeTab(), pageIdx);
          } catch (err) {
            showToast(err.message);
          }
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        return;
      }

      // LINE tool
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
        const onMove = (ev) => {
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
            const res = await api("POST", "/api/draw-line", {
              tab_id: tab.id,
              page_index: pageIdx,
              start: [sx, sy],
              end: [ex, ey],
              stroke_width_pt: state.strokeWidth,
              color_rgba: state.drawColor,
            });
            state.app = res.state;
            refreshPageImage(activeTab(), pageIdx);
          } catch (err) {
            showToast(err.message);
          }
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        return;
      }

      // RECT or area HIGHLIGHT tool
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
        const onMove = (ev) => {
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
            const res = isHl
              ? await api("POST", "/api/highlight", {
                  tab_id: tab.id,
                  page_index: pageIdx,
                  rect,
                  color_rgba: state.highlightRgba,
                })
              : await api("POST", "/api/draw-rect", {
                  tab_id: tab.id,
                  page_index: pageIdx,
                  rect,
                  stroke_width_pt: state.strokeWidth,
                  stroke_rgba: state.drawColor,
                  fill_rgba: null,
                });
            state.app = res.state;
            refreshPageImage(activeTab(), pageIdx);
          } catch (err) {
            showToast(err.message);
          }
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      }
    });

    // Live floating signature preview when Sign tool is active
    let sigGhost = null;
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
      } else if (sigGhost.firstChild.src !== sig.data_url) {
        sigGhost.firstChild.src = sig.data_url;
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

    // Double-click empty space in Edit Mode to insert new text
    overlay.addEventListener("dblclick", (e) => {
      if (state.tool !== "edit" || e.target !== overlay) return;
      const bounds = overlay.getBoundingClientRect();
      const nx = (e.clientX - bounds.left) / bounds.width;
      const ny = (e.clientY - bounds.top) / bounds.height;
      openNewTextBox(overlay, tab, pageIdx, nx, ny);
    });
  }

  function clearEditOverlays() {
    document.querySelectorAll(".edit-box").forEach((el) => el.remove());
  }

  async function loadBlocksForVisiblePages() {
    const tab = activeTab();
    if (!tab || state.tool !== "edit") return;
    const wrappers = document.querySelectorAll(".page-wrapper");
    const vpRect = $("viewport").getBoundingClientRect();

    for (const wrap of wrappers) {
      const r = wrap.getBoundingClientRect();
      if (r.bottom < vpRect.top - 400 || r.top > vpRect.bottom + 400) continue;
      const pageIdx = Number(wrap.dataset.page);
      const cacheKey = `${tab.id}_${pageIdx}_${tab.revision}`;
      let blocks = state.blocksByPage.get(cacheKey);
      if (!blocks) {
        try {
          blocks = await api("GET", `/api/blocks/${tab.id}/${pageIdx}`);
          state.blocksByPage.set(cacheKey, blocks);
        } catch {
          continue;
        }
      }
      renderEditBoxesOnPage(wrap, tab, pageIdx, blocks);
    }
  }

  function cssFontFamily(block) {
    // Primero la fuente real del PDF (si está instalada la usa el navegador), después una genérica parecida.
    const real = block.font_family ? `"${block.font_family.replace(/"/g, "")}", ` : "";
    if (block.is_mono) return `${real}"Consolas", "Courier New", monospace`;
    if (block.is_serif) return `${real}"Georgia", "Times New Roman", serif`;
    return `${real}Helvetica, Arial, "Segoe UI", sans-serif`;
  }

  function textStyleOf(block) {
    return {
      font_name: block.font_name || "",
      is_bold: !!block.is_bold,
      is_italic: !!block.is_italic,
      is_serif: !!block.is_serif,
      is_mono: !!block.is_mono,
    };
  }

  function fontLabel(block) {
    const name = block.font_family || (block.is_mono ? "Monoespaciada" : block.is_serif ? "Serif" : "Sans");
    const extras = [block.is_bold ? "negrita" : "", block.is_italic ? "cursiva" : ""].filter(Boolean).join(", ");
    const size = Math.round(block.font_size_pt * 10) / 10;
    return `${name}${extras ? " " + extras : ""} · ${size} pt`;
  }

  function renderEditBoxesOnPage(wrap, tab, pageIdx, blocks) {
    const overlay = wrap.querySelector(".page-overlay");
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

  function activateEditBox(box, wrap, tab, pageIdx, block, dispW, dispH, scale) {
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
    const sel = window.getSelection();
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

      const onMove = (ev) => {
        box.style.left = `${((origLeftPx + (ev.clientX - startClientX)) / dispW) * 100}%`;
        box.style.top = `${((origTopPx + (ev.clientY - startClientY)) / dispH) * 100}%`;
      };
      const onUp = async (ev) => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        const dxNorm = (ev.clientX - startClientX) / dispW;
        const dyNorm = (ev.clientY - startClientY) / dispH;
        if (Math.abs(dxNorm) < 0.002 && Math.abs(dyNorm) < 0.002) return;
        moved = true;
        committed = true;
        state.activeEditor = null;
        try {
          const res = await api("POST", "/api/move-text", {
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
          state.app = res.state;
          const t = activeTab();
          state.blocksByPage.set(`${t.id}_${pageIdx}_${t.revision}`, res.blocks);
          refreshPageImage(t, pageIdx);
          renderEditBoxesOnPage(wrap, t, pageIdx, res.blocks);
        } catch (err) {
          showToast(err.message);
        }
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });

    const commit = async (overrideText) => {
      if (committed || moved) return;
      committed = true;
      state.activeEditor = null;
      const newText = overrideText !== undefined ? overrideText : input.textContent;
      box.classList.remove("selected");
      box.innerHTML = "";
      if (newText === block.text) return;
      try {
        const res = await api("POST", "/api/edit-text", {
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
        state.app = res.state;
        const t = activeTab();
        state.blocksByPage.set(`${t.id}_${pageIdx}_${t.revision}`, res.blocks);
        refreshPageImage(t, pageIdx);
        renderEditBoxesOnPage(wrap, t, pageIdx, res.blocks);
      } catch (err) {
        showToast(err.message);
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
      commit("");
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

  function openNewTextBox(overlay, tab, pageIdx, nx, ny) {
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
    const newColor = last ? last.color_rgba : [20, 22, 28, 255];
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
      const txt = input.textContent.trim();
      box.remove();
      if (!txt) return;
      try {
        const res = await api("POST", "/api/add-text", {
          tab_id: tab.id,
          page_index: pageIdx,
          norm_x: nx,
          norm_y: ny,
          text: txt,
          font_size_pt: newSizePt,
          color_rgba: newColor,
          style: last ? last.style : undefined,
        });
        state.app = res.state;
        const t = activeTab();
        const wrap = overlay.closest(".page-wrapper");
        state.blocksByPage.set(`${t.id}_${pageIdx}_${t.revision}`, res.blocks);
        refreshPageImage(t, pageIdx);
        renderEditBoxesOnPage(wrap, t, pageIdx, res.blocks);
      } catch (err) {
        showToast(err.message);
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

  async function doUndo() {
    const tab = activeTab();
    if (!tab) return;
    if (state.activeEditor) state.activeEditor.cancel();
    try {
      const res = await api("POST", "/api/undo", { tab_id: tab.id });
      state.app = res.state;
      if (res.changed) {
        state.blocksByPage.clear();
        state.currentPage = Math.min(state.currentPage, activeTab().page_count - 1);
        renderAll();
        showToast("Deshecho");
      }
    } catch (err) {
      showToast(err.message);
    }
  }

  async function doRedo() {
    const tab = activeTab();
    if (!tab) return;
    if (state.activeEditor) state.activeEditor.cancel();
    try {
      const res = await api("POST", "/api/redo", { tab_id: tab.id });
      state.app = res.state;
      if (res.changed) {
        state.blocksByPage.clear();
        state.currentPage = Math.min(state.currentPage, activeTab().page_count - 1);
        renderAll();
        showToast("Rehecho");
      }
    } catch (err) {
      showToast(err.message);
    }
  }

  function updatePageControls(tab) {
    $("page-input").value = String(state.currentPage + 1);
    $("page-total").textContent = String(tab.page_count);
    document.querySelectorAll(".thumb-item").forEach((el) => {
      el.classList.toggle("active", Number(el.dataset.page) === state.currentPage);
    });
  }

  function scrollToPage(pageIdx) {
    const tab = activeTab();
    if (!tab) return;
    const clamped = Math.max(0, Math.min(tab.page_count - 1, pageIdx));
    state.currentPage = clamped;
    updatePageControls(tab);
    const wrap = document.querySelector(`.page-wrapper[data-page="${clamped}"]`);
    if (wrap) wrap.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function paintSearchHighlights() {
    document.querySelectorAll(".search-rect").forEach((el) => el.remove());
    state.searchMatches.forEach((m, idx) => {
      const overlay = document.querySelector(`.page-overlay[data-page="${m.page_index}"]`);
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

  async function runSearch() {
    const tab = activeTab();
    const q = $("search-input").value.trim();
    if (!tab || !q) {
      state.searchMatches = [];
      state.activeMatch = -1;
      $("search-count").textContent = "0 / 0";
      paintSearchHighlights();
      return;
    }
    state.searchMatches = await api("GET", `/api/search/${tab.id}?q=${encodeURIComponent(q)}&case=0`);
    state.activeMatch = state.searchMatches.length ? 0 : -1;
    $("search-count").textContent = state.searchMatches.length
      ? `1 / ${state.searchMatches.length}`
      : "0 / 0";
    paintSearchHighlights();
    if (state.activeMatch >= 0) scrollToPage(state.searchMatches[0].page_index);
  }

  function stepSearch(delta) {
    if (!state.searchMatches.length) return;
    state.activeMatch =
      (state.activeMatch + delta + state.searchMatches.length) % state.searchMatches.length;
    $("search-count").textContent = `${state.activeMatch + 1} / ${state.searchMatches.length}`;
    paintSearchHighlights();
    scrollToPage(state.searchMatches[state.activeMatch].page_index);
  }

  async function openDialog() {
    showLoading("Abriendo documento PDF...");
    try {
      const prevTabId = state.app?.active_tab_id;
      const res = await api("POST", "/api/open-dialog");
      state.app = res.state;
      if (res.password_required) {
        hideLoading();
        promptPassword(res.password_required);
        return;
      }
      if (state.app.active_tab_id === prevTabId || !state.app.active_tab_id) {
        hideLoading();
      } else {
        state.currentPage = 0;
        showLoading("Renderizando página 1...");
      }
      renderAll();
    } catch (err) {
      hideLoading();
      showToast(err.message);
    }
  }

  async function openPath(path, password) {
    showLoading(`Abriendo ${path.split(/[\\/]/).pop() || "PDF"}...`);
    try {
      const res = await api("POST", "/api/open-path", { path, password });
      state.app = res.state;
      if (res.password_required) {
        hideLoading();
        promptPassword(res.password_required, res.password_error);
        return;
      }
      $("modal-password").classList.add("hidden");
      state.currentPage = 0;
      showLoading("Renderizando página 1...");
      renderAll();
    } catch (err) {
      hideLoading();
      showToast(err.message);
    }
  }

  function promptPassword(path, err) {
    state.pendingPasswordPath = path;
    $("password-file-label").textContent = `Introduce la contraseña para abrir "${path.split(/[\\/]/).pop()}":`;
    $("password-input").value = "";
    const errEl = $("password-error");
    errEl.textContent = err || "";
    errEl.classList.toggle("hidden", !err);
    $("modal-password").classList.remove("hidden");
    $("password-input").focus();
  }

  async function saveCurrent(saveAs = false) {
    const tab = activeTab();
    if (!tab) return;
    if (state.activeEditor) await state.activeEditor.commit();
    await bakeAllSignaturesForTab(tab.id);
    try {
      const res = await api("POST", "/api/save", { tab_id: tab.id, save_as: saveAs });
      state.app = res.state;
      renderTabStrip();
      if (res.saved_path) showToast(`Guardado en ${res.saved_path}`);
    } catch (err) {
      showToast(err.message);
    }
  }

  document.addEventListener("mousedown", (e) => {
    if (state.activeEditor && !e.target.closest(".edit-box.selected")) {
      state.activeEditor.commit();
    }
  });

  // Hand pan & scroll tracking
  (() => {
    const vp = $("viewport");
    let dragging = false, sx = 0, sy = 0, sl = 0, st = 0;
    vp.addEventListener("mousedown", (e) => {
      if (state.tool !== "hand" || e.button !== 0) return;
      dragging = true;
      vp.classList.add("grabbing");
      sx = e.clientX; sy = e.clientY;
      sl = vp.scrollLeft; st = vp.scrollTop;
    });
    window.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      vp.scrollLeft = sl - (e.clientX - sx);
      vp.scrollTop = st - (e.clientY - sy);
    });
    window.addEventListener("mouseup", () => {
      dragging = false;
      vp.classList.remove("grabbing");
    });

    let scrollTimer = null;
    vp.addEventListener("scroll", () => {
      const tab = activeTab();
      if (!tab) return;
      const vpRect = vp.getBoundingClientRect();
      const mid = vpRect.top + vpRect.height * 0.4;
      let best = state.currentPage;
      let bestDist = Infinity;
      document.querySelectorAll(".page-wrapper").forEach((w) => {
        const r = w.getBoundingClientRect();
        const dist = Math.abs(r.top + r.height * 0.5 - mid);
        if (dist < bestDist) {
          bestDist = dist;
          best = Number(w.dataset.page);
        }
      });
      if (best !== state.currentPage) {
        state.currentPage = best;
        updatePageControls(tab);
      }
      if (state.tool === "edit") {
        clearTimeout(scrollTimer);
        scrollTimer = setTimeout(loadBlocksForVisiblePages, 120);
      }
    });

    vp.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        state.zoomMode = "custom";
        state.zoom = Math.max(0.35, Math.min(3.5, state.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
        if (activeTab()) renderPages(activeTab());
      },
      { passive: false }
    );
  })();

  window.addEventListener("keydown", (e) => {
    const cmd = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    const isTypingInBox = document.activeElement?.isContentEditable || document.activeElement?.tagName === "INPUT";

    if (cmd && (key === "s" || key === "g")) {
      e.preventDefault();
      saveCurrent(e.shiftKey);
    } else if (cmd && key === "z" && !isTypingInBox) {
      e.preventDefault();
      if (e.shiftKey) doRedo();
      else doUndo();
    } else if (cmd && key === "y" && !isTypingInBox) {
      e.preventDefault();
      doRedo();
    } else if (cmd && key === "o") {
      e.preventDefault();
      openDialog();
    } else if (cmd && key === "f") {
      e.preventDefault();
      if (activeTab()) {
        $("search-bar").classList.remove("hidden");
        $("search-input").focus();
      }
    } else if (cmd && key === "p") {
      e.preventDefault();
      if (activeTab()) printCurrentNative();
    } else if (cmd && key === "d") {
      e.preventDefault();
      if (activeTab()) openPropsModal();
    } else if (cmd && (key === "+" || key === "=")) {
      e.preventDefault();
      state.zoomMode = "custom";
      state.zoom = Math.min(3.5, state.zoom * 1.2);
      if (activeTab()) renderPages(activeTab());
    } else if (cmd && key === "-") {
      e.preventDefault();
      state.zoomMode = "custom";
      state.zoom = Math.max(0.35, state.zoom / 1.2);
      if (activeTab()) renderPages(activeTab());
    } else if (cmd && key === "0") {
      e.preventDefault();
      state.zoomMode = "custom";
      state.zoom = 1.0;
      if (activeTab()) renderPages(activeTab());
    } else if (e.key === "Escape") {
      $("search-bar").classList.add("hidden");
      $("modal-props").classList.add("hidden");
      $("modal-export").classList.add("hidden");
      $("modal-sign").classList.add("hidden");
    }
  });

  function openPropsModal() {
    const tab = activeTab();
    if (!tab) return;
    const m = tab.metadata;
    const rows = [
      ["Archivo", tab.title],
      ["Ubicación", tab.path || "(En memoria)"],
      ["Título", m.title || "—"],
      ["Autor", m.author || "—"],
      ["Asunto", m.subject || "—"],
      ["Productor", m.producer || "—"],
      ["Versión PDF", m.pdf_version || "—"],
      ["Páginas", String(m.page_count)],
      ["Cifrado", m.is_encrypted ? "Sí" : "No"],
    ];
    $("props-body").innerHTML = `<div class="props-grid">${rows
      .map(([k, v]) => `<div class="props-key">${k}</div><div class="props-val">${v}</div>`)
      .join("")}</div>`;
    $("modal-props").classList.remove("hidden");
  }

  // Controls wiring
  $("btn-open").onclick = openDialog;
  $("btn-welcome-open").onclick = openDialog;
  $("btn-welcome-sample").onclick = async () => {
    const res = await api("POST", "/api/open-sample");
    state.app = res.state;
    state.currentPage = 0;
    renderAll();
  };
  async function printCurrentNative() {
    const tab = activeTab();
    if (!tab) return;
    if (state.activeEditor) await state.activeEditor.commit();
    await bakeAllSignaturesForTab(tab.id);
    const t = activeTab();
    if (!t) return;

    showToast("Preparando vista de impresión...");
    const printRoot = $("print-root");
    printRoot.innerHTML = "";

    const loaders = [];
    for (let i = 0; i < t.page_count; i++) {
      const div = document.createElement("div");
      div.className = "print-page";
      const img = document.createElement("img");
      const loaded = new Promise((resolve) => {
        img.onload = resolve;
        img.onerror = resolve;
      });
      img.src = `/render/${t.id}/${i}?w=1800&rot=${state.rotation}&inv=0&rev=${t.revision}`;
      div.appendChild(img);
      printRoot.appendChild(div);
      loaders.push(loaded);
    }

    await Promise.all(loaders);
    window.print();
  }

  window.addEventListener("afterprint", () => {
    const printRoot = $("print-root");
    if (printRoot) printRoot.innerHTML = "";
  });

  $("btn-save").onclick = () => saveCurrent(false);
  $("btn-print").onclick = printCurrentNative;
  $("btn-undo").onclick = doUndo;
  $("btn-redo").onclick = doRedo;
  $("btn-tools-catalog").onclick = toggleToolsCatalog;
  $("tools-search").oninput = (e) => {
    state.toolsQuery = e.target.value;
    renderToolsCatalog();
  };
  $("btn-sidebar").onclick = () => {
    state.sidebarOpen = !state.sidebarOpen;
    if (state.sidebarOpen && window.innerWidth < 1080 && state.toolsCatalogOpen) {
      state.toolsCatalogOpen = false;
    }
    renderAll();
  };
  $("btn-ruler-toggle").onclick = toggleRuler;
  $("btn-organize-toggle").onclick = toggleOrganize;
  $("org-close").onclick = toggleOrganize;
  $("org-add-blank").onclick = async () => {
    const tab = activeTab();
    if (!tab) return;
    const res = await api("POST", "/api/add-page", { tab_id: tab.id, page_index: tab.page_count });
    state.app = res.state;
    renderAll();
    showToast("Página en blanco añadida al final");
  };
  async function mergePdfAction() {
    const tab = activeTab();
    showLoading("Combinando archivos PDF...");
    try {
      const res = await api("POST", "/api/merge-pdf", { tab_id: tab ? tab.id : null });
      state.app = res.state;
      if (res.added_pages) {
        state.blocksByPage.clear();
        renderAll();
        showToast(
          tab
            ? `Se unieron ${res.added_pages} páginas nuevas (Ctrl+Z deshacer)`
            : `PDF combinado creado con ${res.added_pages} páginas`
        );
      } else {
        hideLoading();
      }
    } catch (err) {
      hideLoading();
      showToast(err.message);
    } finally {
      if (state.organizeOpen) hideLoading();
    }
  }

  $("org-merge-pdf").onclick = mergePdfAction;
  $("org-page-numbers").onclick = async () => {
    const tab = activeTab();
    if (!tab) return;
    try {
      const res = await api("POST", "/api/add-page-numbers", { tab_id: tab.id, prefix: "Página" });
      state.app = res.state;
      renderAll();
      showToast("Numeración añadida a todas las páginas (Ctrl+Z deshacer)");
    } catch (err) {
      showToast(err.message);
    }
  };
  $("org-extract").onclick = async () => {
    const tab = activeTab();
    if (!tab || state.orgSelected.size === 0) return;
    const indices = Array.from(state.orgSelected).sort((a, b) => a - b);
    try {
      const res = await api("POST", "/api/extract-pages", { tab_id: tab.id, page_indices: indices });
      if (res.path) showToast(`Páginas extraídas en ${res.path}`);
    } catch (err) {
      showToast(err.message);
    }
  };
  $("org-delete-sel").onclick = async () => {
    const tab = activeTab();
    if (!tab || state.orgSelected.size === 0) return;
    const indices = Array.from(state.orgSelected).sort((a, b) => b - a);
    for (const idx of indices) {
      const res = await api("POST", "/api/delete-page", { tab_id: tab.id, page_index: idx });
      state.app = res.state;
    }
    state.orgSelected.clear();
    renderAll();
    showToast(`Eliminadas ${indices.length} página(s)`);
  };

  // Auto-Updater UI
  async function checkUpdates(silent = false) {
    try {
      const info = await api("GET", "/api/check-update");
      state.updateInfo = info;
      if (info.has_update) {
        $("update-pill-text").textContent = `↑ Actualizar a ${info.latest_version}`;
        $("btn-update-available").classList.remove("hidden");
        if (!silent) openUpdateModal(info);
      } else if (!silent) {
        openUpdateModal(info);
      }
    } catch (err) {
      if (!silent) showToast("No se pudo comprobar actualizaciones: " + err.message);
    }
  }

  function openUpdateModal(info) {
    $("update-modal-title").textContent = info.has_update
      ? `Nueva versión disponible: ${info.latest_version}`
      : "LapiPDF está actualizado";
    $("update-version-summary").textContent = info.has_update
      ? `Versión actual: ${info.current_version} → Nueva versión: ${info.latest_version}`
      : `Tienes instalada la última versión (${info.current_version}).`;
    // Las notas vienen en Markdown: se quitan las marcas para leerlas como texto.
    $("update-notes").textContent = (info.notes || "Sin notas adicionales.")
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/^#{1,6}\s*/gm, "");
    const installBtn = $("btn-update-install");
    const dlUrl = info.installer_url || info.portable_url;
    installBtn.classList.toggle("hidden", !info.has_update || !dlUrl);
    installBtn.onclick = async () => {
      installBtn.disabled = true;
      installBtn.textContent = "Descargando...";
      try {
        const res = await api("POST", "/api/install-update", { download_url: dlUrl });
        showToast(`Actualización descargada: ${res.path}`);
        $("modal-update").classList.add("hidden");
      } catch (err) {
        showToast(err.message);
      } finally {
        installBtn.disabled = false;
        installBtn.textContent = "Descargar e instalar";
      }
    };
    $("modal-update").classList.remove("hidden");
  }

  $("btn-check-update").onclick = () => checkUpdates(false);
  $("btn-update-available").onclick = () => state.updateInfo && openUpdateModal(state.updateInfo);
  $("btn-close-update").onclick = () => $("modal-update").classList.add("hidden");
  $("btn-update-later").onclick = () => $("modal-update").classList.add("hidden");
  $("btn-edit-pdf").onclick = () => setTool(state.tool === "edit" ? "select" : "edit");

  document.querySelectorAll("#tool-segmented .seg-btn").forEach((btn) => {
    btn.onclick = () => setTool(btn.dataset.tool);
  });

  document.querySelectorAll(".sidebar-tab").forEach((btn) => {
    btn.onclick = () => {
      state.sidebarTab = btn.dataset.side;
      document.querySelectorAll(".sidebar-tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      if (activeTab()) renderSidebar(activeTab());
    };
  });

  $("btn-add-page").onclick = async () => {
    const tab = activeTab();
    if (!tab) return;
    try {
      const insertAt = state.currentPage + 1;
      const res = await api("POST", "/api/add-page", { tab_id: tab.id, page_index: insertAt });
      state.app = res.state;
      renderAll();
      scrollToPage(insertAt);
      showToast("Página en blanco añadida (Ctrl+Z deshacer)");
    } catch (err) {
      showToast(err.message);
    }
  };
  $("btn-merge-pdf").onclick = mergePdfAction;

  $("btn-export").onclick = () => $("modal-export").classList.remove("hidden");
  $("btn-close-export").onclick = () => $("modal-export").classList.add("hidden");
  $("exp-docx").onclick = async () => {
    const tab = activeTab();
    if (!tab) return;
    $("modal-export").classList.add("hidden");
    await bakeAllSignaturesForTab(tab.id);
    showToast("Abriendo PDF en Microsoft Word...");
    try {
      const res = await api("POST", "/api/export-docx", { tab_id: tab.id });
      if (res.path) showToast(res.path);
    } catch (err) {
      showToast(err.message);
    }
  };
  $("exp-xlsx").onclick = async () => {
    const tab = activeTab();
    if (!tab) return;
    $("modal-export").classList.add("hidden");
    showToast("Exportando a Excel (.xlsx)...");
    try {
      const res = await api("POST", "/api/export-xlsx", { tab_id: tab.id });
      if (res.path) showToast(`Exportado a Excel: ${res.path}`);
    } catch (err) {
      showToast(err.message);
    }
  };
  $("exp-page-png").onclick = async () => {
    const tab = activeTab();
    if (!tab) return;
    $("modal-export").classList.add("hidden");
    await bakeAllSignaturesForTab(tab.id);
    try {
      const res = await api("POST", "/api/export-page-png", {
        tab_id: tab.id,
        page_index: state.currentPage,
      });
      if (res.path) showToast(`Página exportada a ${res.path}`);
    } catch (err) {
      showToast(err.message);
    }
  };
  $("exp-all-png").onclick = async () => {
    const tab = activeTab();
    if (!tab) return;
    $("modal-export").classList.add("hidden");
    await bakeAllSignaturesForTab(tab.id);
    try {
      const res = await api("POST", "/api/export-all-png", { tab_id: tab.id });
      if (res.folder) showToast(`Exportadas ${res.count} páginas PNG en ${res.folder}`);
    } catch (err) {
      showToast(err.message);
    }
  };
  $("exp-txt").onclick = async () => {
    const tab = activeTab();
    if (!tab) return;
    $("modal-export").classList.add("hidden");
    try {
      const res = await api("POST", "/api/export-txt", { tab_id: tab.id });
      if (res.path) showToast(`Texto exportado a ${res.path}`);
    } catch (err) {
      showToast(err.message);
    }
  };
  $("exp-pdf-copy").onclick = () => {
    $("modal-export").classList.add("hidden");
    saveCurrent(true);
  };

  $("btn-search").onclick = () => {
    $("search-bar").classList.toggle("hidden");
    if (!$("search-bar").classList.contains("hidden")) $("search-input").focus();
  };
  $("search-input").oninput = runSearch;
  $("search-input").onkeydown = (e) => {
    if (e.key === "Enter") stepSearch(e.shiftKey ? -1 : 1);
  };
  $("btn-search-prev").onclick = () => stepSearch(-1);
  $("btn-search-next").onclick = () => stepSearch(1);
  $("btn-search-close").onclick = () => {
    $("search-bar").classList.add("hidden");
    state.searchMatches = [];
    paintSearchHighlights();
  };

  $("btn-rot-ccw").onclick = () => {
    state.rotation = (state.rotation + 270) % 360;
    if (activeTab()) renderAll();
  };
  $("btn-rot-cw").onclick = () => {
    state.rotation = (state.rotation + 90) % 360;
    if (activeTab()) renderAll();
  };
  $("btn-props").onclick = openPropsModal;
  $("btn-close-props").onclick = () => $("modal-props").classList.add("hidden");

  $("btn-prev-page").onclick = () => scrollToPage(state.currentPage - 1);
  $("btn-next-page").onclick = () => scrollToPage(state.currentPage + 1);
  $("page-input").onkeydown = (e) => {
    if (e.key === "Enter") {
      const n = parseInt($("page-input").value, 10);
      if (!Number.isNaN(n)) scrollToPage(n - 1);
    }
  };

  $("btn-zoom-in").onclick = () => {
    state.zoomMode = "custom";
    state.zoom = Math.min(3.5, state.zoom * 1.2);
    if (activeTab()) renderPages(activeTab());
  };
  $("btn-zoom-out").onclick = () => {
    state.zoomMode = "custom";
    state.zoom = Math.max(0.35, state.zoom / 1.2);
    if (activeTab()) renderPages(activeTab());
  };
  $("zoom-select").onchange = (e) => {
    const v = e.target.value;
    if (v === "fit-width") state.zoomMode = "fit-width";
    else {
      state.zoomMode = "custom";
      state.zoom = parseFloat(v);
    }
    if (activeTab()) renderPages(activeTab());
  };

  $("theme-select").onchange = async (e) => {
    const theme = e.target.value;
    applyTheme(theme);
    await api("POST", "/api/theme", { theme });
    if (activeTab()) renderAll();
  };

  $("btn-pw-cancel").onclick = () => $("modal-password").classList.add("hidden");
  $("btn-pw-submit").onclick = () =>
    openPath(state.pendingPasswordPath, $("password-input").value);
  $("password-input").onkeydown = (e) => {
    if (e.key === "Enter") openPath(state.pendingPasswordPath, $("password-input").value);
  };

  // Signature Creator Modal
  const sigCanvas = $("sig-canvas");
  const sigCtx = sigCanvas.getContext("2d");
  let sigDrawing = false;
  let sigHasInk = false;

  function clearSigPad() {
    sigCtx.clearRect(0, 0, sigCanvas.width, sigCanvas.height);
    sigHasInk = false;
  }

  function openSignatureModal() {
    clearSigPad();
    $("sig-type-input").value = "";
    $("sig-type-preview").textContent = "Tu Firma";
    state.sigUploadDataUrl = null;
    $("sig-upload-preview-wrap").classList.add("hidden");
    $("modal-sign").classList.remove("hidden");
  }

  sigCanvas.addEventListener("mousedown", (e) => {
    sigDrawing = true;
    sigHasInk = true;
    const r = sigCanvas.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * sigCanvas.width;
    const y = ((e.clientY - r.top) / r.height) * sigCanvas.height;
    sigCtx.strokeStyle = state.sigColor;
    sigCtx.lineWidth = 3.2;
    sigCtx.lineCap = "round";
    sigCtx.lineJoin = "round";
    sigCtx.beginPath();
    sigCtx.moveTo(x, y);
  });
  sigCanvas.addEventListener("mousemove", (e) => {
    if (!sigDrawing) return;
    const r = sigCanvas.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * sigCanvas.width;
    const y = ((e.clientY - r.top) / r.height) * sigCanvas.height;
    sigCtx.lineTo(x, y);
    sigCtx.stroke();
  });
  window.addEventListener("mouseup", () => (sigDrawing = false));

  document.querySelectorAll(".sig-tab").forEach((btn) => {
    btn.onclick = () => {
      state.sigMode = btn.dataset.sigtab;
      document.querySelectorAll(".sig-tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      $("sig-panel-draw").classList.toggle("hidden", state.sigMode !== "draw");
      $("sig-panel-type").classList.toggle("hidden", state.sigMode !== "type");
      $("sig-panel-upload").classList.toggle("hidden", state.sigMode !== "upload");
    };
  });

  document.querySelectorAll("[data-sigcolor]").forEach((btn) => {
    btn.onclick = () => {
      state.sigColor = btn.dataset.sigcolor;
      document.querySelectorAll("[data-sigcolor]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
    };
  });

  $("btn-sig-clear").onclick = clearSigPad;
  $("sig-type-input").oninput = (e) => {
    $("sig-type-preview").textContent = e.target.value || "Tu Firma";
  };
  $("sig-font-select").onchange = (e) => {
    $("sig-type-preview").style.fontFamily = `"${e.target.value}", cursive`;
  };
  $("sig-file-input").onchange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      state.sigUploadDataUrl = reader.result;
      $("sig-upload-preview").src = reader.result;
      $("sig-upload-preview-wrap").classList.remove("hidden");
    };
    reader.readAsDataURL(file);
  };

  $("btn-close-sign").onclick = () => $("modal-sign").classList.add("hidden");
  $("btn-sig-cancel").onclick = () => $("modal-sign").classList.add("hidden");
  $("btn-sig-save").onclick = async () => {
    let dataUrl = null;
    if (state.sigMode === "draw") {
      if (!sigHasInk) return showToast("Dibuja tu firma primero");
      dataUrl = sigCanvas.toDataURL("image/png");
    } else if (state.sigMode === "type") {
      const txt = $("sig-type-input").value.trim();
      if (!txt) return showToast("Escribe tu nombre primero");
      const c = document.createElement("canvas");
      c.width = 520;
      c.height = 160;
      const g = c.getContext("2d");
      const font = $("sig-font-select").value;
      g.fillStyle = state.sigColor;
      g.font = `italic 56px "${font}", cursive`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(txt, c.width / 2, c.height / 2);
      dataUrl = c.toDataURL("image/png");
    } else if (state.sigMode === "upload") {
      if (!state.sigUploadDataUrl) return showToast("Selecciona una imagen primero");
      dataUrl = state.sigUploadDataUrl;
    }

    try {
      const res = await api("POST", "/api/save-signature", {
        name: "Mi firma",
        data_url: dataUrl,
      });
      state.app = res.state;
      state.selectedSigId = res.signature.id;
      $("modal-sign").classList.add("hidden");
      setTool("sign");
      showToast("Firma guardada — haz clic en el PDF para colocarla y ajustar su tamaño");
    } catch (err) {
      showToast(err.message);
    }
  };

  window.openDroppedPdf = (path) => openPath(path);

  (async () => {
    try {
      state.app = await api("GET", "/api/state");
      applyTheme(state.app.theme || "system");
      renderAll();
      // Silent background update check 3s after launch
      setTimeout(() => checkUpdates(true), 3000);
    } catch (err) {
      applyTheme("system");
      showToast("Error iniciando motor PDF: " + (err?.message || err));
    }
  })();
})();
