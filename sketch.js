const STORAGE_LEGACY_V4 = "infinite-journal-v4";
const EFFECT_CHOICES = ["red", "grow", "tilt", "shake", "fade", "chaos"];

const state = {
  camera: { x: 0, y: 0, zoom: 1, updatedAt: 0 },
  blocks: [],
  photos: [],
  effectsUi: { selectionOpacity: 1 },
  wordEffects: {},
  wordCounts: {},
  wordProgress: {},
  minimap: true,
  uiMode: "desktop",
  selected: null,
  pan: null,
  drag: null,
  resize: null,
  rotate: null,
  animatedSpans: [],
  pinch: null,
  lastTap: { t: 0, x: 0, y: 0 },
  remoteEditing: {},
  _localWordsAt: 0,
  _localMinimapAt: 0,
  blockHold: null,
  lastCreatedBlockId: null,
};

const dom = {};
let saveTimer = null;
let saveFlashTimer = null;
let rafId = null;
let syncingFromRemote = false;
let remoteHydrated = false;

function backupKey() {
  const jid = (window.JournalSync && JournalSync.journalId) || "default";
  return `infinite-journal-v5-${jid}`;
}

const REMOTE_GRACE_MS = 8000;
const BLOCK_LONG_PRESS_MS = 150;
const BLOCK_COLLIDE_PADDING = 20;

function onJournalSyncStatus(_status) {
  /* Le point de statut est mis à jour dans journal-sync.js */
}

function applyRemoteEditingPresence(map) {
  state.remoteEditing = map && typeof map === "object" ? map : {};
  refreshEditingBadges();
}

function refreshEditingBadges() {
  const sid = window.JournalSync && JournalSync.sessionId;
  dom.world?.querySelectorAll(".node").forEach((el) => {
    const id = el.dataset.id;
    const ed = state.remoteEditing[id];
    const badge = el.querySelector(".node-remote-badge");
    if (!badge) return;
    const show = !!(ed && ed.by && sid && ed.by !== sid);
    badge.hidden = !show;
  });
}

function mergeRemoteBlocks(r) {
  const rkeys = new Set(Object.keys(r));
  const byId = {};
  state.blocks.forEach((lb) => {
    byId[lb.id] = { ...lb };
  });
  for (const id of rkeys) {
    const rb = r[id];
    if (!rb || !rb.id) continue;
    const lb = byId[id];
    const ru = Number(rb.updatedAt) || 0;
    const lu = Number(lb?.updatedAt) || 0;
    if (!lb || ru >= lu) byId[id] = { ...rb };
  }
  state.blocks = Object.values(byId);
}

function mergeRemotePhotos(r) {
  const rkeys = new Set(Object.keys(r));
  const byId = {};
  state.photos.forEach((lp) => {
    byId[lp.id] = { ...lp };
  });
  for (const id of rkeys) {
    const rp = r[id];
    if (!rp || !rp.id) continue;
    const lp = byId[id];
    const ru = Number(rp.updatedAt) || 0;
    const lu = Number(lp?.updatedAt) || 0;
    if (!lp || ru >= lu) byId[id] = { ...rp };
  }
  state.photos = Object.values(byId);
}

function mergeRemoteJournalData(data) {
  if ("camera" in data && data.camera && typeof data.camera === "object") {
    const ru = Number(data.camera.updatedAt) || 0;
    const lu = Number(state.camera.updatedAt) || 0;
    if (ru >= lu) {
      state.camera.x = data.camera.x;
      state.camera.y = data.camera.y;
      state.camera.zoom = data.camera.zoom;
      state.camera.updatedAt = ru;
    }
    updateZoomLabel();
  }

  if ("blocks" in data) mergeRemoteBlocks(data.blocks && typeof data.blocks === "object" ? data.blocks : {});
  if ("photos" in data) mergeRemotePhotos(data.photos && typeof data.photos === "object" ? data.photos : {});

  if (typeof data.wordsUpdatedAt === "number") {
    const ru = data.wordsUpdatedAt;
    const lu = state._localWordsAt || 0;
    if (ru >= lu) {
      if (data.wordEffects && typeof data.wordEffects === "object") state.wordEffects = { ...data.wordEffects };
      if (data.wordProgress && typeof data.wordProgress === "object") state.wordProgress = { ...data.wordProgress };
      state._localWordsAt = ru;
    }
  }

  if ("minimap" in data && typeof data.minimap === "boolean") {
    const ru = Number(data.minimapUpdatedAt) || 0;
    if (ru >= (state._localMinimapAt || 0)) {
      state.minimap = data.minimap;
      state._localMinimapAt = ru;
      if (dom.chkMinimap) dom.chkMinimap.checked = state.minimap;
      updateMinimapVisibility();
    }
  }
}

function flushPushEverything() {
  if (!window.JournalSync || !JournalSync.isEnabled()) return;
  const now = Date.now();
  state.camera.updatedAt = now;
  JournalSync.pushCamera(state.camera);
  state.blocks.forEach((b) => {
    JournalSync.pushBlock({ ...b, updatedAt: now });
  });
  state.photos.forEach((p) => {
    JournalSync.pushPhoto({ ...p, updatedAt: now });
  });
  state._localWordsAt = now;
  JournalSync.pushWordData(state.wordEffects, state.wordProgress, now);
  state._localMinimapAt = now;
  JournalSync.pushMinimap(state.minimap, now);
}

function persistLocalSnapshot() {
  const corePayload = {
    camera: state.camera,
    blocks: state.blocks,
    wordEffects: state.wordEffects,
    wordProgress: state.wordProgress,
    wordCounts: state.wordCounts,
    minimap: state.minimap,
    uiMode: state.uiMode,
    _localWordsAt: state._localWordsAt,
    _localMinimapAt: state._localMinimapAt,
    savedAt: Date.now(),
  };
  try {
    localStorage.setItem("infinite-journal-core", JSON.stringify(corePayload));
  } catch (_eCore) {
    // ignore core failure
  }

  const fullPayload = {
    ...corePayload,
    photos: state.photos,
  };
  try {
    localStorage.setItem(backupKey(), JSON.stringify(fullPayload));
    localStorage.setItem("infinite-journal-last-snapshot", JSON.stringify(fullPayload));
    try {
      localStorage.removeItem(`${backupKey()}-lite`);
    } catch (_e2) {
      // ignore
    }
    return true;
  } catch (_e) {
    try {
      // Fallback si quota dépassé (souvent causé par des images base64 trop lourdes).
      const litePayload = {
        ...fullPayload,
        photos: state.photos.map((p) => ({
          ...p,
          src: "",
          _srcOmitted: true,
        })),
      };
      localStorage.setItem(`${backupKey()}-lite`, JSON.stringify(litePayload));
      localStorage.setItem("infinite-journal-last-snapshot-lite", JSON.stringify(litePayload));
      return true;
    } catch (_e2) {
      return false;
    }
  }
}

function applyRemoteFirebaseData(data) {
  if (!window.JournalSync) return;
  syncingFromRemote = true;
  try {
    const emptyRemote = !data || Object.keys(data).length === 0;
    if (!remoteHydrated) {
      remoteHydrated = true;
      if (emptyRemote && (state.blocks.length > 0 || state.photos.length > 0) && JournalSync.isEnabled()) {
        flushPushEverything();
        return;
      }
    }
    if (data && typeof data === "object") mergeRemoteJournalData(data);
    renderAll();
    refreshEditingBadges();
  } finally {
    syncingFromRemote = false;
    persistLocalSnapshot();
  }
}

function syncToFirebase() {
  if (!window.JournalSync || !JournalSync.isEnabled() || syncingFromRemote) return;
  const now = Date.now();
  state.camera.updatedAt = now;
  JournalSync.pushCamera(state.camera);
  for (const b of state.blocks) JournalSync.pushBlock(b);
  for (const p of state.photos) JournalSync.pushPhoto(p);
  state._localWordsAt = now;
  JournalSync.pushWordData(state.wordEffects, state.wordProgress, now);
  state._localMinimapAt = now;
  JournalSync.pushMinimap(state.minimap, now);
}

function setup() {
  const canvas = createCanvas(window.innerWidth, window.innerHeight);
  canvas.parent("canvas-wrap");
  canvas.style("pointer-events", "none");
  bindDOM();
  if (window.JournalSync) JournalSync.initUrlEarly();
  loadLocalBackup();
  if (window.JournalSync) {
    JournalSync.onRemoteData = applyRemoteFirebaseData;
    JournalSync.onEditing = applyRemoteEditingPresence;
    JournalSync.onStatus = onJournalSyncStatus;
    JournalSync.init();
  }
  applyUiMode();
  renderAll();
  applyUiMode();
  updateZoomLabel();
  updateMinimapVisibility();
  startAnimationLoop();
  setupVisualViewport();
}

function draw() {
  drawGrid();
  drawMinimap();
}

function drawGrid() {
  background("#f0ebe0");
  stroke(200, 191, 170, 75);
  strokeWeight(1);
  const spacing = 24;
  const left = screenToWorld(0, 0).x;
  const right = screenToWorld(width, 0).x;
  const top = screenToWorld(0, 0).y;
  const bottom = screenToWorld(0, height).y;
  const startX = Math.floor(left / spacing) * spacing;
  const startY = Math.floor(top / spacing) * spacing;
  for (let x = startX; x <= right + spacing; x += spacing) {
    for (let y = startY; y <= bottom + spacing; y += spacing) {
      const p = worldToScreen(x, y);
      point(p.x, p.y);
    }
  }
}

function windowResized() {
  resizeCanvas(window.innerWidth, window.innerHeight);
}

function bindDOM() {
  dom.app = document.getElementById("app");
  dom.canvasStage = document.getElementById("canvas-stage");
  dom.world = document.getElementById("world-layer");
  dom.zoom = document.getElementById("zoom-indicator");
  dom.save = document.getElementById("save-indicator");
  dom.effectsPanel = document.getElementById("effects-panel");
  dom.effectsList = document.getElementById("effects-list");
  dom.minimapWrap = document.getElementById("minimap-wrap");
  dom.minimap = document.getElementById("minimap");
  dom.btnNew = document.getElementById("btn-new-block");
  dom.btnEffects = document.getElementById("btn-effects");
  dom.btnExportMap = document.getElementById("btn-export-map");
  dom.btnExportJson = document.getElementById("btn-export-json");
  dom.btnUiMode = document.getElementById("btn-ui-mode");
  dom.photoInput = document.getElementById("photo-input");
  dom.jsonInput = document.getElementById("json-input");
  dom.chkMinimap = document.getElementById("chk-minimap");

  dom.effectsList.innerHTML = `
    <div class="effect-option">Effets automatiques aléatoires par mot répété</div>
    <div class="effect-option">Rouge progressif, grossissement, rotation, tremblement, fondu, chaos</div>
    <div class="effect-section">
      <div class="effect-title">Opacité (sélection)</div>
      <div class="effect-row">
        <input id="fx-opacity" class="fx-range" type="range" min="10" max="100" step="1" value="100" />
        <output id="fx-opacity-val" class="fx-output">100%</output>
      </div>
      <div class="effect-hint">Sélectionne un bloc ou une photo, puis ajuste.</div>
    </div>
  `;

  dom.fxOpacity = document.getElementById("fx-opacity");
  dom.fxOpacityVal = document.getElementById("fx-opacity-val");
  dom.fxOpacity?.addEventListener("input", () => {
    const pct = clamp(Number(dom.fxOpacity.value) || 100, 10, 100);
    state.effectsUi.selectionOpacity = pct / 100;
    if (dom.fxOpacityVal) dom.fxOpacityVal.textContent = `${pct}%`;
    applySelectionOpacity();
  });

  dom.btnNew.addEventListener("click", createRandomBlockNearLast);
  dom.btnEffects.addEventListener("click", () => {
    dom.effectsPanel.hidden = !dom.effectsPanel.hidden;
  });
  dom.btnExportMap.addEventListener("click", exportFullMap);
  dom.btnExportJson?.addEventListener("click", exportJournalJson);
  dom.btnUiMode.addEventListener("click", () => {
    state.uiMode = state.uiMode === "mobile" ? "desktop" : "mobile";
    applyUiMode();
    queueSave();
  });
  dom.photoInput.addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    importPhoto(file);
    dom.photoInput.value = "";
  });
  dom.jsonInput?.addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    importJournalJson(file);
    dom.jsonInput.value = "";
  });
  dom.chkMinimap.addEventListener("change", () => {
    state.minimap = dom.chkMinimap.checked;
    state._localMinimapAt = Date.now();
    updateMinimapVisibility();
    queueSave();
  });

  dom.app.addEventListener("dblclick", (e) => {
    if (e.target.closest("#toolbar") || e.target.closest(".node") || e.target.closest(".photo")) return;
    const p = screenToWorld(e.clientX, e.clientY);
    createBlock(p.x, p.y);
  });

  dom.app.addEventListener("mousedown", onPointerDown);
  window.addEventListener("mousemove", onPointerMove);
  window.addEventListener("mouseup", onPointerUp);
  dom.app.addEventListener("wheel", onWheel, { passive: false });

  dom.app.addEventListener("touchstart", onTouchStart, { passive: false });
  dom.app.addEventListener("touchmove", onTouchMove, { passive: false });
  dom.app.addEventListener("touchend", onTouchEnd, { passive: false });
  dom.app.addEventListener("touchcancel", onTouchEnd, { passive: false });

  window.addEventListener("beforeunload", () => {
    if (window.JournalSync && JournalSync.isEnabled()) JournalSync.clearAllMyEditing();
    flushPendingSave();
  });
  window.addEventListener("pagehide", flushPendingSave);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushPendingSave();
  });

}

function getMinBlockWidth() {
  return state.uiMode === "mobile" ? 280 : 220;
}

function applyUiMode() {
  dom.app.classList.toggle("mode-mobile", state.uiMode === "mobile");
  dom.app.classList.toggle("mode-desktop", state.uiMode !== "mobile");
  for (const b of state.blocks) {
    const el = dom.world.querySelector(`.node[data-id="${b.id}"]`);
    if (el) el.style.width = `${Math.max(getMinBlockWidth(), b.w)}px`;
    b.w = Math.max(getMinBlockWidth(), b.w);
  }
  updateKeyboardShift();
}

function setupVisualViewport() {
  const vv = window.visualViewport;
  if (!vv) return;
  const onVv = () => updateKeyboardShift();
  vv.addEventListener("resize", onVv);
  vv.addEventListener("scroll", onVv);
  window.addEventListener("focusin", onVv);
  window.addEventListener("focusout", onVv);
}

function updateKeyboardShift() {
  if (!dom.canvasStage) return;
  if (state.uiMode !== "mobile" || !window.visualViewport) {
    dom.canvasStage.style.transform = "";
    return;
  }
  const ae = document.activeElement;
  const inField =
    ae &&
    (ae.classList.contains("node-editor") || ae.classList.contains("photo-caption"));
  if (!inField) {
    dom.canvasStage.style.transform = "";
    return;
  }
  const vv = window.visualViewport;
  const hidden = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
  const shift = Math.min(hidden, window.innerHeight * 0.38);
  dom.canvasStage.style.transform = shift > 0 ? `translateY(-${shift}px)` : "";
}

function onTouchStart(e) {
  if (state.uiMode !== "mobile") return;
  const onUi = e.target.closest("#toolbar") || e.target.closest("#effects-panel");
  if (onUi) return;

  if (e.touches.length === 2) {
    state.pan = null;
    const t0 = e.touches[0];
    const t1 = e.touches[1];
    const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
    const cx = (t0.clientX + t1.clientX) / 2;
    const cy = (t0.clientY + t1.clientY) / 2;
    const before = screenToWorld(cx, cy);
    state.pinch = {
      dist,
      zoom0: state.camera.zoom,
      x0: state.camera.x,
      y0: state.camera.y,
      cx,
      cy,
      wx: before.x,
      wy: before.y,
    };
    e.preventDefault();
    return;
  }

  if (e.touches.length === 1) {
    state.pinch = null;
    const t = e.touches[0];
    const onField = e.target.closest(".node-editor") || e.target.closest(".photo-caption");
    if (onField) return;

    const node = e.target.closest(".node");
    const photoEl = e.target.closest(".photo");
    if (node && e.target.closest(".node-resize")) {
      setSelection("block", node.dataset.id);
      state.resize = { type: "block", id: node.dataset.id };
      state.pan = null;
      e.preventDefault();
      return;
    }
    if (photoEl) {
      if (e.target.closest(".photo-delete")) return;
      if (e.target.classList.contains("photo-rotate")) {
        setSelection("photo", photoEl.dataset.id);
        state.rotate = { id: photoEl.dataset.id };
        state.pan = null;
        e.preventDefault();
        return;
      }
      if (e.target.classList.contains("photo-handle")) {
        setSelection("photo", photoEl.dataset.id);
        state.resize = { type: "photo", id: photoEl.dataset.id };
        state.pan = null;
        e.preventDefault();
        return;
      }
      startDragAt(t.clientX, t.clientY, "photo", photoEl.dataset.id, e);
      e.preventDefault();
      return;
    }

    const onBlock = !!node;
    const onPhoto = !!photoEl;
    const now = Date.now();
    const dt = now - state.lastTap.t;
    const dx = t.clientX - state.lastTap.x;
    const dy = t.clientY - state.lastTap.y;
    if (dt < 320 && Math.hypot(dx, dy) < 45 && !onBlock && !onPhoto) {
      const p = screenToWorld(t.clientX, t.clientY);
      createBlock(p.x - getMinBlockWidth() / 2, p.y - 40);
      state.lastTap = { t: 0, x: 0, y: 0 };
      e.preventDefault();
      return;
    }
    state.lastTap = { t: now, x: t.clientX, y: t.clientY };

    if (!onBlock && !onPhoto) {
      state.pan = { x: t.clientX, y: t.clientY, cx: state.camera.x, cy: state.camera.y };
      dom.app.classList.add("is-panning");
      e.preventDefault();
    }
  }
}

function onTouchMove(e) {
  if (state.uiMode !== "mobile") return;
  if (state.blockHold && !state.blockHold.dragging && e.touches.length === 1) {
    const t = e.touches[0];
    updateBlockHoldMove(t.clientX, t.clientY);
    if (state.blockHold.dragging) {
      e.preventDefault();
      return;
    }
  }
  if (state.drag || state.resize || state.rotate) {
    if (e.touches.length === 1) {
      handleMoveClient(e.touches[0].clientX, e.touches[0].clientY);
      e.preventDefault();
    }
    return;
  }
  if (e.touches.length === 2 && state.pinch) {
    const t0 = e.touches[0];
    const t1 = e.touches[1];
    const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
    const ratio = dist / Math.max(1e-6, state.pinch.dist);
    let z = clamp(state.pinch.zoom0 * ratio, 0.2, 3);
    state.camera.zoom = z;
    state.camera.x = state.pinch.x0;
    state.camera.y = state.pinch.y0;
    const cx = (t0.clientX + t1.clientX) / 2;
    const cy = (t0.clientY + t1.clientY) / 2;
    const after = worldToScreen(state.pinch.wx, state.pinch.wy);
    state.camera.x += cx - after.x;
    state.camera.y += cy - after.y;
    updateZoomLabel();
    updateWorldTransform();
    e.preventDefault();
    return;
  }

  if (e.touches.length === 1 && state.pan) {
    handleMoveClient(e.touches[0].clientX, e.touches[0].clientY);
    e.preventDefault();
  }
}

function onTouchEnd(e) {
  if (state.uiMode !== "mobile") return;
  if (state.blockHold && e.touches.length === 0) {
    releaseBlockHold(true);
  }
  if (e.touches.length < 2) state.pinch = null;
  if (e.touches.length === 0) {
    const had = state.pan || state.drag || state.resize || state.rotate;
    const drag = state.drag;
    const resize = state.resize;
    const rotate = state.rotate;
    state.pan = null;
    state.drag = null;
    state.resize = null;
    state.rotate = null;
    dom.app.classList.remove("is-panning");
    dom.app.classList.remove("is-block-dragging");
    if (drag) {
      const t = getById(drag.type, drag.id);
      if (t) t.updatedAt = Date.now();
    }
    if (resize) {
      const t = getById(resize.type, resize.id);
      if (t) t.updatedAt = Date.now();
    }
    if (rotate) {
      const p = getById("photo", rotate.id);
      if (p) p.updatedAt = Date.now();
    }
    if (had && drag) flushPendingSave();
    else if (had) queueSave();
  }
}

async function exportFullMap() {
  // Tentative d'export vectoriel (SVG->PDF). Fallback raster sinon.
  try {
    const ok = await exportFullMapVectorPdf();
    if (ok) return;
  } catch (_e) {
    // ignore and fallback
  }
  await exportFullMapRaster();
}

function getMapBoundsInStagePx() {
  const stage = dom.canvasStage.getBoundingClientRect();
  const nodes = [...dom.world.querySelectorAll(".node, .photo")];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  if (nodes.length === 0) {
    minX = 0;
    minY = 0;
    maxX = 400;
    maxY = 300;
  } else {
    for (const el of nodes) {
      const r = el.getBoundingClientRect();
      minX = Math.min(minX, r.left - stage.left);
      minY = Math.min(minY, r.top - stage.top);
      maxX = Math.max(maxX, r.right - stage.left);
      maxY = Math.max(maxY, r.bottom - stage.top);
    }
  }

  return { stage, nodes, minX, minY, maxX, maxY };
}

function svgEscapeText(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function wrapTextLines(text, maxCharsPerLine) {
  const paragraphs = String(text || "").replace(/\r/g, "").split("\n");
  const out = [];
  for (const para of paragraphs) {
    if (!para.trim()) {
      out.push("");
      continue;
    }
    const words = para.split(/\s+/).filter(Boolean);
    let line = "";
    for (const w of words) {
      if (!line) {
        line = w;
        continue;
      }
      if ((line.length + 1 + w.length) <= maxCharsPerLine) {
        line += ` ${w}`;
      } else {
        out.push(line);
        line = w;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

function buildMapSvgString(items, bounds, paddingPx = 80) {
  const bw = Math.max(1, Math.ceil(bounds.maxX - bounds.minX + 2 * paddingPx));
  const bh = Math.max(1, Math.ceil(bounds.maxY - bounds.minY + 2 * paddingPx));
  const M = paddingPx;

  const bg = "#f0ebe0";
  const spacing = 24;
  const dotColor = "rgba(200,191,170,0.5)";

  let body = "";
  body += `<rect x="0" y="0" width="${bw}" height="${bh}" fill="${bg}"></rect>`;
  body += `<defs>
    <pattern id="p-dots" width="${spacing}" height="${spacing}" patternUnits="userSpaceOnUse">
      <circle cx="1" cy="1" r="1" fill="${dotColor}"></circle>
    </pattern>
  </defs>`;
  body += `<rect x="0" y="0" width="${bw}" height="${bh}" fill="url(#p-dots)"></rect>`;

  for (const it of items) {
    const x = it.x - bounds.minX + M;
    const y = it.y - bounds.minY + M;
    const opacity = clamp(Number(it.o ?? 1), 0.05, 1);
    if (it.type === "block") {
      const w = Math.max(getMinBlockWidth(), Number(it.w) || 320);
      const h = 140;
      const padX = 10;
      const padTop = 52;
      const fontSize = 22;
      const charsPerLine = Math.max(10, Math.floor((w - padX * 2) / (fontSize * 0.55)));
      const lines = wrapTextLines(it.text || "", charsPerLine).slice(0, 12);

      body += `<g opacity="${opacity}">`;
      body += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#faf7f2" stroke="#c8bfaa" stroke-width="1"></rect>`;
      body += `<line x1="${x + 10}" y1="${y + 34}" x2="${x + w - 10}" y2="${y + 34}" stroke="#e0d8cc" stroke-width="1"></line>`;
      body += `<text x="${x + padX}" y="${y + padTop}" fill="#302a22" font-family="AppHelvetica, Helvetica, Arial, sans-serif" font-size="${fontSize}" xml:space="preserve">`;
      for (let i = 0; i < lines.length; i += 1) {
        const line = svgEscapeText(lines[i]);
        const dy = i === 0 ? 0 : Math.round(fontSize * 1.25);
        body += `<tspan x="${x + padX}" dy="${dy}">${line}</tspan>`;
      }
      body += `</text>`;
      body += `</g>`;
    } else if (it.type === "photo") {
      const w = Math.max(130, Number(it.w) || 240);
      const h = Math.max(100, Number(it.h) || 180);
      const r = Number(it.r) || 0;
      const cx = x + w / 2;
      const cy = y + h / 2;
      body += `<g opacity="${opacity}" transform="rotate(${(r * 180) / Math.PI} ${cx} ${cy})">`;
      body += `<rect x="${x - 12}" y="${y - 12}" width="${w + 24}" height="${h + 42}" fill="#ffffff" stroke="none"></rect>`;
      if (it.src) {
        body += `<image x="${x}" y="${y}" width="${w}" height="${h}" href="${it.src}" preserveAspectRatio="xMidYMid slice"></image>`;
      }
      body += `</g>`;
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${bw}" height="${bh}" viewBox="0 0 ${bw} ${bh}">
    ${body}
  </svg>`;
}

async function exportFullMapVectorPdf() {
  const { jsPDF } = window.jspdf || {};
  const svg2pdf = window.svg2pdf || (window.svg2pdfjs && window.svg2pdfjs.svg2pdf);
  if (!jsPDF || !svg2pdf) return false;

  const prev = dom.world.style.transform;
  dom.world.style.transform = "translate(0px, 0px) scale(1)";
  await new Promise((r) => requestAnimationFrame(r));
  try {
    const b = getMapBoundsInStagePx();
    const items = [
      ...state.blocks.map((x) => ({ ...x, type: "block" })),
      ...state.photos.map((x) => ({ ...x, type: "photo" })),
    ];
    const svgStr = buildMapSvgString(items, b, 80);

    const svgEl = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svgEl.innerHTML = svgStr.replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
    const vb = /viewBox="([^"]+)"/.exec(svgStr);
    const w = /width="([^"]+)"/.exec(svgStr);
    const h = /height="([^"]+)"/.exec(svgStr);
    if (vb) svgEl.setAttribute("viewBox", vb[1]);
    if (w) svgEl.setAttribute("width", w[1]);
    if (h) svgEl.setAttribute("height", h[1]);

    const bw = Number(w?.[1] || 800);
    const bh = Number(h?.[1] || 600);
    const orientation = bw >= bh ? "landscape" : "portrait";
    const pdf = new jsPDF({ unit: "mm", format: "a4", orientation });
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const margin = 10;
    const drawW = pageW - margin * 2;
    const drawH = pageH - margin * 2;
    const fitScale = Math.min(drawW / bw, drawH / bh);
    const x = (pageW - bw * fitScale) / 2;
    const y = (pageH - bh * fitScale) / 2;

    await svg2pdf(svgEl, pdf, { x, y, width: bw * fitScale, height: bh * fitScale });
    const d = new Date();
    const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    pdf.save(`map-journal-${ds}-vector.pdf`);
    return true;
  } finally {
    dom.world.style.transform = prev;
  }
}

async function exportFullMapRaster() {
  if (!window.html2canvas) return;
  const prev = dom.world.style.transform;
  dom.world.style.transform = "translate(0px, 0px) scale(1)";
  await new Promise((r) => requestAnimationFrame(r));

  const { stage, nodes, minX, minY, maxX, maxY } = getMapBoundsInStagePx();

  const M = 80;
  const bw = Math.max(1, Math.ceil(maxX - minX + 2 * M));
  const bh = Math.max(1, Math.ceil(maxY - minY + 2 * M));

  const root = document.createElement("div");
  root.setAttribute("data-export-map", "1");
  root.style.cssText = `position:fixed;left:-24000px;top:0;width:${bw}px;height:${bh}px;overflow:hidden;`;
  root.style.backgroundColor = "#f0ebe0";
  root.style.backgroundImage =
    "radial-gradient(circle, rgba(200,191,170,0.5) 1px, transparent 1px)";
  root.style.backgroundSize = "24px 24px";

  for (const el of nodes) {
    const r = el.getBoundingClientRect();
    const x1 = r.left - stage.left;
    const y1 = r.top - stage.top;
    const c = el.cloneNode(true);
    c.querySelectorAll(".node-delete, .node-resize, .photo-delete, .photo-handle, .photo-rotate").forEach((x) => x.remove());
    c.classList.remove("selected");
    c.style.position = "absolute";
    c.style.left = `${x1 - minX + M}px`;
    c.style.top = `${y1 - minY + M}px`;
    c.style.margin = "0";
    if (el.style.width) c.style.width = el.style.width;
    if (el.style.transform) c.style.transform = el.style.transform;
    if (el.style.opacity) c.style.opacity = el.style.opacity;
    root.appendChild(c);
  }

  document.body.appendChild(root);

  const maxExport = 8000;
  const scale = Math.min(2, maxExport / bw);
  try {
    const canvas = await window.html2canvas(root, {
      scale,
      width: bw,
      height: bh,
      backgroundColor: "#f0ebe0",
      useCORS: true,
      logging: false,
    });
    const d = new Date();
    const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const imgData = canvas.toDataURL("image/png");
    const { jsPDF } = window.jspdf || {};
    if (!jsPDF) return;
    const orientation = bw >= bh ? "landscape" : "portrait";
    const pdf = new jsPDF({ unit: "mm", format: "a4", orientation });
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const margin = 10;
    const drawW = pageW - margin * 2;
    const drawH = pageH - margin * 2;
    const fitScale = Math.min(drawW / bw, drawH / bh);
    const imgW = bw * fitScale;
    const imgH = bh * fitScale;
    const x = (pageW - imgW) / 2;
    const y = (pageH - imgH) / 2;
    pdf.addImage(imgData, "PNG", x, y, imgW, imgH);
    pdf.save(`map-journal-${ds}.pdf`);
  } finally {
    root.remove();
    dom.world.style.transform = prev;
  }
}

function onPointerDown(e) {
  const onUI = e.target.closest("#toolbar") || e.target.closest("#effects-panel");
  if (onUI) return;
  const onBlock = e.target.closest(".node");
  const onPhoto = e.target.closest(".photo");
  const onBackground = !onBlock && !onPhoto;

  if (e.button === 1 || (e.button === 0 && onBackground)) {
    state.pan = { x: e.clientX, y: e.clientY, cx: state.camera.x, cy: state.camera.y };
    dom.app.classList.add("is-panning");
    e.preventDefault();
    return;
  }

  if (onBackground) clearSelection();
}

function handleMoveClient(clientX, clientY) {
  if (state.pan) {
    state.camera.x = state.pan.cx + (clientX - state.pan.x);
    state.camera.y = state.pan.cy + (clientY - state.pan.y);
    updateWorldTransform();
    return;
  }

  if (state.drag) {
    const p = screenToWorld(clientX, clientY);
    const t = getById(state.drag.type, state.drag.id);
    if (!t) return;
    t.x = p.x - state.drag.dx;
    t.y = p.y - state.drag.dy;
    renderItem(t, state.drag.type, false);
    return;
  }

  if (state.resize) {
    const p = screenToWorld(clientX, clientY);
    const t = getById(state.resize.type, state.resize.id);
    if (!t) return;
    if (state.resize.type === "block") {
      t.w = Math.max(getMinBlockWidth(), p.x - t.x);
    } else {
      t.w = Math.max(130, p.x - t.x);
      t.h = Math.max(100, p.y - t.y);
    }
    renderItem(t, state.resize.type, false);
    return;
  }

  if (state.rotate) {
    const p = screenToWorld(clientX, clientY);
    const photo = getById("photo", state.rotate.id);
    if (!photo) return;
    photo.r = Math.atan2(p.y - (photo.y + photo.h / 2), p.x - (photo.x + photo.w / 2));
    renderPhoto(photo, false);
  }
}

function onPointerMove(e) {
  if (state.blockHold && !state.blockHold.dragging) {
    updateBlockHoldMove(e.clientX, e.clientY);
  }
  handleMoveClient(e.clientX, e.clientY);
}

function onPointerUp() {
  if (state.blockHold) releaseBlockHold(true);
  const hadInteraction = state.pan || state.drag || state.resize || state.rotate;
  const drag = state.drag;
  const resize = state.resize;
  const rotate = state.rotate;
  state.pan = null;
  state.drag = null;
  state.resize = null;
  state.rotate = null;
  dom.app.classList.remove("is-panning");
  dom.app.classList.remove("is-block-dragging");
  if (drag) {
    const t = getById(drag.type, drag.id);
    if (t) t.updatedAt = Date.now();
  }
  if (resize) {
    const t = getById(resize.type, resize.id);
    if (t) t.updatedAt = Date.now();
  }
  if (rotate) {
    const p = getById("photo", rotate.id);
    if (p) p.updatedAt = Date.now();
  }
  if (hadInteraction && drag) flushPendingSave();
  else if (hadInteraction) queueSave();
}

function onWheel(e) {
  const onUI = e.target.closest("#toolbar") || e.target.closest("#effects-panel");
  if (onUI) return;
  e.preventDefault();

  if (e.ctrlKey) {
    const before = screenToWorld(e.clientX, e.clientY);
    const factor = e.deltaY < 0 ? 1.08 : 0.92;
    state.camera.zoom = clamp(state.camera.zoom * factor, 0.2, 3);
    const after = worldToScreen(before.x, before.y);
    state.camera.x += e.clientX - after.x;
    state.camera.y += e.clientY - after.y;
    updateZoomLabel();
    updateWorldTransform();
      return;
    }

  state.camera.x -= e.deltaX;
  state.camera.y -= e.deltaY;
  updateWorldTransform();
}

function createBlock(x, y) {
  const w0 = state.uiMode === "mobile" ? Math.max(280, 320) : 320;
  const now = Date.now();
  const block = { id: uid("b"), x, y, w: w0, text: "", o: 1, createdAt: now, updatedAt: now };
  state.blocks.push(block);
  state.lastCreatedBlockId = block.id;
  renderBlock(block, true);
  rebuildWordEffects();
  queueSave();
  return block;
}

function getLastCreatedBlock() {
  if (state.lastCreatedBlockId) {
    const byId = getById("block", state.lastCreatedBlockId);
    if (byId) return byId;
  }
  if (state.blocks.length === 0) return null;
  return state.blocks.reduce((latest, b) => ((b.createdAt || 0) > (latest.createdAt || 0) ? b : latest), state.blocks[0]);
}

function collidesWithBlock(x, y, w, ignoreId = null) {
  const h = 140;
  return state.blocks.some((b) => {
    if (ignoreId && b.id === ignoreId) return false;
    const bw = Math.max(getMinBlockWidth(), b.w || 320);
    const bh = 140;
    return !(
      x + w + BLOCK_COLLIDE_PADDING < b.x ||
      x > b.x + bw + BLOCK_COLLIDE_PADDING ||
      y + h + BLOCK_COLLIDE_PADDING < b.y ||
      y > b.y + bh + BLOCK_COLLIDE_PADDING
    );
  });
}

function animateCameraToBlock(block, durationMs = 400) {
  const startX = state.camera.x;
  const startY = state.camera.y;
  const targetX = window.innerWidth / 2 - (block.x + block.w / 2) * state.camera.zoom;
  const targetY = window.innerHeight / 2 - (block.y + 80) * state.camera.zoom;
  const startedAt = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - startedAt) / durationMs);
    const eased = 1 - Math.pow(1 - t, 3);
    state.camera.x = startX + (targetX - startX) * eased;
    state.camera.y = startY + (targetY - startY) * eased;
    updateWorldTransform();
    if (t < 1) {
      requestAnimationFrame(step);
    } else {
      state.camera.updatedAt = Date.now();
      queueSave();
    }
  };
  requestAnimationFrame(step);
}

function createRandomBlockNearLast() {
  const minW = Math.max(getMinBlockWidth(), 320);
  const last = getLastCreatedBlock();
  let x;
  let y;
  if (!last) {
    const c = screenToWorld(window.innerWidth / 2, window.innerHeight / 2);
    x = c.x - minW / 2;
    y = c.y - 80;
  } else {
    x = last.x + (Math.random() * 600 - 300);
    y = last.y + (Math.random() * 400 - 200);
  }
  for (let i = 0; i < 20 && collidesWithBlock(x, y, minW); i += 1) {
    x += 28 + i * 8;
    y += 20 + i * 6;
  }
  const block = createBlock(x, y);
  animateCameraToBlock(block, 400);
}

function deleteBlock(blockId) {
  if (window.JournalSync && JournalSync.isEnabled()) {
    JournalSync.removeBlock(blockId);
    JournalSync.clearEditingBlock(blockId);
  }
  state.blocks = state.blocks.filter((b) => b.id !== blockId);
  const el = dom.world.querySelector(`.node[data-id="${blockId}"]`);
  if (el) el.remove();
  if (state.selected && state.selected.type === "block" && state.selected.id === blockId) {
    state.selected = null;
  }
  rebuildWordEffects();
  queueSave();
}

function deletePhoto(photoId) {
  if (window.JournalSync && JournalSync.isEnabled()) JournalSync.removePhoto(photoId);
  state.photos = state.photos.filter((p) => p.id !== photoId);
  const el = dom.world.querySelector(`.photo[data-id="${photoId}"]`);
  if (el) el.remove();
  if (state.selected && state.selected.type === "photo" && state.selected.id === photoId) {
    state.selected = null;
  }
  queueSave();
}

function renderAll() {
  dom.world.innerHTML = "";
  for (const block of state.blocks) renderBlock(block, false);
  for (const photo of state.photos) renderPhoto(photo, false);
  rebuildWordEffects();
  updateWorldTransform();
}

function renderBlock(block, focusEditor) {
  let el = dom.world.querySelector(`.node[data-id="${block.id}"]`);
  if (!el) {
    el = document.createElement("article");
    el.className = "node";
    el.dataset.id = block.id;
    el.innerHTML = `
      <div class="node-meta">
        <div class="node-date"></div>
        <span class="node-remote-badge" hidden>En cours d’édition</span>
        <button type="button" class="node-delete" aria-label="Supprimer ce bloc" title="Supprimer">
          <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
      <div class="node-divider"></div>
      <div class="node-body">
        <div class="node-editor" contenteditable="true" spellcheck="false"></div>
      </div>
      <div class="node-resize"></div>
    `;
    dom.world.appendChild(el);

    const btnDelete = el.querySelector(".node-delete");
    const editor = el.querySelector(".node-editor");
    const resize = el.querySelector(".node-resize");
    const dateLabel = el.querySelector(".node-date");
    if (dateLabel) {
      dateLabel.setAttribute("contenteditable", "false");
      dateLabel.setAttribute("spellcheck", "false");
      dateLabel.addEventListener("mousedown", (e) => {
        e.stopPropagation();
      });
      dateLabel.addEventListener("dblclick", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const b = getById("block", el.dataset.id);
        if (!b) return;
        const currentIso = new Date(Number(b.createdAt) || Date.now()).toISOString().slice(0, 16);
        const entered = window.prompt(
          "Modifier la date du bloc (ex: 2026-04-21 18:30)",
          currentIso.replace("T", " "),
        );
        if (!entered) return;
        const next = new Date(entered.trim().replace(" ", "T"));
        if (Number.isNaN(next.getTime())) {
          window.alert("Date invalide.");
          return;
        }
        b.createdAt = next.getTime();
        b.updatedAt = Date.now();
        renderBlock(b, false);
        queueSave();
      });
    }
    const engageHold = (clientX, clientY) => startBlockHold(block.id, clientX, clientY, el);
    const engageInstantDrag = (clientX, clientY, ev) => {
      setSelection("block", block.id);
      startDragAt(clientX, clientY, "block", block.id, ev);
      dom.app.classList.add("is-block-dragging");
    };
    el.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      if (e.target.closest(".node-delete") || e.target.closest(".node-resize")) return;
      if (e.target.closest(".node-editor")) return;
      if (e.target.closest(".node-date")) return;
      e.preventDefault();
      if (e.target.closest(".node-meta")) {
        engageInstantDrag(e.clientX, e.clientY, e);
        return;
      }
      engageHold(e.clientX, e.clientY);
    });
    el.addEventListener(
      "touchstart",
      (e) => {
        if (!e.touches || e.touches.length !== 1) return;
        if (e.target.closest(".node-delete") || e.target.closest(".node-resize")) return;
        if (e.target.closest(".node-editor")) return;
        if (e.target.closest(".node-date")) return;
        const t = e.touches[0];
        if (e.target.closest(".node-meta")) {
          e.preventDefault();
          engageInstantDrag(t.clientX, t.clientY, e);
          return;
        }
        engageHold(t.clientX, t.clientY);
      },
      { passive: false },
    );
    btnDelete.addEventListener("mousedown", (e) => e.stopPropagation());
    btnDelete.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      deleteBlock(block.id);
    });
    resize.addEventListener("mousedown", (e) => {
      e.stopPropagation();
      setSelection("block", block.id);
      state.resize = { type: "block", id: block.id };
    });

    editor.addEventListener("focus", () => {
      setSelection("block", block.id);
      if (window.JournalSync && JournalSync.isEnabled()) JournalSync.setEditingBlock(block.id);
    });
    editor.addEventListener("blur", () => {
      if (window.JournalSync && JournalSync.isEnabled()) JournalSync.clearEditingBlock(block.id);
    });
    editor.addEventListener("mousedown", (e) => e.stopPropagation());
    editor.addEventListener("input", () => {
      const b = getById("block", el.dataset.id);
      if (!b) return;
      b.text = editableToText(editor);
      b.updatedAt = Date.now();
      autoSizeEditor(editor);
      rebuildWordEffects();
      queueSave();
    });
  }

  el.style.left = `${block.x}px`;
  el.style.top = `${block.y}px`;
  el.style.width = `${block.w}px`;
  el.style.opacity = String(clamp(Number(block.o ?? 1), 0.05, 1));
  const dateLabel = el.querySelector(".node-date");
  if (dateLabel) dateLabel.textContent = formatDateHeader(block.createdAt);
  applyStyledTextToEditor(el.querySelector(".node-editor"), block.text);
  autoSizeEditor(el.querySelector(".node-editor"));
  if (focusEditor) el.querySelector(".node-editor").focus();
  refreshEditingBadges();
}

function applyStyledTextToEditor(editor, text) {
  const active = document.activeElement === editor;
  const caret = active ? getCaretOffset(editor) : 0;
  editor.innerHTML = styledTextHtml(text);
  if (active) setCaretOffset(editor, Math.min(caret, plainTextLength(editor)));
  bindAnimatedSpansForEditor(editor);
}

function renderPhoto(photo, isNew) {
  let el = dom.world.querySelector(`.photo[data-id="${photo.id}"]`);
  if (!el) {
    el = document.createElement("figure");
    el.className = "photo";
    el.dataset.id = photo.id;
    el.innerHTML = `
      <div class="photo-tape"></div>
      <button type="button" class="photo-delete" aria-label="Supprimer cette photo" title="Supprimer">
        <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
      <div class="photo-rotate"></div>
      <div class="photo-handle tl"></div>
      <div class="photo-handle tr"></div>
      <div class="photo-handle bl"></div>
      <div class="photo-handle br"></div>
      <img alt="photo" />
      <figcaption class="photo-caption" contenteditable="true"></figcaption>
    `;
    dom.world.appendChild(el);

    const btnPhotoDel = el.querySelector(".photo-delete");
    btnPhotoDel.addEventListener("mousedown", (e) => e.stopPropagation());
    btnPhotoDel.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      deletePhoto(photo.id);
    });

    el.addEventListener("mousedown", (e) => {
      if (e.target.closest(".photo-delete")) return;
      if (e.target.classList.contains("photo-caption")) return;
      if (e.target.classList.contains("photo-rotate")) {
        setSelection("photo", photo.id);
        state.rotate = { id: photo.id };
        return;
      }
      if (e.target.classList.contains("photo-handle")) {
        setSelection("photo", photo.id);
        state.resize = { type: "photo", id: photo.id };
        return;
      }
      startDrag(e, "photo", photo.id);
    });

    const caption = el.querySelector(".photo-caption");
    caption.addEventListener("focus", () => setSelection("photo", photo.id));
    caption.addEventListener("input", () => {
      const p = getById("photo", el.dataset.id);
      if (!p) return;
      p.caption = caption.textContent || "";
      p.updatedAt = Date.now();
      queueSave();
    });
  }

  el.style.left = `${photo.x}px`;
  el.style.top = `${photo.y}px`;
  el.style.width = `${photo.w}px`;
  el.style.transform = `rotate(${photo.r || 0}rad)`;
  el.style.opacity = String(clamp(Number(photo.o ?? 1), 0.05, 1));
  el.querySelector("img").src = photo.src;
  const caption = el.querySelector(".photo-caption");
  if (!isNew && caption.textContent !== (photo.caption || "")) caption.textContent = photo.caption || "";
}

function startDragAt(clientX, clientY, type, id, ev) {
  if (ev && ev.stopPropagation) ev.stopPropagation();
  const t = getById(type, id);
  if (!t) return;
  const p = screenToWorld(clientX, clientY);
  setSelection(type, id);
  state.pan = null;
  state.drag = { type, id, dx: p.x - t.x, dy: p.y - t.y };
}

function startDrag(e, type, id) {
  startDragAt(e.clientX, e.clientY, type, id, e);
}

function startBlockHold(blockId, clientX, clientY, blockEl) {
  releaseBlockHold(false);
  const p = screenToWorld(clientX, clientY);
  const block = getById("block", blockId);
  if (!block) return;
  state.blockHold = {
    id: blockId,
    blockEl,
    startClientX: clientX,
    startClientY: clientY,
    currentClientX: clientX,
    currentClientY: clientY,
    downAt: Date.now(),
    moved: false,
    dragging: false,
    dx: p.x - block.x,
    dy: p.y - block.y,
    timer: setTimeout(() => {
      if (!state.blockHold || state.blockHold.id !== blockId || state.blockHold.moved) return;
      setSelection("block", blockId);
      state.drag = { type: "block", id: blockId, dx: state.blockHold.dx, dy: state.blockHold.dy };
      state.pan = null;
      state.blockHold.dragging = true;
      dom.app.classList.add("is-block-dragging");
      handleMoveClient(state.blockHold.currentClientX, state.blockHold.currentClientY);
    }, BLOCK_LONG_PRESS_MS),
  };
}

function updateBlockHoldMove(clientX, clientY) {
  if (!state.blockHold) return;
  state.blockHold.currentClientX = clientX;
  state.blockHold.currentClientY = clientY;
  const movedPx = Math.hypot(clientX - state.blockHold.startClientX, clientY - state.blockHold.startClientY);
  if (movedPx > 8) state.blockHold.moved = true;
}

function releaseBlockHold(shouldFocusEditor) {
  if (!state.blockHold) return;
  const hold = state.blockHold;
  if (hold.timer) clearTimeout(hold.timer);
  if (hold.dragging) {
    dom.app.classList.remove("is-block-dragging");
    state.blockHold = null;
    return;
  }
  const elapsed = Date.now() - hold.downAt;
  const shortClick = elapsed < BLOCK_LONG_PRESS_MS && !hold.moved;
  const blockId = hold.id;
  state.blockHold = null;
  if (!shouldFocusEditor || !shortClick) return;
  setSelection("block", blockId);
  const editor = dom.world.querySelector(`.node[data-id="${blockId}"] .node-editor`);
  if (editor) editor.focus();
}

function renderItem(item, type, isNew) {
  if (type === "block") renderBlock(item, false);
  else renderPhoto(item, isNew);
}

function setSelection(type, id) {
  state.selected = { type, id };
  dom.world.querySelectorAll(".node").forEach((el) => {
    el.classList.toggle("selected", type === "block" && el.dataset.id === id);
  });
  dom.world.querySelectorAll(".photo").forEach((el) => {
    el.classList.toggle("selected", type === "photo" && el.dataset.id === id);
  });
  syncEffectsUiFromSelection();
}

function clearSelection() {
  state.selected = null;
  dom.world.querySelectorAll(".node.selected").forEach((el) => el.classList.remove("selected"));
  dom.world.querySelectorAll(".photo.selected").forEach((el) => el.classList.remove("selected"));
  const ae = document.activeElement;
  if (ae && ae.classList.contains("node-editor")) ae.blur();
  if (ae && ae.classList.contains("photo-caption")) ae.blur();
  syncEffectsUiFromSelection();
}

function syncEffectsUiFromSelection() {
  if (!dom.fxOpacity) return;
  const sel = state.selected;
  if (!sel) {
    dom.fxOpacity.value = "100";
    if (dom.fxOpacityVal) dom.fxOpacityVal.textContent = "100%";
    state.effectsUi.selectionOpacity = 1;
    return;
  }
  const t = getById(sel.type, sel.id);
  const o = clamp(Number(t?.o ?? 1), 0.1, 1);
  state.effectsUi.selectionOpacity = o;
  const pct = Math.round(o * 100);
  dom.fxOpacity.value = String(pct);
  if (dom.fxOpacityVal) dom.fxOpacityVal.textContent = `${pct}%`;
}

function applySelectionOpacity() {
  const sel = state.selected;
  if (!sel) return;
  const t = getById(sel.type, sel.id);
  if (!t) return;
  const next = clamp(Number(state.effectsUi.selectionOpacity) || 1, 0.1, 1);
  t.o = next;
  t.updatedAt = Date.now();
  const cls = sel.type === "block" ? "node" : "photo";
  const el = dom.world.querySelector(`.${cls}[data-id="${sel.id}"]`);
  if (el) el.style.opacity = String(next);
  queueSave();
}

function getById(type, id) {
  const arr = type === "block" ? state.blocks : state.photos;
  return arr.find((x) => x.id === id);
}

function rebuildWordEffects() {
  const counts = {};
  for (const block of state.blocks) {
    const words = splitWords(block.text);
    for (const w of words) counts[w] = (counts[w] || 0) + 1;
  }
  state.wordCounts = counts;

  for (const [word, count] of Object.entries(counts)) {
    if (count >= 2 && !state.wordEffects[word]) {
      state.wordEffects[word] = {
        fx: EFFECT_CHOICES[Math.floor(Math.random() * EFFECT_CHOICES.length)],
        seed: Math.random() * 1000,
      };
    }

    if (!Array.isArray(state.wordProgress[word])) state.wordProgress[word] = [];
    const progress = state.wordProgress[word];
    if (progress.length === 0 && count >= 2) {
      // 1ere occurrence neutre, 2eme occurrence = premier niveau d'effet.
      progress.push(0, 1);
    }
    while (progress.length < count) {
      const previous = progress.length > 0 ? progress[progress.length - 1] : 0;
      progress.push(previous + 1);
    }
  }

  const occurrenceCursor = {};
  for (const block of state.blocks) {
    const editor = dom.world.querySelector(`.node[data-id="${block.id}"] .node-editor`);
    if (editor) {
      const active = document.activeElement === editor;
      const caret = active ? getCaretOffset(editor) : 0;
      editor.innerHTML = styledTextHtml(block.text, occurrenceCursor);
      if (active) setCaretOffset(editor, Math.min(caret, plainTextLength(editor)));
      bindAnimatedSpansForEditor(editor);
    }
  }
}

function styledTextHtml(text, occurrenceCursor = {}) {
  const tokens = text.split(/(\s+)/);
  return tokens
    .map((token) => {
      if (!token.trim()) return escapeHtml(token).replace(/\n/g, "<br>");
      const w = normalize(token);
      const fx = state.wordEffects[w];
      const occIndex = occurrenceCursor[w] || 0;
      occurrenceCursor[w] = occIndex + 1;
      const progress = state.wordProgress[w] || [];
      const intensity = progress[occIndex] || 0;
      if (!fx || intensity <= 0) return escapeHtml(token);
      const style = effectInlineStyle(fx.fx, intensity);
      return `<span class="fx-word fx-${fx.fx}" data-seed="${fx.seed}" data-intensity="${intensity}" style="${style}">${escapeHtml(token)}</span>`;
    })
    .join("");
}

function terracottaColor(level) {
  const L = Math.min(5, Math.max(0, level));
  const r = Math.round(118 + L * 11);
  const g = Math.round(78 + L * 7);
  const b = Math.round(64 + L * 6);
  return `rgb(${r}, ${g}, ${b})`;
}

function effectInlineStyle(fx, intensity) {
  const level = Math.min(5, intensity);
  if (fx === "red" || fx === "chaos") {
    return `color: ${terracottaColor(level)};`;
  }
  if (fx === "grow") {
    const extra = Math.min(0.2, level * 0.034);
    const s = 1 + extra;
    return `display:inline-block;transform:scale(${s});transform-origin:left center;`;
  }
  if (fx === "fade") {
    const op = Math.max(0.42, 1 - level * 0.085);
    return `opacity:${op};`;
  }
  return "display:inline-block;";
}

function bindAnimatedSpansForEditor(editor) {
  state.animatedSpans = state.animatedSpans.filter((entry) => entry.el.isConnected);
  const spans = editor.querySelectorAll(".fx-shake, .fx-tilt, .fx-chaos");
  spans.forEach((el) => {
    if (!state.animatedSpans.some((entry) => entry.el === el)) {
      state.animatedSpans.push({ el });
    }
  });
}

function startAnimationLoop() {
  const tick = () => {
    animateEffects(performance.now());
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

function animateEffects(time) {
  for (const entry of state.animatedSpans) {
    const el = entry.el;
    if (!el.isConnected) continue;
    const seed = Number(el.dataset.seed || 0);
    const intensity = Number(el.dataset.intensity || 1);
    const t = time * 0.0038 + seed;
    const shakeCap = Math.min(3, 0.35 + intensity * 0.38);
    const tiltMax = Math.min(8, 1.2 + intensity * 1.05);
    if (el.classList.contains("fx-shake")) {
      const dx = Math.sin(t * 2.2) * shakeCap;
      const dy = Math.cos(t * 2.05) * shakeCap * 0.65;
      el.style.transform = `translate(${dx}px, ${dy}px)`;
    } else if (el.classList.contains("fx-tilt")) {
      const a = Math.sin(t * 1.35) * tiltMax;
      el.style.transform = `rotate(${a}deg)`;
    } else if (el.classList.contains("fx-chaos")) {
      const dx = Math.sin(t * 2.6) * shakeCap;
      const dy = Math.cos(t * 2.0) * shakeCap * 0.7;
      const a = Math.sin(t * 1.55) * tiltMax;
      const op = Math.max(0.45, 0.94 - intensity * 0.065 + Math.sin(t * 0.9) * 0.04);
      el.style.transform = `translate(${dx}px, ${dy}px) rotate(${a}deg)`;
      el.style.opacity = String(op);
    }
  }
}

function editableToText(editor) {
  return editor.innerText.replace(/\r/g, "");
}

function plainTextLength(root) {
  return root.innerText.replace(/\r/g, "").length;
}

function getCaretOffset(element) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return 0;
  const range = sel.getRangeAt(0);
  const pre = range.cloneRange();
  pre.selectNodeContents(element);
  pre.setEnd(range.endContainer, range.endOffset);
  return pre.toString().length;
}

function setCaretOffset(element, offset) {
  const selection = window.getSelection();
  if (!selection) return;
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let currentOffset = 0;
  let node = walker.nextNode();
  while (node) {
    const nextOffset = currentOffset + node.nodeValue.length;
    if (offset <= nextOffset) {
      const range = document.createRange();
      range.setStart(node, Math.max(0, offset - currentOffset));
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
    return;
  }
    currentOffset = nextOffset;
    node = walker.nextNode();
  }
}

function autoSizeEditor(editor) {
  editor.style.height = "auto";
  editor.style.height = `${Math.max(74, editor.scrollHeight)}px`;
}

function splitWords(text) {
  return (text.toLowerCase().match(/[a-zà-ÿ0-9']+/gi) || []).map(normalize).filter(Boolean);
}

function normalize(word) {
  return word
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9']/g, "");
}

function formatDateHeader(ts) {
  const d = new Date(ts);
  const days = ["Dimanche", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi"];
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${days[d.getDay()]} ${dd}.${mm}.${yy} — ${hh}h${mi}`;
}

function updateWorldTransform() {
  dom.world.style.transform = `translate(${state.camera.x}px, ${state.camera.y}px) scale(${state.camera.zoom})`;
  queueSave();
}

function worldToScreen(x, y) {
  return { x: x * state.camera.zoom + state.camera.x, y: y * state.camera.zoom + state.camera.y };
}

function screenToWorld(x, y) {
  return { x: (x - state.camera.x) / state.camera.zoom, y: (y - state.camera.y) / state.camera.zoom };
}

function updateZoomLabel() {
  dom.zoom.textContent = `${Math.round(state.camera.zoom * 100)}%`;
}

function updateMinimapVisibility() {
  dom.minimapWrap.style.display = state.minimap ? "block" : "none";
}

function drawMinimap() {
  if (!state.minimap) return;
  const ctx = dom.minimap.getContext("2d");
  const w = dom.minimap.width;
  const h = dom.minimap.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#faf7f2";
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "#d8cfbb";
  ctx.strokeRect(0.5, 0.5, w - 1, h - 1);

  const items = [...state.blocks.map((b) => ({ x: b.x, y: b.y, w: b.w, h: 140 })), ...state.photos];
  if (!items.length) return;
  const v1 = screenToWorld(0, 0);
  const v2 = screenToWorld(window.innerWidth, window.innerHeight);
  const minX = Math.min(...items.map((i) => i.x), v1.x);
  const minY = Math.min(...items.map((i) => i.y), v1.y);
  const maxX = Math.max(...items.map((i) => i.x + i.w), v2.x);
  const maxY = Math.max(...items.map((i) => i.y + (i.h || 180)), v2.y);
  const sx = w / Math.max(1, maxX - minX);
  const sy = h / Math.max(1, maxY - minY);

  ctx.fillStyle = "#c8bfaa";
  state.blocks.forEach((b) => ctx.fillRect((b.x - minX) * sx, (b.y - minY) * sy, Math.max(2, b.w * sx), 3));
  ctx.fillStyle = "#b8ae99";
  state.photos.forEach((p) => ctx.fillRect((p.x - minX) * sx, (p.y - minY) * sy, Math.max(2, p.w * sx), 3));
  ctx.strokeStyle = "#776c56";
  ctx.strokeRect((v1.x - minX) * sx, (v1.y - minY) * sy, (v2.x - v1.x) * sx, (v2.y - v1.y) * sy);
}

function queueSave() {
  if (syncingFromRemote) return;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  saveState();
}

function saveState() {
  const saved = persistLocalSnapshot();
  dom.save.classList.add("visible");
  const saveText = dom.save?.querySelector(".save-text");
  if (saveText) saveText.textContent = saved ? "Sauvegarde effectuée" : "Sauvegarde impossible (stockage plein)";
  clearTimeout(saveFlashTimer);
  saveFlashTimer = setTimeout(() => dom.save.classList.remove("visible"), 1100);
  if (!syncingFromRemote) syncToFirebase();
}

function flushPendingSave() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  saveState();
}

function loadLocalBackup() {
  try {
    let raw = localStorage.getItem(backupKey());
    if (!raw) raw = localStorage.getItem(`${backupKey()}-lite`);
    if (!raw) raw = localStorage.getItem("infinite-journal-last-snapshot");
    if (!raw) raw = localStorage.getItem("infinite-journal-last-snapshot-lite");
    if (!raw) raw = localStorage.getItem("infinite-journal-core");
    if (!raw && window.JournalSync && !JournalSync.journalWasInUrl) {
      raw = localStorage.getItem(STORAGE_LEGACY_V4) || localStorage.getItem("infinite-journal-v3");
    }
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed.camera) state.camera = { ...state.camera, ...parsed.camera };
    if (!Number.isFinite(Number(state.camera.updatedAt))) state.camera.updatedAt = 0;
    if (Array.isArray(parsed.blocks)) state.blocks = parsed.blocks;
    if (Array.isArray(parsed.photos)) {
      const hasTruncatedPhotos = parsed.photos.some((p) => p && p._srcOmitted && !p.src);
      if (!hasTruncatedPhotos) {
        state.photos = parsed.photos;
      } else {
        const fullRaw = localStorage.getItem(backupKey()) || localStorage.getItem("infinite-journal-last-snapshot");
        if (fullRaw) {
          try {
            const fullParsed = JSON.parse(fullRaw);
            if (Array.isArray(fullParsed.photos)) state.photos = fullParsed.photos;
          } catch (_e2) {
            // ignore
          }
        }
      }
    }
    if (parsed.wordEffects && typeof parsed.wordEffects === "object") state.wordEffects = parsed.wordEffects;
    if (parsed.wordProgress && typeof parsed.wordProgress === "object") state.wordProgress = parsed.wordProgress;
    if (parsed.wordCounts && typeof parsed.wordCounts === "object") state.wordCounts = parsed.wordCounts;
    if (typeof parsed.minimap === "boolean") state.minimap = parsed.minimap;
    if (parsed.uiMode === "mobile" || parsed.uiMode === "desktop") state.uiMode = parsed.uiMode;
    if (typeof parsed._localWordsAt === "number") state._localWordsAt = parsed._localWordsAt;
    if (typeof parsed._localMinimapAt === "number") state._localMinimapAt = parsed._localMinimapAt;
    if (dom.chkMinimap) dom.chkMinimap.checked = state.minimap;
  } catch (_e) {
    // ignore
  }
}

function importPhoto(file) {
  const reader = new FileReader();
  reader.onload = () => {
    const p = screenToWorld(window.innerWidth / 2, window.innerHeight / 2);
    const now = Date.now();
    state.photos.push({
      id: uid("p"),
      x: p.x - 120,
      y: p.y - 90,
      w: 240,
      h: 180,
      r: 0,
      o: 1,
      src: reader.result,
      caption: "",
      createdAt: now,
      updatedAt: now,
    });
    renderAll();
    queueSave();
  };
  reader.readAsDataURL(file);
}

function exportJournalJson() {
  const payload = {
    version: 1,
    exportedAt: Date.now(),
    journalId: window.JournalSync && JournalSync.journalId ? JournalSync.journalId : null,
    camera: state.camera,
    blocks: state.blocks,
    photos: state.photos,
    wordEffects: state.wordEffects,
    wordProgress: state.wordProgress,
    minimap: state.minimap,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const d = new Date();
  const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const a = document.createElement("a");
  a.href = url;
  a.download = `journal-${ds}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

function importJournalJson(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result || "{}"));
      if (!Array.isArray(parsed.blocks) || !Array.isArray(parsed.photos)) {
        window.alert("Fichier JSON invalide.");
        return;
      }
      state.blocks = parsed.blocks.map((b) => ({
        ...b,
        id: b.id || uid("b"),
        x: Number(b.x) || 0,
        y: Number(b.y) || 0,
        w: Math.max(getMinBlockWidth(), Number(b.w) || 320),
        text: typeof b.text === "string" ? b.text : "",
        o: clamp(Number(b.o ?? 1) || 1, 0.1, 1),
        createdAt: Number(b.createdAt) || Date.now(),
        updatedAt: Number(b.updatedAt) || Date.now(),
      }));
      state.photos = parsed.photos.map((p) => ({
        ...p,
        id: p.id || uid("p"),
        x: Number(p.x) || 0,
        y: Number(p.y) || 0,
        w: Math.max(130, Number(p.w) || 240),
        h: Math.max(100, Number(p.h) || 180),
        r: Number(p.r) || 0,
        o: clamp(Number(p.o ?? 1) || 1, 0.1, 1),
        src: typeof p.src === "string" ? p.src : "",
        caption: typeof p.caption === "string" ? p.caption : "",
        createdAt: Number(p.createdAt) || Date.now(),
        updatedAt: Number(p.updatedAt) || Date.now(),
      }));
      if (parsed.camera && typeof parsed.camera === "object") {
        state.camera.x = Number(parsed.camera.x) || 0;
        state.camera.y = Number(parsed.camera.y) || 0;
        state.camera.zoom = clamp(Number(parsed.camera.zoom) || 1, 0.2, 3);
      }
      if (parsed.wordEffects && typeof parsed.wordEffects === "object") state.wordEffects = parsed.wordEffects;
      if (parsed.wordProgress && typeof parsed.wordProgress === "object") state.wordProgress = parsed.wordProgress;
      if (typeof parsed.minimap === "boolean") {
        state.minimap = parsed.minimap;
        if (dom.chkMinimap) dom.chkMinimap.checked = state.minimap;
      }
      state.lastCreatedBlockId = state.blocks[state.blocks.length - 1]?.id || null;
      renderAll();
      updateZoomLabel();
      updateMinimapVisibility();
      syncEffectsUiFromSelection();
      queueSave();
    } catch (_e) {
      window.alert("Impossible de lire le JSON.");
    }
  };
  reader.readAsText(file);
}

function uid(prefix) {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
}

function clamp(n, minVal, maxVal) {
  return Math.min(maxVal, Math.max(minVal, n));
}

function escapeHtml(str) {
  return String(str).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
