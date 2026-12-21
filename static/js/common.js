/* SignTalk shared helpers: window.ST */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const root = document.documentElement;

  // ---------------------------------------------------------- settings
  const GLOBAL_KEY = "signtalk.global";
  const settings = Object.assign({ scale: 1, caption: 30, voice: "default-female", hc: false },
    JSON.parse(localStorage.getItem(GLOBAL_KEY) || "{}"));

  function applySettings() {
    root.style.setProperty("--text-scale", settings.scale);
    root.style.setProperty("--caption-size", settings.caption + "px");
    document.body.classList.toggle("hc", !!settings.hc);
  }
  function saveSettings() {
    localStorage.setItem(GLOBAL_KEY, JSON.stringify(settings));
    applySettings();
  }

  // ---------------------------------------------------------- helpers
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : "id_" + Date.now() + "_" + Math.random().toString(16).slice(2));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function showError(msg) {
    const box = $("globalError");
    if (!box) return alert(msg);
    box.textContent = msg;
    box.classList.toggle("d-none", !msg);
    if (msg) box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  const clearError = () => showError("");

  /** fetch JSON from our server; throws Error(message) on failure. */
  async function api(url, options = {}) {
    const opts = Object.assign({}, options);
    if (opts.json !== undefined) {
      opts.method = opts.method || "POST";
      opts.headers = Object.assign({ "Content-Type": "application/json" }, opts.headers);
      opts.body = JSON.stringify(opts.json);
      delete opts.json;
    }
    const r = await fetch(url, opts);
    const type = r.headers.get("Content-Type") || "";
    const data = type.includes("application/json") ? await r.json() : null;
    if (!r.ok) throw new Error((data && data.error) || `Request failed (${r.status})`);
    return data;
  }

  /** Poll a background job until it finishes. kind: sign | avatar | speech */
  async function pollJob(kind, id, { onTick, timeoutMs = 300000 } = {}) {
    const started = Date.now();
    let delay = 800;
    while (Date.now() - started < timeoutMs) {
      await sleep(delay);
      delay = Math.min(delay * 1.35, 4000);
      const job = await api(`/api/jobs/${kind}/${encodeURIComponent(id)}`);
      if (onTick) onTick(job, Date.now() - started);
      if (job.status === "completed") return job;
      if (job.status === "failed" || job.status === "canceled") throw new Error(job.error || `The job was ${job.status}.`);
    }
    throw new Error("This is taking too long. Please try again.");
  }

  const playBlob = async (blob) => {
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    await new Promise((resolve) => { audio.onended = audio.onerror = resolve; audio.play().catch(resolve); });
    URL.revokeObjectURL(url);
  };

  // ---------------------------------------------------------- speech (TTS)
  let speakQueue = Promise.resolve();
  const speakListeners = new Set();
  /** Speak English text aloud. Shows visual state through onSpeaking listeners. */
  function speak(text, { voice, before, after } = {}) {
    text = (text || "").trim();
    if (!text) return Promise.resolve();
    speakQueue = speakQueue.then(async () => {
      speakListeners.forEach((fn) => fn(true));
      if (before) before();
      try {
        const r = await fetch("/api/speak", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, voice: voice || settings.voice }),
        });
        if (!r.ok) throw new Error((await r.json()).error || "Speech failed");
        await playBlob(await r.blob());
      } catch (err) {
        // Fall back to the browser's own voice so the hearing person still hears it.
        if ("speechSynthesis" in window) {
          await new Promise((resolve) => {
            const u = new SpeechSynthesisUtterance(text);
            u.onend = u.onerror = resolve;
            speechSynthesis.speak(u);
          });
        } else console.warn("speak", err);
      } finally {
        if (after) after();
        speakListeners.forEach((fn) => fn(false));
      }
    });
    return speakQueue;
  }

  // ---------------------------------------------------------- translation
  const WORLD_LANGS = [
    ["ha", "Hausa"], ["fr", "French"], ["es", "Spanish"], ["pt", "Portuguese"],
    ["ar", "Arabic"], ["sw", "Swahili"],
  ];
  const LANGS = WORLD_LANGS;
  const langName = (code) => (LANGS.find((l) => l[0] === code) || [code, code])[1];
  const translate = (text, target) => api("/api/translate-text", { json: { text, target } }).then((d) => d.text);

  function langMenuHtml() {
    const item = ([c, n]) => `<li><button class="dropdown-item" type="button" data-lang="${c}">${n}</button></li>`;
    return WORLD_LANGS.map(item).join("");
  }

  // ---------------------------------------------------------- history
  const page = document.body.dataset.page;
  const histKey = (p) => `signtalk.history.${p}`;
  const history = {
    list: (p = page) => JSON.parse(localStorage.getItem(histKey(p)) || "[]"),
    add(item, p = page) {
      const list = history.list(p);
      list.unshift(Object.assign({ id: uid(), when: new Date().toISOString() }, item));
      localStorage.setItem(histKey(p), JSON.stringify(list.slice(0, 50)));
      renderHistory();
    },
    clear(p = page) { localStorage.removeItem(histKey(p)); renderHistory(); },
  };
  let historyRenderer = (item) => `<div class="txt">${escapeHtml(item.text || "")}</div>`;
  let historyOnPick = null;

  function renderHistory() {
    const box = $("historyList");
    if (!box) return;
    const list = history.list();
    if (!list.length) { box.innerHTML = '<p class="text-secondary">Nothing here yet.</p>'; return; }
    box.innerHTML = list.map((item) => `
      <div class="history-item" data-id="${item.id}" ${historyOnPick ? 'role="button" tabindex="0"' : ""}>
        <div class="when">${new Date(item.when).toLocaleString()}</div>
        ${historyRenderer(item)}
      </div>`).join("");
    if (historyOnPick) {
      box.querySelectorAll(".history-item").forEach((n) => {
        const pick = () => {
          const item = list.find((i) => i.id === n.dataset.id);
          if (item) historyOnPick(item);
          const oc = bootstrap.Offcanvas.getInstance($("historyPanel"));
          if (oc) oc.hide();
        };
        n.addEventListener("click", pick);
        n.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); });
      });
    }
  }

  // ---------------------------------------------------------- result actions
  async function copy(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
      if (btn) { const old = btn.innerHTML; btn.innerHTML = '<i class="bi bi-check2"></i> Copied'; setTimeout(() => (btn.innerHTML = old), 1500); }
    } catch (_) { showError("Could not copy. Select the text and copy it by hand."); }
  }

  /**
   * Wire the standard result actions inside a container:
   *   [data-act=copy] [data-act=speak] [data-act=sign] [data-act=listen]
   *   .dropdown [data-lang] -> translation shown in [data-role=translated]
   * getText() returns the current result text.
   */
  function wireResultActions(container, getText) {
    container.addEventListener("click", async (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      const text = getText();
      if (!text) return;
      if (btn.dataset.act === "copy") copy(text, btn);
      if (btn.dataset.act === "speak") speak(text);
      if (btn.dataset.act === "sign") location.href = "/text-to-sign?text=" + encodeURIComponent(text);
      if (btn.dataset.act === "listen") location.href = "/text-to-speech?text=" + encodeURIComponent(text);
      if (btn.dataset.lang) {
        const out = container.querySelector("[data-role=translated]");
        out.classList.remove("d-none");
        out.innerHTML = `<div class="lang">${langName(btn.dataset.lang)}</div><div class="progress-line mt-2"><div></div></div>`;
        try {
          const lang = btn.dataset.lang;
          const t = await translate(text, lang);
          out.innerHTML = `<div class="lang">${langName(lang)}</div><div class="result-text"></div>`
            + `<div class="result-actions"><button class="btn btn-outline-secondary btn-sm" type="button" data-act="copy-local"><i class="bi bi-clipboard"></i> Copy</button>`
            + `</div>`;
          out.querySelector(".result-text").textContent = t;
          out.querySelector("[data-act=copy-local]").addEventListener("click", (ev) => { ev.stopPropagation(); copy(t, ev.currentTarget); });
        } catch (err) {
          out.innerHTML = `<div class="text-danger">${escapeHtml(err.message)}</div>`;
        }
      }
    });
    container.querySelectorAll("[data-role=langmenu]").forEach((ul) => (ul.innerHTML = langMenuHtml()));
  }

  /** Character counter for a textarea. */
  function counter(textarea, label, max) {
    const update = () => { label.textContent = `${textarea.value.length.toLocaleString()} / ${max.toLocaleString()}`; };
    textarea.addEventListener("input", update);
    update();
    return update;
  }

  // ---------------------------------------------------------- layout
  function setupLayout() {
    const collapse = $("btnCollapse"), expand = $("btnExpand");
    const syncExpand = () => expand && expand.classList.toggle("d-lg-inline-grid", root.classList.contains("sidebar-collapsed"));
    if (collapse) collapse.addEventListener("click", () => {
      root.classList.add("sidebar-collapsed"); localStorage.setItem("signtalk.sidebar", "collapsed"); syncExpand();
    });
    if (expand) expand.addEventListener("click", () => {
      root.classList.remove("sidebar-collapsed"); localStorage.setItem("signtalk.sidebar", "open"); syncExpand();
    });
    syncExpand();
    const menu = $("btnMenu"), backdrop = $("sidebarBackdrop");
    if (menu) menu.addEventListener("click", () => root.classList.add("sidebar-open"));
    if (backdrop) backdrop.addEventListener("click", () => root.classList.remove("sidebar-open"));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") root.classList.remove("sidebar-open"); });

    // Settings modal
    const scale = $("setScale"), cap = $("setCaption"), voice = $("setVoice"), hc = $("setHc");
    if (scale) {
      scale.value = settings.scale; cap.value = settings.caption; voice.value = settings.voice; hc.checked = !!settings.hc;
      scale.addEventListener("input", () => { settings.scale = +scale.value; saveSettings(); });
      cap.addEventListener("input", () => { settings.caption = +cap.value; saveSettings(); });
      voice.addEventListener("change", () => { settings.voice = voice.value; saveSettings(); });
      hc.addEventListener("change", () => { settings.hc = hc.checked; saveSettings(); });
    }

    const clearBtn = $("historyClear");
    if (clearBtn) clearBtn.addEventListener("click", () => { if (confirm("Clear the history for this page?")) history.clear(); });
    const panel = $("historyPanel");
    if (panel) panel.addEventListener("show.bs.offcanvas", renderHistory);

    applySettings();
    api("/api/health").then((h) => {
      if (!h.has_key) showError("The server has no Sign-Speak API key yet. Add SIGN_SPEAK_API_KEY to the .env file and restart the server.");
    }).catch(() => {});
  }
  document.addEventListener("DOMContentLoaded", setupLayout);

  /* SignGate: stops captions when nobody is signing.
   * The live service sometimes guesses words from a still person or a
   * small movement. We only accept words while hands are signing
   * (hands-free) or while "Start signing" is on (manual), plus a short
   * grace time after, and we drop guesses with low confidence. */
  /* True when the model is stuck repeating itself, e.g.
   * "the one who is the one who is the one who is". Real sentences
   * rarely repeat the same 2-4 word phrase three times in a row. */
  function isLooping(text) {
    const w = (text.toLowerCase().match(/[a-z0-9']+/g) || []);
    if (w.length < 6) return false;
    for (let n = 1; n <= 4; n++) {
      for (let i = 0; i + 3 * n <= w.length; i++) {
        const a = w.slice(i, i + n).join(" ");
        if (a === w.slice(i + n, i + 2 * n).join(" ") && a === w.slice(i + 2 * n, i + 3 * n).join(" ")) return true;
      }
    }
    return new Set(w).size / w.length < 0.4;
  }

  function SignGate({ minConfidence = 0.5, graceMs = 5000 } = {}) {
    let open = false, closedAt = 0;
    const isOpen = () => open || Date.now() - closedAt < graceMs;
    return {
      openGate() { open = true; },
      closeGate() { if (open) closedAt = Date.now(); open = false; },
      accepts(ev) {
        if (!isOpen()) return false;
        const text = (ev.text || "").trim();
        if (!/[A-Za-z0-9]/.test(text)) return false;
        if (isLooping(text)) return false;
        if (ev.type === "slr.transcript.done" && typeof ev.confidence === "number" && ev.confidence < minConfidence) return false;
        return true;
      },
      reset() { open = false; closedAt = 0; },
      isOpen,
    };
  }

  window.ST = {
    $, uid, sleep, escapeHtml, api, pollJob, speak, translate, LANGS, langName, history, copy,
    playBlob,
    settings, showError, clearError, wireResultActions, counter, SignGate,
    onSpeaking: (fn) => speakListeners.add(fn),
    setHistoryView(renderer, onPick) { historyRenderer = renderer; historyOnPick = onPick || null; },
    queryText: () => new URLSearchParams(location.search).get("text") || "",
  };
})();
