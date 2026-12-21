/* Text to Speech (TTS): text -> spoken MP3, with a visual "speaking" state. */
(() => {
  "use strict";
  const { $ } = ST;
  const el = {
    form: $("form"), text: $("text"), voice: $("voice"), count: $("count"), btn: $("btnGo"),
    result: $("result"), audio: $("audio"), spoken: $("spokenText"), playing: $("playing"), done: $("done"),
    replay: $("btnReplay"), download: $("btnDownload"),
  };
  const updateCount = ST.counter(el.text, el.count, 4096);
  el.voice.value = ST.settings.voice;
  let objectUrl = null;

  const incoming = ST.queryText();
  if (incoming) { el.text.value = incoming; updateCount(); }

  ST.setHistoryView(
    (item) => `<div class="txt">${ST.escapeHtml(item.text)}</div>`,
    (item) => { el.text.value = item.text; updateCount(); el.text.focus(); },
  );

  // Visual state, so a Deaf user can see when the computer is talking.
  const setPlaying = (on) => {
    el.playing.classList.toggle("d-none", !on);
    el.playing.classList.toggle("d-inline-flex", on);
    el.done.classList.toggle("d-none", on);
  };
  el.audio.addEventListener("play", () => setPlaying(true));
  el.audio.addEventListener("pause", () => setPlaying(false));
  el.audio.addEventListener("ended", () => setPlaying(false));

  async function speak(text) {
    text = text.trim();
    if (!text) { el.text.focus(); return; }
    ST.clearError();
    el.btn.disabled = true;
    el.btn.textContent = "Working…";
    try {
      const r = await fetch("/api/speak", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, voice: el.voice.value }),
      });
      if (!r.ok) throw new Error((await r.json()).error || "Speech failed");
      const blob = await r.blob();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(blob);
      el.audio.src = objectUrl;
      el.download.href = objectUrl;
      el.download.download = "signtalk-speech.mp3";
      el.spoken.textContent = text;
      el.result.classList.remove("d-none");
      el.done.classList.add("d-none");
      el.audio.play().catch(() => {});
      ST.history.add({ text });
    } catch (err) {
      ST.showError(err.message);
    } finally {
      el.btn.disabled = false;
      el.btn.textContent = "Speak";
    }
  }

  el.form.addEventListener("submit", (e) => { e.preventDefault(); speak(el.text.value); });
  el.text.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); speak(el.text.value); } });
  el.replay.addEventListener("click", () => { el.audio.currentTime = 0; el.audio.play(); });
  document.querySelectorAll(".quick").forEach((b) => b.addEventListener("click", () => {
    el.text.value = b.textContent; updateCount(); speak(b.textContent);
  }));
})();
