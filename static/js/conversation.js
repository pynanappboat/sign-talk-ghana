/* Conversation: two-way live bridge.
 * Deaf signer -> IRIS 5 captions (+ spoken aloud). Hearing person -> speech captions (+ avatar).
 */
(() => {
  "use strict";
  const { $ } = ST;

  const el = {
    stage: $("stage"), camera: $("camera"), cameraOff: $("cameraOff"), activity: $("activity"), speaking: $("speaking"),
    avatarBox: $("avatarBox"), avatar: $("avatar"), signLive: $("signLive"), hearingLive: $("hearingLive"),
    btnCamera: $("btnCamera"), btnLive: $("btnLive"), btnSign: $("btnSign"), btnClip: $("btnClip"),
    status: $("statusBadge"), hint: $("hint"), conv: $("conversation"), empty: $("emptyState"),
    replyForm: $("replyForm"), replyInput: $("replyInput"), btnDownload: $("btnDownload"), btnClear: $("btnClear"),
    flash: $("flash"), fixForm: $("fixForm"), fixInput: $("fixInput"),
    optSpeak: $("optSpeak"), optModel: $("optModel"), optHint: $("optHint"), optAuto: $("optAuto"),
    optAsr: $("optAsr"), optSlg: $("optSlg"), optFlash: $("optFlash"),
  };

  const state = { stream: null, live: null, signing: false, auto: false, recorder: null, chunks: [], messages: [], fixTarget: null };

  // ---------- settings (saved) ----------
  const OPTS = ["optSpeak", "optModel", "optHint", "optAuto", "optAsr", "optSlg", "optFlash"];
  const saved = JSON.parse(localStorage.getItem("signtalk.conversation") || "{}");
  OPTS.forEach((k) => {
    if (k in saved) { if (el[k].type === "checkbox") el[k].checked = saved[k]; else el[k].value = saved[k]; }
    el[k].addEventListener("change", () => {
      const out = {};
      OPTS.forEach((o) => (out[o] = el[o].type === "checkbox" ? el[o].checked : el[o].value));
      localStorage.setItem("signtalk.conversation", JSON.stringify(out));
    });
  });

  // ---------- small helpers ----------
  const timeNow = () => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  function setStatus(text, kind = "secondary") {
    el.status.textContent = text;
    el.status.className = `badge rounded-pill fs-6 text-bg-${kind}`;
  }
  function setCaption(node, text, interim) {
    node.textContent = text || "";
    node.classList.toggle("d-none", !text);
    node.classList.toggle("interim", !!interim);
  }
  function clearLater(node, text, ms) {
    setTimeout(() => { if (node.textContent === text) setCaption(node, ""); }, ms);
  }
  function flashScreen() {
    if (!el.optFlash.checked) return;
    el.flash.classList.add("on");
    setTimeout(() => el.flash.classList.remove("on"), 450);
    if (navigator.vibrate) navigator.vibrate(120);
  }
  ST.onSpeaking((on) => el.speaking.classList.toggle("d-none", !on));

  /* Noise filter for speech captions. In a noisy room the microphone hears
   * chatter, coughs and "uh"/"hmm" sounds. We drop: anything heard while the
   * Deaf person is signing, sounds that are only filler words, and results
   * the service is not sure about. */
  const FILLERS = new Set(["uh", "um", "umm", "hmm", "hm", "mm", "mhm", "ah", "oh", "eh", "er", "huh", "ha", "the", "a", "and", "i"]);
  function isRealSpeech(ev) {
    if (gate.isOpen()) return false;
    const words = (ev.text || "").toLowerCase().match(/[a-z0-9']+/g) || [];
    if (!words.some((w) => !FILLERS.has(w))) return false;
    if (ev.type === "asr.transcript.done" && typeof ev.confidence === "number" && ev.confidence < 0.6) return false;
    return true;
  }
  let flashedThisTurn = false;
  const gate = ST.SignGate();

  // Speak the signer's words; mute speech captions meanwhile so we don't caption ourselves.
  const speakAloud = (text, node) => ST.speak(text, {
    before: () => state.live && state.live.send("asr.mute"),
    after: () => setTimeout(() => state.live && state.live.send("asr.unmute"), 250),
  });

  // ---------- messages ----------
  ST.setHistoryView((item) => `<div class="txt"><b>${item.who === "sign" ? "Signed" : "Spoken"}:</b> ${ST.escapeHtml(item.text)}</div>`);

  function addMessage(who, text, extra = {}) {
    text = (text || "").trim();
    if (!text) return null;
    el.empty.classList.add("d-none");
    const msg = { who, text, time: timeNow(), ...extra };
    state.messages.push(msg);
    ST.history.add({ who, text });

    const div = document.createElement("div");
    div.className = `msg msg-${who}`;
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.innerHTML = who === "sign" ? '<i class="bi bi-hand-index-thumb"></i> Signed' : '<i class="bi bi-mic"></i> Spoken';
    const t = document.createElement("span");
    t.textContent = "· " + msg.time;
    meta.appendChild(t);
    if (typeof msg.confidence === "number") {
      const c = document.createElement("span");
      c.textContent = "· " + Math.round(msg.confidence * 100) + "% sure";
      meta.appendChild(c);
    }
    const body = document.createElement("div");
    body.className = "text";
    body.textContent = msg.text;
    div.append(meta, body);

    if (who === "sign") {
      const actions = document.createElement("div");
      actions.className = "actions";
      actions.innerHTML = `
        <button class="btn btn-outline-secondary" data-act="speak" aria-label="Speak this out loud"><i class="bi bi-volume-up-fill"></i> Speak</button>
        <button class="btn btn-outline-success" data-act="good" aria-label="Translation was correct"><i class="bi bi-hand-thumbs-up"></i></button>
        <button class="btn btn-outline-danger" data-act="fix" aria-label="Fix this translation"><i class="bi bi-pencil"></i> Fix</button>`;
      actions.addEventListener("click", (e) => {
        const b = e.target.closest("button");
        if (!b) return;
        if (b.dataset.act === "speak") speakAloud(msg.text, div);
        if (b.dataset.act === "good") sendFeedback(msg, "good").then((ok) => { if (ok) b.disabled = true; });
        if (b.dataset.act === "fix") openFix(msg, body, div);
      });
      div.appendChild(actions);
    }
    el.conv.appendChild(div);
    el.conv.scrollTop = el.conv.scrollHeight;
    msg.node = div;
    return msg;
  }

  // ---------- feedback / corrections ----------
  const fixModal = new bootstrap.Modal($("fixModal"));
  function openFix(msg, bodyNode, wrapper) {
    state.fixTarget = { msg, bodyNode, wrapper };
    el.fixInput.value = msg.text;
    fixModal.show();
    setTimeout(() => el.fixInput.focus(), 300);
  }
  el.fixForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const t = state.fixTarget;
    const fixed = el.fixInput.value.trim();
    fixModal.hide();
    if (!t || !fixed || fixed === t.msg.text) return;
    t.msg.original = t.msg.text;
    t.msg.text = fixed;
    t.bodyNode.textContent = fixed;
    if (!t.wrapper.querySelector(".fixed")) {
      const note = document.createElement("div");
      note.className = "fixed";
      note.innerHTML = '<i class="bi bi-check2"></i> corrected';
      t.wrapper.appendChild(note);
    }
    await sendFeedback(t.msg, "bad", fixed);
  });
  async function sendFeedback(msg, rating, correction) {
    const segs = msg.segments || [];
    if (!segs.length) return false;
    // A correction for the whole utterance goes on the first segment.
    const targets = rating === "good" ? segs : [segs[0]];
    try {
      for (const s of targets) {
        const payload = { segment_id: s.id, rating };
        if (correction) payload.correction = correction;
        await ST.api("/api/feedback", { json: payload });
      }
      return true;
    } catch (err) {
      console.warn("feedback", err);
      return false;
    }
  }

  // ---------- camera ----------
  async function startCamera() {
    ST.clearError();
    try {
      state.stream = await LiveSession.getCamera({ audio: true });
      el.camera.srcObject = state.stream;
      el.cameraOff.classList.add("d-none");
      el.btnLive.disabled = false;
      el.btnClip.disabled = false;
      setStatus("Camera on", "info");
    } catch (err) {
      ST.showError("Could not open the camera. Please allow camera access in your browser and try again. (" + err.message + ")");
    }
  }

  // ---------- live ----------
  async function startLive() {
    ST.clearError();
    if (!state.stream) await startCamera();
    if (!state.stream) return;
    el.btnLive.disabled = true;
    state.auto = el.optAuto.checked;
    const live = new LiveSession({
      stream: state.stream,
      options: {
        asr: el.optAsr.checked, slg: el.optSlg.checked, auto: state.auto, interim: true,
        model: el.optModel.value, hint: el.optHint.value,
      },
      onState, onEvent,
      onAvatarTrack: (s) => (el.avatar.srcObject = s),
    });
    state.live = live;
    try {
      await live.start();
      if (live.downgraded.includes("auto")) state.auto = false;
      el.hint.textContent = state.auto
        ? "Hands-free: just start signing. SignTalk sees when you start and stop."
        : "Press Space (or the gold button) before you sign, and again when you finish.";
      el.btnLive.disabled = false;
      el.btnLive.innerHTML = '<i class="bi bi-stop-circle"></i> Stop live';
      el.btnLive.classList.add("btn-rec");
      if (el.optSlg.checked) el.avatarBox.classList.remove("d-none");
    } catch (err) {
      ST.showError(err.message + " You can still use “Record clip”.");
      stopLive("Offline");
    }
  }

  function stopLive(label) {
    if (state.live) { state.live.stop(); state.live = null; }
    state.signing = false;
    gate.reset();
    renderSignButton();
    el.btnLive.innerHTML = '<i class="bi bi-broadcast"></i> Start live';
    el.btnLive.classList.remove("btn-rec");
    el.btnLive.disabled = !state.stream;
    el.btnSign.disabled = true;
    el.avatarBox.classList.add("d-none");
    el.activity.classList.add("d-none");
    setCaption(el.signLive, "");
    setCaption(el.hearingLive, "");
    setStatus(label || "Offline", "secondary");
  }

  function onState(s, detail) {
    if (s === "connecting") setStatus("Connecting…", "warning");
    if (s === "waiting") setStatus(detail ? `In queue (#${detail})` : "In queue…", "warning");
    if (s === "active") {
      setStatus("LIVE", "success");
      // slr.start is accepted only once the session is active; hands-free needs no button.
      el.btnSign.disabled = state.auto;
    }
    if (s === "error") {
      ST.showError(LiveSession.friendlyError(detail.error));
      if (detail.fatal) stopLive("Error");
    }
    if (s === "ended") stopLive(LiveSession.endedText(detail));
  }

  function renderSignButton() {
    el.btnSign.classList.toggle("active", state.signing);
    el.btnSign.setAttribute("aria-pressed", String(state.signing));
    el.btnSign.querySelector("span").textContent = state.signing ? "Done signing" : "Start signing";
    el.stage.classList.toggle("signing", state.signing);
  }

  function toggleSigning() {
    const live = state.live;
    if (!live || !live.active || state.auto) return;
    state.signing = !state.signing;
    // preroll_frames: include ~0.5 s from before the key press, so the first sign isn't cut off.
    if (state.signing) { gate.openGate(); live.send("slr.start", { preroll_frames: 8 }); setCaption(el.signLive, "…", true); }
    else { gate.closeGate(); live.send("slr.stop"); }
    renderSignButton();
  }

  function segmentsText(ev) {
    if (Array.isArray(ev.segments) && ev.segments.some((s) => s.status)) return ev.segments.map((s) => s.text).join(" ");
    return ev.text || "";
  }

  function onEvent(ev) {
    switch (ev.type) {
      case "slr.started":
        gate.openGate();
        if (!state.signing && !state.auto) { state.signing = true; renderSignButton(); } break;
      case "slr.stopped":
        gate.closeGate();
        if (state.signing) { state.signing = false; renderSignButton(); } break;
      case "slr.transcript.delta":
        if (gate.accepts(ev)) setCaption(el.signLive, segmentsText(ev), true);
        break;
      case "slr.transcript.done": {
        if (!gate.accepts(ev)) { setCaption(el.signLive, ""); if (state.signing) { state.signing = false; renderSignButton(); } break; }
        setCaption(el.signLive, ev.text, false);
        clearLater(el.signLive, ev.text, 5000);
        const msg = addMessage("sign", ev.text, { segments: ev.segments, confidence: ev.confidence });
        if (msg && el.optSpeak.checked) speakAloud(msg.text, msg.node);
        if (state.signing) { state.signing = false; renderSignButton(); }
        break;
      }
      case "sign_activity_detection.activity":
      case "hotsign.activity": {
        const active = ev.state === "signing";
        el.activity.classList.toggle("d-none", !active);
        if (state.auto) el.stage.classList.toggle("signing", active);
        if (!state.auto) break;
        if (active) { gate.openGate(); if (!el.signLive.textContent) setCaption(el.signLive, "…", true); }
        else { gate.closeGate(); if (el.signLive.classList.contains("interim")) setCaption(el.signLive, ""); }
        break;
      }
      case "asr.transcript.delta":
        if (!isRealSpeech(ev)) break;
        setCaption(el.hearingLive, ev.text, true);
        if (!flashedThisTurn) { flashedThisTurn = true; flashScreen(); }
        break;
      case "asr.transcript.done":
        flashedThisTurn = false;
        if (!isRealSpeech(ev)) { if (el.hearingLive.classList.contains("interim")) setCaption(el.hearingLive, ""); break; }
        setCaption(el.hearingLive, ev.text, false);
        clearLater(el.hearingLive, ev.text, 6000);
        addMessage("hearing", ev.text);
        if (el.optSlg.checked && ev.text && state.live) state.live.send("slg.render", { text: ev.text });
        break;
    }
  }

  // ---------- clip mode (no live session needed) ----------
  async function toggleClip() {
    if (!state.stream) await startCamera();
    if (!state.stream) return;
    const label = el.btnClip.querySelector("span");
    if (state.recorder && state.recorder.state === "recording") { state.recorder.stop(); return; }
    ST.clearError();
    const mimeType = LiveSession.recordMime("video");
    state.chunks = [];
    state.recorder = new MediaRecorder(new MediaStream(state.stream.getVideoTracks()),
      mimeType ? { mimeType, videoBitsPerSecond: 2_500_000 } : undefined);
    state.recorder.ondataavailable = (e) => e.data.size && state.chunks.push(e.data);
    state.recorder.onstop = async () => {
      el.stage.classList.remove("signing");
      label.textContent = "Translating…";
      el.btnClip.disabled = true;
      setCaption(el.signLive, "Translating…", true);
      try {
        const type = (state.recorder.mimeType || "video/webm").split(";")[0];
        const fd = new FormData();
        fd.append("video", new Blob(state.chunks, { type }), type.includes("mp4") ? "clip.mp4" : "clip.webm");
        fd.append("model", el.optModel.value);
        fd.append("hint", el.optHint.value);
        const { id } = await ST.api("/api/translate-clip", { method: "POST", body: fd });
        const job = await ST.pollJob("sign", id);
        setCaption(el.signLive, job.text || "(no signs recognized)", false);
        clearLater(el.signLive, job.text || "(no signs recognized)", 5000);
        const msg = addMessage("sign", job.text, { segments: job.segments, confidence: job.confidence });
        if (msg && el.optSpeak.checked) speakAloud(msg.text, msg.node);
      } catch (err) {
        setCaption(el.signLive, "");
        ST.showError(err.message);
      } finally {
        label.textContent = "Record clip";
        el.btnClip.disabled = false;
        el.btnClip.classList.remove("btn-rec");
      }
    };
    state.recorder.start(500);
    el.stage.classList.add("signing");
    el.btnClip.classList.add("btn-rec");
    label.textContent = "Stop & translate";
  }

  // ---------- reply box ----------
  function sendReply(text) {
    text = text.trim();
    if (!text) return;
    addMessage("hearing", text);
    setCaption(el.hearingLive, text, false);
    clearLater(el.hearingLive, text, 6000);
    if (el.optSlg.checked && state.live) state.live.send("slg.render", { text });
  }
  el.replyForm.addEventListener("submit", (e) => { e.preventDefault(); sendReply(el.replyInput.value); el.replyInput.value = ""; });
  document.querySelectorAll(".quick-phrase").forEach((b) => b.addEventListener("click", () => sendReply(b.textContent)));

  // ---------- transcript ----------
  el.btnDownload.addEventListener("click", () => {
    if (!state.messages.length) return;
    const lines = state.messages.map((m) => `[${m.time}] ${m.who === "sign" ? "SIGNED" : "SPOKEN"}: ${m.text}`);
    const blob = new Blob([`SignTalk conversation — ${new Date().toLocaleString()}\n\n` + lines.join("\n") + "\n"], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `signtalk-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  });
  el.btnClear.addEventListener("click", () => {
    if (!state.messages.length || !confirm("Clear the whole conversation?")) return;
    state.messages = [];
    el.conv.querySelectorAll(".msg").forEach((n) => n.remove());
    el.empty.classList.remove("d-none");
  });

  // ---------- wiring ----------
  el.btnCamera.addEventListener("click", startCamera);
  el.btnLive.addEventListener("click", () => (state.live ? stopLive("Stopped") : startLive()));
  el.btnSign.addEventListener("click", toggleSigning);
  el.btnClip.addEventListener("click", toggleClip);
  document.addEventListener("keydown", (e) => {
    if (e.code !== "Space" || e.repeat) return;
    const tag = (document.activeElement && document.activeElement.tagName) || "";
    if (["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(tag)) return;
    e.preventDefault();
    if (state.live) toggleSigning(); else if (state.stream) toggleClip();
  });
  window.addEventListener("beforeunload", () => state.live && state.live.stop());
})();
