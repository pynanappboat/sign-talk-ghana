/* Sign to Text (SLR): live camera or uploaded video -> English text. */
(() => {
  "use strict";
  const { $ } = ST;
  const el = {
    camWrap: $("camWrap"), cam: $("cam"), status: $("camStatus"), caption: $("camCaption"),
    placeholder: $("placeholder"), file: $("fileInput"), model: $("model"), auto: $("auto"),
    btnSign: $("btnSign"), btnCam: $("btnCam"), hint: $("hint"),
    result: $("result"), resultText: $("resultText"), busy: $("busy"),
    autoSpeak: $("autoSpeak"), speakingBadge: $("speakingBadge"),
  };
  // "Speak live" is saved, so it stays on after a page reload.
  el.autoSpeak.checked = localStorage.getItem("signtalk.sign.autoSpeak") === "1";
  el.autoSpeak.addEventListener("change", () => localStorage.setItem("signtalk.sign.autoSpeak", el.autoSpeak.checked ? "1" : "0"));
  ST.onSpeaking((on) => el.speakingBadge.classList.toggle("d-none", !on));

  /** Say the signed words aloud. */
  function speakOut(text) {
    if (text) ST.speak(text);
  }
  let stream = null, live = null, signing = false, auto = false;
  const gate = ST.SignGate();
  const lines = [];

  ST.setHistoryView(
    (item) => `<div class="txt">${ST.escapeHtml(item.text)}</div><div class="when">${item.source === "video" ? "From a video" : "Live"}</div>`,
    (item) => showText(item.text, true),
  );

  function showText(text, replace) {
    if (replace) lines.length = 0;
    lines.push(text);
    el.resultText.textContent = lines.join("\n");
    el.result.classList.remove("d-none");
  }
  ST.wireResultActions(el.result, () => el.resultText.textContent.trim());

  function setStatus(text, kind) {
    el.status.textContent = text;
    el.status.className = `badge rounded-pill fs-6 cam-status text-bg-${kind}`;
  }
  function setCaption(text, interim) {
    el.caption.textContent = text || "";
    el.caption.classList.toggle("d-none", !text);
    el.caption.classList.toggle("interim", !!interim);
  }
  function renderSign() {
    el.btnSign.classList.toggle("active", signing);
    el.btnSign.setAttribute("aria-pressed", String(signing));
    el.btnSign.querySelector("span").textContent = signing ? "Done signing" : "Start signing";
    el.camWrap.classList.toggle("signing", signing);
  }

  async function startCamera() {
    ST.clearError();
    el.btnCam.disabled = true;
    try {
      // No microphone needed here: only sign recognition.
      stream = await LiveSession.getCamera({ audio: false });
      el.cam.srcObject = stream;
      el.camWrap.classList.remove("d-none");
      el.placeholder.classList.add("d-none");
      auto = el.auto.checked;
      live = new LiveSession({
        stream,
        options: { asr: false, slg: false, auto, interim: true, model: el.model.value },
        onState, onEvent,
      });
      await live.start();
      if (live.downgraded.includes("auto")) auto = false;
      el.btnCam.querySelector("span").textContent = "Stop camera";
      el.btnCam.querySelector("i").className = "bi bi-stop-circle";
      el.hint.textContent = auto
        ? "Hands-free: just sign. SignTalk sees when you start and stop."
        : "Press Space (or Start signing) before you sign, and again when you finish.";
    } catch (err) {
      ST.showError(err.message.includes("Permission") || err.name === "NotAllowedError"
        ? "Please allow camera access in your browser and try again."
        : err.message);
      stopCamera();
    } finally {
      el.btnCam.disabled = false;
    }
  }

  function stopCamera() {
    if (live) { live.stop(); live = null; }
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
    signing = false; renderSign();
    gate.reset();
    el.camWrap.classList.add("d-none");
    el.placeholder.classList.remove("d-none");
    el.btnSign.classList.add("d-none");
    el.btnCam.querySelector("span").textContent = "Start camera";
    el.btnCam.querySelector("i").className = "bi bi-camera-video-fill";
    el.hint.textContent = "";
    setCaption("");
  }

  function onState(state, detail) {
    if (state === "connecting") setStatus("Connecting…", "warning");
    if (state === "waiting") setStatus(detail ? `In queue (#${detail})` : "In queue…", "warning");
    if (state === "active") {
      setStatus("LIVE", "success");
      el.btnSign.classList.toggle("d-none", auto);
    }
    if (state === "error") {
      ST.showError(LiveSession.friendlyError(detail.error));
      if (detail.fatal) stopCamera();
    }
    if (state === "ended") { ST.showError(LiveSession.endedText(detail) + "."); stopCamera(); }
  }

  function onEvent(ev) {
    switch (ev.type) {
      case "slr.started":
        gate.openGate(); break;
      case "slr.stopped":
        gate.closeGate(); break;
      case "slr.transcript.delta":
        if (gate.accepts(ev)) setCaption(ev.text, true);
        break;
      case "slr.transcript.done":
        if (ev.text && gate.accepts(ev)) {
          setCaption(ev.text, false);
          setTimeout(() => { if (el.caption.textContent === ev.text) setCaption(""); }, 4000);
          showText(ev.text);
          ST.history.add({ text: ev.text, source: "live" });
          if (el.autoSpeak.checked) speakOut(ev.text);
        } else setCaption("");
        if (signing) { signing = false; renderSign(); }
        break;
      case "sign_activity_detection.activity":
        if (!auto) break;
        el.camWrap.classList.toggle("signing", ev.state === "signing");
        if (ev.state === "signing") gate.openGate();
        else { gate.closeGate(); if (el.caption.classList.contains("interim")) setCaption(""); }
        break;
    }
  }

  function toggleSigning() {
    if (!live || !live.active || auto) return;
    signing = !signing;
    if (signing) { gate.openGate(); live.send("slr.start", { preroll_frames: 8 }); setCaption("…", true); }
    else { gate.closeGate(); live.send("slr.stop"); }
    renderSign();
  }

  async function translateFile(file) {
    if (!file) return;
    ST.clearError();
    if (file.size > 60 * 1024 * 1024) return ST.showError("The video is too big (60 MB max). Try a shorter clip.");
    el.busy.classList.remove("d-none");
    try {
      const fd = new FormData();
      fd.append("video", file);
      fd.append("model", el.model.value);
      const { id } = await ST.api("/api/translate-clip", { method: "POST", body: fd });
      const job = await ST.pollJob("sign", id);
      const text = job.text || "(No signs were recognized.)";
      showText(text, true);
      if (job.text) ST.history.add({ text: job.text, source: "video" });
      if (job.text && el.autoSpeak.checked) speakOut(job.text);
    } catch (err) {
      ST.showError(err.message);
    } finally {
      el.busy.classList.add("d-none");
      el.file.value = "";
    }
  }

  el.btnCam.addEventListener("click", () => (live ? stopCamera() : startCamera()));
  el.btnSign.addEventListener("click", toggleSigning);
  el.file.addEventListener("change", () => translateFile(el.file.files[0]));
  el.model.addEventListener("change", () => { if (live) { stopCamera(); startCamera(); } });
  el.auto.addEventListener("change", () => { if (live) { stopCamera(); startCamera(); } });
  document.addEventListener("keydown", (e) => {
    if (e.code !== "Space" || e.repeat) return;
    const tag = (document.activeElement && document.activeElement.tagName) || "";
    if (["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(tag)) return;
    if (live && live.active && !auto) { e.preventDefault(); toggleSigning(); }
  });
  window.addEventListener("beforeunload", () => live && live.stop());
})();
