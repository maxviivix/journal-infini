/**
 * Synchronisation Firebase Realtime Database + URL journal + partage + statut connexion.
 */
(function () {
  const JOURNAL_PARAM = "journal";
  const RT_PATH = "journalData";
  const LAST_JOURNAL_ID_KEY = "infinite-journal-last-id";
  const PUBLIC_SHARE_URL = "https://journal-infini.netlify.app";

  const JournalSync = {
    journalId: null,
    sessionId: null,
    journalWasInUrl: false,
    firebaseReady: false,
    connected: false,
    db: null,
    rootRef: null,
    unsub: null,
    editingUnsub: null,
    status: "disabled",
    onRemoteData: null,
    onEditing: null,
    onStatus: null,
    _connectedRef: null,
  };

  function generateJournalId() {
    const part = () => Math.random().toString(36).slice(2, 8);
    return `j-${Date.now().toString(36)}-${part()}${part()}`;
  }

  function sanitizeJournalId(raw) {
    if (!raw || typeof raw !== "string") return null;
    const s = raw.trim().slice(0, 120).replace(/[^a-zA-Z0-9\-_]/g, "-");
    return s.length >= 2 ? s : null;
  }

  function initUrl() {
    const params = new URLSearchParams(window.location.search);
    let id = sanitizeJournalId(params.get(JOURNAL_PARAM));
    if (!id) {
      try {
        id = sanitizeJournalId(localStorage.getItem(LAST_JOURNAL_ID_KEY));
      } catch (_e) {
        // ignore
      }
    }
    JournalSync.journalWasInUrl = !!id;
    if (!id) {
      id = generateJournalId();
      params.set(JOURNAL_PARAM, id);
      const q = params.toString();
      const newUrl = `${window.location.pathname}${q ? `?${q}` : ""}${window.location.hash || ""}`;
      window.history.replaceState({}, "", newUrl);
    }
    try {
      localStorage.setItem(LAST_JOURNAL_ID_KEY, id);
    } catch (_e) {
      // ignore
    }
    JournalSync.journalId = id;
    return id;
  }

  function getShareUrl() {
    const u = new URL(window.location.href);
    u.searchParams.set(JOURNAL_PARAM, JournalSync.journalId);
    return u.toString();
  }

  function copyShareUrl() {
    const url = getShareUrl();
    return navigator.clipboard?.writeText(url).catch(() => {
      prompt("Copiez cette URL :", url);
    });
  }

  function copyPublicShareUrl() {
    return navigator.clipboard?.writeText(PUBLIC_SHARE_URL).catch(() => {
      prompt("Copiez cette URL :", PUBLIC_SHARE_URL);
    });
  }

  function setStatus(s) {
    if (JournalSync.status === s) return;
    JournalSync.status = s;
    if (typeof JournalSync.onStatus === "function") JournalSync.onStatus(s);
    updateStatusDot();
  }

  function updateStatusDot() {
    const el = document.getElementById("conn-status");
    if (!el) return;
    el.classList.remove("conn-ok", "conn-offline", "conn-bad");
    if (JournalSync.status === "online") el.classList.add("conn-ok");
    else if (JournalSync.status === "offline") el.classList.add("conn-offline");
    else el.classList.add("conn-bad");
    el.title =
      JournalSync.status === "online"
        ? "Synchronisation active"
        : JournalSync.status === "offline"
          ? "Hors ligne — données en attente de sync"
          : "Firebase non configuré — données locales uniquement";
  }

  function initFirebase() {
    const cfg = window.firebaseConfig || {};
    if (!cfg.apiKey || !cfg.databaseURL) {
      JournalSync.firebaseReady = false;
      setStatus("disabled");
      return false;
    }
    try {
      if (!firebase.apps.length) {
        firebase.initializeApp(cfg);
      }
      JournalSync.db = firebase.database();
      JournalSync.db.enablePersistence().catch(() => {});
      JournalSync.firebaseReady = true;
      JournalSync.rootRef = JournalSync.db.ref(`${RT_PATH}/${JournalSync.journalId}`);
      JournalSync._connectedRef = JournalSync.db.ref(".info/connected");
      JournalSync._connectedRef.on("value", (snap) => {
        JournalSync.connected = !!snap.val();
        setStatus(JournalSync.connected ? "online" : "offline");
      });
      return true;
    } catch (e) {
      console.warn("Firebase init:", e);
      JournalSync.firebaseReady = false;
      setStatus("disabled");
      return false;
    }
  }

  function subscribeRemote() {
    if (!JournalSync.firebaseReady || !JournalSync.rootRef) return;
    if (JournalSync.unsub) JournalSync.rootRef.off("value", JournalSync.unsub);
    JournalSync.unsub = (snap) => {
      const v = snap.val();
      if (typeof JournalSync.onRemoteData === "function") JournalSync.onRemoteData(v || null);
    };
    JournalSync.rootRef.on("value", JournalSync.unsub);
  }

  function subscribeEditing() {
    if (!JournalSync.firebaseReady || !JournalSync.rootRef) return;
    const edRef = JournalSync.rootRef.child("editing");
    if (JournalSync.editingUnsub) edRef.off("value", JournalSync.editingUnsub);
    JournalSync.editingUnsub = (snap) => {
      const v = snap.val() || {};
      if (typeof JournalSync.onEditing === "function") JournalSync.onEditing(v);
    };
    edRef.on("value", JournalSync.editingUnsub);
  }

  JournalSync.initUrlEarly = function () {
    if (!JournalSync.journalId) initUrl();
  };

  JournalSync.init = function () {
    if (!JournalSync.journalId) initUrl();
    JournalSync.sessionId =
      (typeof crypto !== "undefined" && crypto.randomUUID && crypto.randomUUID()) ||
      `s-${Date.now()}-${Math.random().toString(36).slice(2)}`;

    const shareHintBtn = document.getElementById("share-hint-btn");
    if (shareHintBtn && !JournalSync.journalWasInUrl) {
      shareHintBtn.hidden = false;
      shareHintBtn.addEventListener("click", () => {
        copyShareUrl();
        shareHintBtn.textContent = "Copié";
        shareHintBtn.classList.add("is-copied");
        window.setTimeout(() => {
          shareHintBtn.hidden = true;
          shareHintBtn.classList.remove("is-copied");
          shareHintBtn.textContent = "⤴";
        }, 1100);
      });
    }

    document.getElementById("btn-share-qr")?.addEventListener("click", () => {
      const modal = document.getElementById("share-modal");
      const host = document.getElementById("qrcode-host");
      if (!modal || !host) return;
      copyPublicShareUrl();
      modal.hidden = false;
      if (shareHintBtn) shareHintBtn.hidden = true;
      host.innerHTML = "";
      const url = PUBLIC_SHARE_URL;
      if (typeof QRCode !== "undefined") {
        new QRCode(host, { text: url, width: 200, height: 200 });
      } else {
        host.textContent = url;
      }
    });

    document.getElementById("share-modal-close")?.addEventListener("click", () => {
      const modal = document.getElementById("share-modal");
      if (modal) modal.hidden = true;
    });

    document.getElementById("share-modal")?.addEventListener("click", (e) => {
      if (e.target === e.currentTarget) e.currentTarget.hidden = true;
    });

    initFirebase();
    subscribeRemote();
    subscribeEditing();
    updateStatusDot();
  };

  JournalSync.getShareUrl = getShareUrl;

  JournalSync.isEnabled = function () {
    return JournalSync.firebaseReady;
  };

  JournalSync.pushBlock = function (block) {
    if (!JournalSync.firebaseReady || !JournalSync.rootRef) return;
    const b = { ...block, updatedAt: Date.now() };
    JournalSync.rootRef.child(`blocks/${block.id}`).set(b);
  };

  JournalSync.removeBlock = function (blockId) {
    if (!JournalSync.firebaseReady || !JournalSync.rootRef) return;
    JournalSync.rootRef.child(`blocks/${blockId}`).remove();
  };

  JournalSync.pushPhoto = function (photo) {
    if (!JournalSync.firebaseReady || !JournalSync.rootRef) return;
    const p = { ...photo, updatedAt: Date.now() };
    JournalSync.rootRef.child(`photos/${photo.id}`).set(p);
  };

  JournalSync.removePhoto = function (photoId) {
    if (!JournalSync.firebaseReady || !JournalSync.rootRef) return;
    JournalSync.rootRef.child(`photos/${photoId}`).remove();
  };

  JournalSync.pushCamera = function (camera) {
    if (!JournalSync.firebaseReady || !JournalSync.rootRef) return;
    const now = typeof camera.updatedAt === "number" ? camera.updatedAt : Date.now();
    JournalSync.rootRef.child("camera").set({
      x: camera.x,
      y: camera.y,
      zoom: camera.zoom,
      updatedAt: now,
    });
  };

  JournalSync.pushWordData = function (wordEffects, wordProgress, ts) {
    if (!JournalSync.firebaseReady || !JournalSync.rootRef) return;
    const t = typeof ts === "number" ? ts : Date.now();
    JournalSync.rootRef.update({
      wordEffects: wordEffects || {},
      wordProgress: wordProgress || {},
      wordsUpdatedAt: t,
    });
  };

  JournalSync.pushMinimap = function (minimap, ts) {
    if (!JournalSync.firebaseReady || !JournalSync.rootRef) return;
    const t = typeof ts === "number" ? ts : Date.now();
    JournalSync.rootRef.update({
      minimap: !!minimap,
      minimapUpdatedAt: t,
    });
  };

  JournalSync.setEditingBlock = function (blockId) {
    if (!JournalSync.firebaseReady || !JournalSync.rootRef || !JournalSync.sessionId) return;
    const ref = JournalSync.rootRef.child(`editing/${blockId}`);
    ref.set({ by: JournalSync.sessionId, at: Date.now() });
    ref.onDisconnect().remove();
  };

  JournalSync.clearEditingBlock = function (blockId) {
    if (!JournalSync.firebaseReady || !JournalSync.rootRef) return;
    JournalSync.rootRef.child(`editing/${blockId}`).remove();
  };

  JournalSync.clearAllMyEditing = function () {
    if (!JournalSync.firebaseReady || !JournalSync.rootRef) return;
    JournalSync.rootRef.child("editing").once("value", (snap) => {
      const v = snap.val() || {};
      Object.keys(v).forEach((k) => {
        if (v[k] && v[k].by === JournalSync.sessionId) {
          JournalSync.rootRef.child(`editing/${k}`).remove();
        }
      });
    });
  };

  window.JournalSync = JournalSync;
})();
