/* Text to Sign (Avatar): English text -> signing avatar video. */
(() => {
  "use strict";
  const { $ } = ST;
  const el = {
    form: $("form"), text: $("text"), avatar: $("avatar"), count: $("count"), btn: $("btnGo"),
    busy: $("busy"), busyText: $("busyText"), result: $("result"), video: $("video"), signed: $("signedText"),
    replay: $("btnReplay"), slow: $("btnSlow"), download: $("btnDownload"),
  };
  const updateCount = ST.counter(el.text, el.count, 10000);
  const saved = localStorage.getItem("signtalk.avatar");
  if (saved) el.avatar.value = saved;
  el.avatar.addEventListener("change", () => localStorage.setItem("signtalk.avatar", el.avatar.value));

  // Text sent from another page (e.g. Speech to Text -> "Sign it with the avatar").
  const incoming = ST.queryText();
  if (incoming) { el.text.value = incoming; updateCount(); }

  ST.setHistoryView(
    (item) => `<div class="txt">${ST.escapeHtml(item.text)}</div>`,
    (item) => { el.text.value = item.text; updateCount(); el.text.focus(); },
  );

  async function generate(e) {
    e.preventDefault();
    const text = el.text.value.trim();
    if (!text) { el.text.focus(); return; }
    ST.clearError();
    el.btn.disabled = true;
    el.result.classList.add("d-none");
    el.busy.classList.remove("d-none");
    el.busyText.textContent = "Making your signing video…";
    try {
      const { id } = await ST.api("/api/generate-sign", { json: { text, avatar: el.avatar.value } });
      const job = await ST.pollJob("avatar", id, {
        onTick: (j, ms) => {
          const s = Math.round(ms / 1000);
          el.busyText.textContent = j.status === "queued" ? `Waiting in line… (${s}s)` : `Making your signing video… (${s}s)`;
        },
      });
      if (!job.video_url) throw new Error("The video was not returned. Please try again.");
      el.video.src = job.video_url;
      el.video.playbackRate = 1;
      el.slow.querySelector("span").textContent = "Slower";
      el.download.href = job.video_url;
      el.signed.textContent = text;
      el.result.classList.remove("d-none");
      el.video.play().catch(() => {});
      ST.history.add({ text });
    } catch (err) {
      ST.showError(err.message);
    } finally {
      el.busy.classList.add("d-none");
      el.btn.disabled = false;
    }
  }

  el.form.addEventListener("submit", generate);
  el.text.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) generate(e); });
  el.replay.addEventListener("click", () => { el.video.currentTime = 0; el.video.play(); });
  el.slow.addEventListener("click", () => {
    const slow = el.video.playbackRate === 1;
    el.video.playbackRate = slow ? 0.6 : 1;
    el.slow.querySelector("span").textContent = slow ? "Normal speed" : "Slower";
  });
})();
