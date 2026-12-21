/* LiveSession: one real-time WebRTC session with Sign-Speak.
 *
 *   const live = new LiveSession({ stream, options, onEvent, onState });
 *   await live.start();         // mints a client secret, sends the SDP offer
 *   live.send("slr.start");     // data-channel events
 *   live.stop();
 *
 * onState(state, detail): "connecting" | "waiting" | "active" | "ended" | "error"
 * onEvent(event): every JSON event from the "sign-speak-events" data channel.
 */
(() => {
  "use strict";
  const CALLS_URL = "https://api.sign-speak.com/v1/realtime/calls";

  function waitForIce(pc, ms = 3000) {
    if (pc.iceGatheringState === "complete") return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { pc.removeEventListener("icegatheringstatechange", check); resolve(); };
      const check = () => { if (pc.iceGatheringState === "complete") done(); };
      pc.addEventListener("icegatheringstatechange", check);
      setTimeout(done, ms);
    });
  }

  class LiveSession {
    constructor({ stream, options = {}, onEvent = () => {}, onState = () => {}, onAvatarTrack = null }) {
      this.stream = stream;
      this.options = options;
      this.onEvent = onEvent;
      this.onState = onState;
      this.onAvatarTrack = onAvatarTrack;
      this.pc = null;
      this.dc = null;
      this.secret = null;
      this.callUrl = null;
      this.active = false;
      this.running = false;
      this.downgraded = [];
    }

    async start() {
      this.running = true;
      this.onState("connecting");
      const data = await ST.api("/api/realtime/session", { json: this.options });
      this.secret = data.client_secret;
      this.downgraded = data.downgraded || [];

      const pc = new RTCPeerConnection({ iceServers: data.ice_servers || [] });
      this.pc = pc;
      const dc = pc.createDataChannel("sign-speak-events");
      this.dc = dc;
      dc.onmessage = (e) => {
        let ev;
        try { ev = JSON.parse(e.data); } catch (_) { return; }
        this._handle(ev);
      };
      dc.onclose = () => { if (this.running) this._ended("closed"); };

      // Audio must be the FIRST media section, video the second.
      const audioTrack = this.stream.getAudioTracks()[0];
      const videoTrack = this.stream.getVideoTracks()[0];
      if (audioTrack) pc.addTrack(audioTrack, this.stream);
      else pc.addTransceiver("audio", { direction: "recvonly" });
      pc.addTrack(videoTrack, this.stream);

      pc.ontrack = (e) => {
        if (e.track.kind === "video" && this.onAvatarTrack) this.onAvatarTrack(e.streams[0] || new MediaStream([e.track]));
      };
      pc.onconnectionstatechange = () => {
        if (["failed", "disconnected"].includes(pc.connectionState) && this.running) this._ended("connection_lost");
      };

      await pc.setLocalDescription(await pc.createOffer());
      await waitForIce(pc);

      const ans = await fetch(CALLS_URL, {
        method: "POST",
        headers: { Authorization: "Bearer " + this.secret, "Content-Type": "application/sdp" },
        body: pc.localDescription.sdp,
      });
      if (!ans.ok) {
        let msg = `The live service refused the call (${ans.status})`;
        try { msg = (await ans.json()).error.message || msg; } catch (_) {}
        this.stop();
        throw new Error(msg);
      }
      const loc = ans.headers.get("Location");
      if (loc) this.callUrl = new URL(loc, "https://api.sign-speak.com").href;
      await pc.setRemoteDescription({ type: "answer", sdp: await ans.text() });
    }

    send(type, extra = {}) {
      if (!this.dc || this.dc.readyState !== "open") return false;
      this.dc.send(JSON.stringify({ type, event_id: ST.uid(), ...extra }));
      return true;
    }

    _markActive(session) {
      if (this.active) return;
      this.active = true;
      // Browsers can't read the Location header (not exposed by CORS), so
      // build the call URL from the session id. Used to hang up cleanly.
      if (!this.callUrl && session && session.id) this.callUrl = `${CALLS_URL}/${session.id}`;
      this.onState("active", session);
    }

    _handle(ev) {
      switch (ev.type) {
        // A session with a free slot starts "active" in session.created and gets
        // no session.admitted; a queued one starts "waiting" and is admitted later.
        case "session.created":
          if (ev.session && ev.session.status === "active") this._markActive(ev.session);
          else this.onState("waiting", null);
          break;
        case "session.waiting":
          this.onState("waiting", ev.queue_position);
          break;
        case "session.admitted":
          this._markActive(ev.session);
          break;
        case "session.ended":
          this._ended(ev.reason);
          break;
        case "error":
          this.onState("error", { error: ev.error || {}, fatal: !!ev.fatal });
          break;
      }
      this.onEvent(ev);
    }

    _ended(reason) {
      const wasRunning = this.running;
      this.stop();
      if (wasRunning) this.onState("ended", reason);
    }

    stop() {
      this.running = false;
      if (this.callUrl && this.secret) {
        fetch(this.callUrl, { method: "DELETE", headers: { Authorization: "Bearer " + this.secret } }).catch(() => {});
      }
      try { this.dc && this.dc.close(); } catch (_) {}
      try { this.pc && this.pc.close(); } catch (_) {}
      this.pc = this.dc = this.callUrl = this.secret = null;
      this.active = false;
    }
  }

  LiveSession.friendlyError = function (err) {
    const friendly = {
      insufficient_credits: "Your Sign-Speak credit is used up. Add credit at client.sign-speak.com.",
      quota_exceeded: "Your usage limit is reached for now.",
      account_suspended: "Your Sign-Speak account is suspended. Contact Sign-Speak.",
      waiting_timeout: "The live service is busy. Please try again in a minute.",
      session_expired: "The live session expired. Start it again.",
    };
    return friendly[err.code] || err.message || "Something went wrong.";
  };
  LiveSession.endedText = function (reason) {
    return ({ quota_exceeded: "Out of credit", expired: "Session expired", waiting_timeout: "Queue too long, try again",
      connection_lost: "Connection lost", hung_up: "Stopped" })[reason] || "Session ended";
  };

  /** Ask for the camera (and mic if wanted) at the size the Sign-Speak FAQ recommends. */
  LiveSession.getCamera = async function ({ audio = true } = {}) {
    // 640x480 makes recognition several times faster, accuracy holds up well (Sign-Speak FAQ).
    const video = { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 }, facingMode: "user" };
    if (audio) {
      try {
        return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video });
      } catch (_) { /* no microphone: continue with video only */ }
    }
    return navigator.mediaDevices.getUserMedia({ video });
  };

  /** Best video format this browser can record (MP4 first). */
  LiveSession.recordMime = function (kind = "video") {
    const options = kind === "video"
      ? ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]
      : ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
    return options.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || "";
  };

  window.LiveSession = LiveSession;
})();
