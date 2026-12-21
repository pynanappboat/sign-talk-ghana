/* Speech to Text (STT): microphone or audio file -> text. */
(() => {
  "use strict";
  const { $ } = ST;
  const el = {
    idle: $("idle"), recording: $("recording"), timer: $("timer"), file: $("fileInput"), hint: $("hint"),
    mic: $("btnMic"), busy: $("busy"), result: $("result"), resultText: $("resultText"),
  };
  let recorder = null, chunks = [], timerId = null, startedAt = 0, micStream = null;

  ST.setHistoryView(
    (item) => `<div class="txt">${ST.escapeHtml(item.text)}</div>`,
    (item) => show(item.text),
  );
  ST.wireResultActions(el.result, () => el.resultText.textContent.trim());

  function show(text) {
    el.resultText.textContent = text;
    el.result.classList.remove("d-none");
    el.result.querySelector("[data-role=translated]").classList.add("d-none");
  }

  async function send(blob, filename) {
    ST.clearError();
    if (blob.size > 60 * 1024 * 1024) return ST.showError("The file is too big (60 MB max).");
    el.busy.classList.remove("d-none");
    el.mic.disabled = true;
    try {
      const fd = new FormData();
      fd.append("audio", blob, filename);
      fd.append("hint", el.hint.value);
      const { id } = await ST.api("/api/transcribe", { method: "POST", body: fd });
      const job = await ST.pollJob("speech", id);
      const text = (job.text || "").trim();
      show(text || "(No speech was heard.)");
      if (text) ST.history.add({ text });
    } catch (err) {
      ST.showError(err.message);
    } finally {
      el.busy.classList.add("d-none");
      el.mic.disabled = false;
    }
  }

  function tick() {
    const s = Math.floor((Date.now() - startedAt) / 1000);
    el.timer.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }

  async function startRec() {
    ST.clearError();
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (_) {
      return ST.showError("Please allow microphone access in your browser and try again.");
    }
    const mimeType = LiveSession.recordMime("audio");
    recorder = new MediaRecorder(micStream, mimeType ? { mimeType } : undefined);
    chunks = [];
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = () => {
      micStream.getTracks().forEach((t) => t.stop());
      clearInterval(timerId);
      setRecUi(false);
      const type = (recorder.mimeType || "audio/webm").split(";")[0];
      const ext = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
      send(new Blob(chunks, { type }), `speech.${ext}`);
    };
    recorder.start(500);
    startedAt = Date.now();
    timerId = setInterval(tick, 250);
    tick();
    setRecUi(true);
  }

  function setRecUi(on) {
    el.idle.classList.toggle("d-none", on);
    el.recording.classList.toggle("d-none", !on);
    el.mic.classList.toggle("btn-rec", on);
    el.mic.innerHTML = on ? '<i class="bi bi-stop-fill" aria-hidden="true"></i>' : '<i class="bi bi-mic-fill" aria-hidden="true"></i>';
    el.mic.title = on ? "Stop and write it down" : "Start recording";
    el.mic.setAttribute("aria-label", el.mic.title);
  }

  el.mic.addEventListener("click", () => {
    if (recorder && recorder.state === "recording") recorder.stop();
    else startRec();
  });
  el.file.addEventListener("change", () => {
    const f = el.file.files[0];
    if (f) send(f, f.name);
    el.file.value = "";
  });
})();
