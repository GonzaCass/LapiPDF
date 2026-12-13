(() => {
  const systemDarkQuery = window.matchMedia("(prefers-color-scheme: dark)");

  const state = {
    app: null,
    themePref: "system",
    tool: "select", // select | hand | draw | line | rect | highlight | stamp | sign | edit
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

  function renderAll() {
    const tab = activeTab();
    const hasDoc = Boolean(tab);

    ["btn-save", "btn-export", "btn-print"].forEach((id) => ($(id).disabled = !hasDoc));
    updateUndoRedoButtons(tab);

    $("toolbar").classList.toggle("hidden", !hasDoc);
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
    let draggedIndex = null;

    for (let i = 0; i < tab.page_count; i++) {
      const card = document.createElement("div");
      card.className = "org-card" + (state.orgSelected.has(i) ? " selected" : "");
      card.draggable = true;
      card.dataset.page = i;

      card.innerHTML = `
        <div class="org-card-actions">
          <button class="org-act org-rot-ccw" title="Rotar 90° izquierda">↺</button>
          <button class="org-act org-rot-cw" title="Rotar 90° derecha">↻</button>
          <button class="org-act org-dup" title="Duplicar página">⧉</button>
          ${tab.page_count > 1 ? `<button class="org-act danger org-del" title="Eliminar página">×</button>` : ""}
        </div>
        <div class="org-thumb-box">
          <img src="/thumb/${tab.id}/${i}?rot=0&inv=${inv}&rev=${tab.revision}" />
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

      card.onclick = (e) => {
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

      // Drag and drop reordering
      card.addEventListener("dragstart", (e) => {
        draggedIndex = i;
        card.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", String(i));
      });
      card.addEventListener("dragend", () => {
        card.classList.remove("dragging");
        document.querySelectorAll(".org-card.drag-over").forEach((c) => c.classList.remove("drag-over"));
      });
      card.addEventListener("dragover", (e) => {
        e.preventDefault();
        if (draggedIndex !== null && draggedIndex !== i) {
          card.classList.add("drag-over");
        }
      });
      card.addEventListener("dragleave", () => card.classList.remove("drag-over"));
      card.addEventListener("drop", async (e) => {
        e.preventDefault();
        card.classList.remove("drag-over");
        const from = draggedIndex !== null ? draggedIndex : parseInt(e.dataTransfer.getData("text/plain"), 10);
        if (Number.isNaN(from) || from === i) return;
        try {
          const res = await api("POST", "/api/reorder-page", {
            tab_id: tab.id,
            from_index: from,
            to_index: i,
          });
          state.app = res.state;
          state.orgSelected.clear();
          state.blocksByPage.clear();
          renderAll();
          showToast(`Página ${from + 1} movida a posición ${i + 1}`);
        } catch (err) {
          showToast(err.message);
        }
      });

      // Card quick actions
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

  function renderSidebar(tab) {
    const thumbsEl = $("sidebar-thumbs");
    const bmEl = $("sidebar-bookmarks");
    $("page-actions").classList.toggle("hidden", state.sidebarTab !== "thumbs");
    thumbsEl.classList.toggle("hidden", state.sidebarTab !== "thumbs");
    bmEl.classList.toggle("hidden", state.sidebarTab !== "bookmarks");

    const inv = document.documentElement.getAttribute("data-theme") === "night" ? 1 : 0;
    thumbsEl.innerHTML = "";
    for (let i = 0; i < tab.page_count; i++) {
      const item = document.createElement("div");
      item.className = "thumb-item" + (i === state.currentPage ? " active" : "");
      item.dataset.page = i;
      item.innerHTML = `
        <div class="thumb-frame">
          <img loading="lazy" src="/thumb/${tab.id}/${i}?rot=${state.rotation}&inv=${inv}&rev=${tab.revision}" />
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
    }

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
    container.innerHTML = "";
    const scale = computeScale(tab);
    state.zoom = scale;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const inv = document.documentElement.getAttribute("data-theme") === "night" ? 1 : 0;

    for (let i = 0; i < tab.page_count; i++) {
      const sz = tab.page_sizes[i] || { width_pt: 595, height_pt: 842 };
      const isSideways = state.rotation % 180 !== 0;
      const wPt = isSideways ? sz.height_pt : sz.width_pt;
      const hPt = isSideways ? sz.width_pt : sz.height_pt;
      const dispW = Math.round(wPt * (96 / 72) * scale);
      const dispH = Math.round(hPt * (96 / 72) * scale);
      const renderW = Math.min(2400, Math.round(dispW * dpr));

      const wrap = document.createElement("div");
      wrap.className = "page-wrapper";
      wrap.dataset.page = i;
      wrap.style.width = `${dispW}px`;
      wrap.style.height = `${dispH}px`;

      const img = document.createElement("img");
      img.className = "page-img";
      img.loading = i < 3 ? "eager" : "lazy";
      img.src = `/render/${tab.id}/${i}?w=${renderW}&rot=${state.rotation}&inv=${inv}&rev=${tab.revision}`;

      const overlay = document.createElement("div");
      overlay.className = "page-overlay";
      overlay.dataset.page = i;

      setupOverlayInteractions(overlay, tab, i, dispW, dispH);

      wrap.append(img, overlay);
      container.appendChild(wrap);
      renderPlacedSignaturesOnPage(overlay, tab, i, dispW, dispH);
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

  function setupOverlayInteractions(overlay, tab, pageIdx, dispW, dispH) {
    overlay.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      if (e.target.closest(".placed-sig")) return;
      const bounds = overlay.getBoundingClientRect();
      const toNorm = (cx, cy) => [
        Math.max(0, Math.min(1, (cx - bounds.left) / bounds.width)),
        Math.max(0, Math.min(1, (cy - bounds.top) / bounds.height)),
      ];
      const [sx, sy] = toNorm(e.clientX, e.clientY);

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
    if (block.is_mono) return '"Consolas", "Courier New", monospace';
    if (block.is_serif) return '"Georgia", "Times New Roman", serif';
    return 'Helvetica, Arial, "Segoe UI", sans-serif';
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
    input.style.fontFamily = 'Helvetica, Arial, "Segoe UI", sans-serif';
    input.style.fontSize = `${Math.round(13 * (96 / 72) * state.zoom)}px`;
    input.style.color = "#14161c";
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
          font_size_pt: 13.0,
          color_rgba: [20, 22, 28, 255],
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
    const res = await api("POST", "/api/open-dialog");
    state.app = res.state;
    state.currentPage = 0;
    if (res.password_required) promptPassword(res.password_required);
    renderAll();
  }

  async function openPath(path, password) {
    const res = await api("POST", "/api/open-path", { path, password });
    state.app = res.state;
    if (res.password_required) {
      promptPassword(res.password_required, res.password_error);
      return;
    }
    $("modal-password").classList.add("hidden");
    state.currentPage = 0;
    renderAll();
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
  $("btn-sidebar").onclick = () => {
    state.sidebarOpen = !state.sidebarOpen;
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
  $("org-merge-pdf").onclick = async () => {
    const tab = activeTab();
    if (!tab) return;
    const res = await api("POST", "/api/merge-pdf", { tab_id: tab.id });
    state.app = res.state;
    if (res.added_pages) {
      renderAll();
      showToast(`Se unieron ${res.added_pages} páginas`);
    }
  };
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
    $("update-notes").textContent = info.notes || "Sin notas adicionales.";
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
  $("btn-merge-pdf").onclick = async () => {
    const tab = activeTab();
    if (!tab) return;
    try {
      const res = await api("POST", "/api/merge-pdf", { tab_id: tab.id });
      state.app = res.state;
      if (res.added_pages) {
        renderAll();
        showToast(`Se combinaron ${res.added_pages} páginas nuevas`);
      }
    } catch (err) {
      showToast(err.message);
    }
  };

  $("btn-export").onclick = () => $("modal-export").classList.remove("hidden");
  $("btn-close-export").onclick = () => $("modal-export").classList.add("hidden");
  $("exp-docx").onclick = async () => {
    const tab = activeTab();
    if (!tab) return;
    $("modal-export").classList.add("hidden");
    showToast("Exportando a Word (.docx)...");
    try {
      const res = await api("POST", "/api/export-docx", { tab_id: tab.id });
      if (res.path) showToast(`Exportado a Word: ${res.path}`);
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
