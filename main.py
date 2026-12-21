"""
SignTalk - sign, speak, read and listen. A Deaf-led dashboard on the Sign-Speak API.
Built for the Sign-Speak IRIS 5 Hackathon.

Pages (Bootstrap, templates/):
  /                 Home
  /conversation     Two-way live conversation (sign <-> speech)
  /sign-to-text     SLR: live camera or uploaded video -> English text
  /text-to-sign     Avatar: English text -> signing avatar video
  /speech-to-text   STT: microphone or audio file -> text
  /text-to-speech   TTS: text -> spoken MP3

The secret API key never leaves this server. The browser gets short-lived
client secrets for live sessions, and calls everything else through /api/*.

Run:  python main.py   then open http://127.0.0.1:5000
"""
import base64
import os
import time
import uuid

import requests
from dotenv import load_dotenv
from flask import Flask, Response, jsonify, render_template, request

load_dotenv()

API_BASE = "https://api.sign-speak.com/v1"
API_KEY = os.getenv("SIGN_SPEAK_API_KEY", "").strip()
SLR_MODEL = os.getenv("SLR_MODEL", "iris.5.glance")
INTERIM_MODEL = os.getenv("INTERIM_MODEL", "iris.5.glimpse")
CLIP_MODEL = os.getenv("CLIP_MODEL", "iris.5.glance")
SLG_MODEL = os.getenv("SLG_MODEL", "slg.3.md")
ASR_MODEL = os.getenv("ASR_MODEL", "asr.1")

SLR_MODELS = {"iris.5.glimpse", "iris.5.glance", "iris.5.view", "iris.5.gaze"}
AVATARS = {"default-female", "default-male", "v2-subject-1", "v2-subject-2", "v2-subject-3"}
VOICES = {"default-female", "default-male"}
# Text translation targets offered in the UI (all checked against the API).
TRANSLATE_TARGETS = {"en", "ha", "fr", "es", "pt", "ar", "sw"}
# Background job kinds the browser may poll, mapped to their API paths.
JOB_PATHS = {
    "sign": "sign/translations",
    "avatar": "sign/generations",
    "speech": "audio/transcriptions",
}

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 60 * 1024 * 1024  # 60 MB uploads max (API inline limit is 100 MB)


# ---------------------------------------------------------------- helpers
def _headers(extra=None):
    h = {"Authorization": f"Bearer {API_KEY}"}
    if extra:
        h.update(extra)
    return h


def _api_error(resp):
    """Turn a Sign-Speak error response into a friendly JSON error."""
    try:
        err = resp.json().get("error", {})
        message = err.get("message") or resp.text
        code = err.get("code") or "error"
    except ValueError:
        message, code = resp.text[:300], "error"
    friendly = {
        "insufficient_credits": "Your Sign-Speak credit is used up. Add credit at client.sign-speak.com.",
        "quota_exceeded": "Your usage limit is reached for now. Try again later.",
        "unsupported_media": "This file type is not supported. Try an MP4 video or a WAV/MP3 audio file.",
        "payload_too_large": "The file or text is too big.",
        "unsupported_language": "This language is not supported.",
    }
    return jsonify({"error": friendly.get(code, message), "code": code}), resp.status_code


def _require_key():
    if not API_KEY:
        return jsonify({
            "error": "Server has no API key. Put SIGN_SPEAK_API_KEY in the .env file and restart.",
            "code": "missing_api_key",
        }), 500
    return None


def _post_with_retry(url, tries=3, **kwargs):
    """POST, retrying on 429 rate_limited and 503 overloaded (as the docs advise)."""
    resp = None
    for attempt in range(tries):
        resp = requests.post(url, **kwargs)
        if resp.status_code not in (429, 503):
            return resp
        try:
            if resp.json().get("error", {}).get("code") == "quota_exceeded":
                return resp  # retrying will not help
        except ValueError:
            pass
        wait = float(resp.headers.get("Retry-After") or 0) or (1.5 * (attempt + 1))
        time.sleep(min(wait, 8))
    return resp


def _pick(value, allowed, default):
    return value if value in allowed else default


def _clean_hint(text):
    return (text or "").strip()[:500]


def _create_job(path, payload):
    """Start a background job. Returns (json, status)."""
    resp = _post_with_retry(
        f"{API_BASE}/{path}",
        # One Idempotency-Key for all retries, so a retry never makes a second job.
        headers=_headers({"Content-Type": "application/json", "Idempotency-Key": str(uuid.uuid4())}),
        json=payload,
        timeout=120,
    )
    if resp.status_code >= 400:
        return _api_error(resp)
    return jsonify({"id": resp.json()["id"]}), 202


def _uploaded_media(field):
    """Read an uploaded file into the API's inline-data input."""
    f = request.files.get(field)
    if not f:
        return None, (jsonify({"error": "No file received."}), 400)
    raw = f.read()
    if not raw:
        return None, (jsonify({"error": "The file was empty."}), 400)
    mime = (f.mimetype or "application/octet-stream").split(";")[0]
    return {"data": base64.b64encode(raw).decode("ascii"), "mime_type": mime}, None


# ---------------------------------------------------------------- pages
PAGES = {
    "/": ("home.html", "home"),
    "/conversation": ("conversation.html", "conversation"),
    "/sign-to-text": ("sign_to_text.html", "sign"),
    "/text-to-sign": ("text_to_sign.html", "avatar"),
    "/speech-to-text": ("speech_to_text.html", "speech"),
    "/text-to-speech": ("text_to_speech.html", "tts"),
}


def _make_page(template, page):
    def view():
        return render_template(template, page=page)
    view.__name__ = f"page_{page}"
    return view


for _path, (_template, _page) in PAGES.items():
    app.add_url_rule(_path, view_func=_make_page(_template, _page))


# ---------------------------------------------------------------- API
@app.get("/api/health")
def health():
    return jsonify({"ok": True, "has_key": bool(API_KEY), "model": SLR_MODEL})


@app.post("/api/realtime/session")
def realtime_session():
    """Mint a client secret for one live WebRTC session.

    Body (all optional): {"asr": true, "slg": false, "auto": false, "interim": true,
                          "model": "iris.5.glance", "hint": "names, topic"}
    """
    missing = _require_key()
    if missing:
        return missing

    opts = request.get_json(silent=True) or {}
    want_asr = bool(opts.get("asr", True))
    want_slg = bool(opts.get("slg", False))
    want_auto = bool(opts.get("auto", False))
    want_interim = bool(opts.get("interim", True))

    modalities = ["slr"]
    if want_asr:
        modalities.append("asr")
    if want_slg:
        modalities.append("slg")

    model = _pick(opts.get("model"), SLR_MODELS, SLR_MODEL)
    hint = _clean_hint(opts.get("hint"))
    # Responsive setup from the Sign-Speak FAQ (as used by SignCaption):
    # 30 fps recognition, fast glimpse interim captions 3 times a second.
    slr = {"model": model, "fps": 30}
    beta = []
    if want_interim:
        slr["interim"] = {"model": INTERIM_MODEL, "rate_hz": 3}
    if want_auto:
        slr["sign_activity_detection"] = {"enabled": True, "autotrigger": True}
        beta.append("sign-activity-detection")

    session = {"modalities": modalities, "slr": slr}
    if want_asr:
        session["asr"] = {"model": ASR_MODEL}
        if hint:
            session["asr"]["hint"] = hint
    if want_slg:
        session["slg"] = {"avatar": _pick(opts.get("avatar"), AVATARS, "default-female"), "size": "480p"}

    def mint(sess, beta_list):
        extra = {"Content-Type": "application/json"}
        if beta_list:
            extra["Sign-Speak-Beta"] = ",".join(beta_list)
        return _post_with_retry(
            f"{API_BASE}/realtime/client_secrets",
            headers=_headers(extra),
            json={"expires_after_seconds": 120, "session": sess},
            timeout=20,
        )

    resp = mint(session, beta)
    # If an optional feature is rejected, retry once with the plain config
    # so the user still gets live captions.
    downgraded = []
    if resp.status_code in (400, 403) and (want_interim or want_auto):
        session_plain = dict(session, slr={"model": model, "fps": 30})
        resp = mint(session_plain, [])
        downgraded = [n for n, on in (("interim", want_interim), ("auto", want_auto)) if on]

    if resp.status_code >= 400:
        return _api_error(resp)

    data = resp.json()
    return jsonify({
        "client_secret": data["client_secret"]["value"],
        "expires_at": data["client_secret"].get("expires_at"),
        "ice_servers": data.get("ice_servers", []),
        "session": data.get("session", {}),
        "downgraded": downgraded,
    })


@app.post("/api/speak")
def speak():
    """TTS: text -> MP3."""
    missing = _require_key()
    if missing:
        return missing
    body = request.get_json(silent=True) or {}
    text = (body.get("text") or "").strip()[:4096]
    if not text:
        return jsonify({"error": "No text to speak."}), 400
    resp = _post_with_retry(
        f"{API_BASE}/audio/speech",
        headers=_headers({"Content-Type": "application/json"}),
        json={"input": text, "voice": _pick(body.get("voice"), VOICES, "default-female"), "language": "en"},
        timeout=70,
    )
    if resp.status_code >= 400:
        return _api_error(resp)
    return Response(resp.content, mimetype="audio/mpeg")


@app.post("/api/translate-clip")
def translate_clip():
    """SLR batch: a recorded clip or uploaded video (multipart field 'video') -> job id."""
    missing = _require_key()
    if missing:
        return missing
    media, err = _uploaded_media("video")
    if err:
        return err
    payload = {"model": _pick(request.form.get("model"), SLR_MODELS, CLIP_MODEL), "input": media}
    hint = _clean_hint(request.form.get("hint"))
    if hint:
        payload["hint"] = hint
    return _create_job(JOB_PATHS["sign"], payload)


@app.post("/api/transcribe")
def transcribe():
    """STT batch: recorded or uploaded audio (multipart field 'audio') -> job id."""
    missing = _require_key()
    if missing:
        return missing
    media, err = _uploaded_media("audio")
    if err:
        return err
    payload = {"model": ASR_MODEL, "input": media, "language": "en"}
    hint = _clean_hint(request.form.get("hint"))
    if hint:
        payload["hint"] = hint
    return _create_job(JOB_PATHS["speech"], payload)


@app.post("/api/generate-sign")
def generate_sign():
    """Avatar: English text -> signing avatar video job id."""
    missing = _require_key()
    if missing:
        return missing
    body = request.get_json(silent=True) or {}
    text = (body.get("text") or "").strip()
    if not text:
        return jsonify({"error": "Type some text for the avatar to sign."}), 400
    if len(text) > 10000:
        return jsonify({"error": "Text is too long (10,000 characters max)."}), 413
    avatar = _pick(body.get("avatar"), AVATARS, "default-female")
    payload = {"model": SLG_MODEL, "input": {"text": text}, "avatar": avatar}
    if avatar.startswith("v2-") and body.get("background") == "solid":
        payload["background"] = "solid"
        color = str(body.get("background_color") or "#FFFFFF")
        if len(color) == 7 and color.startswith("#"):
            payload["background_color"] = color
    return _create_job(JOB_PATHS["avatar"], payload)


@app.get("/api/jobs/<kind>/<job_id>")
def job_status(kind, job_id):
    """Poll any background job. Returns only what the page needs."""
    missing = _require_key()
    if missing:
        return missing
    path = JOB_PATHS.get(kind)
    if not path or not job_id.replace("_", "").isalnum():
        return jsonify({"error": "Unknown job."}), 404
    r = requests.get(f"{API_BASE}/{path}/{job_id}", headers=_headers(), timeout=30)
    if r.status_code >= 400:
        return _api_error(r)
    job = r.json()
    out = {"status": job.get("status")}
    if job.get("status") == "completed":
        out.update({
            "text": job.get("text") or "",
            "segments": job.get("segments") or [],
            "confidence": job.get("confidence"),
        })
        if job.get("output"):
            out["video_url"] = job["output"].get("url")
            out["duration"] = job["output"].get("duration_sec")
    elif job.get("status") == "failed":
        err = job.get("error") or {}
        out["error"] = err.get("message") or "The job failed."
    return jsonify(out)


@app.post("/api/translate-text")
def translate_text():
    """Text translation (not metered against input-seconds quota)."""
    missing = _require_key()
    if missing:
        return missing
    body = request.get_json(silent=True) or {}
    text = (body.get("text") or "").strip()
    target = body.get("target")
    if not text:
        return jsonify({"error": "No text to translate."}), 400
    if target not in TRANSLATE_TARGETS:
        return jsonify({"error": "This language is not available."}), 400
    resp = _post_with_retry(
        f"{API_BASE}/text/translations",
        headers=_headers({"Content-Type": "application/json"}),
        json={"text": text[:5000], "target_language": target},
        timeout=30,
    )
    if resp.status_code >= 400:
        return _api_error(resp)
    return jsonify({"text": resp.json().get("text", "")})


@app.post("/api/feedback")
def feedback():
    """Send a user's rating/correction for a recognized segment back to Sign-Speak."""
    missing = _require_key()
    if missing:
        return missing
    body = request.get_json(silent=True) or {}
    segment_id = body.get("segment_id")
    if not segment_id:
        return jsonify({"error": "segment_id is required."}), 400
    rating = body.get("rating")
    if rating not in ("good", "bad"):
        return jsonify({"error": "rating must be 'good' or 'bad'."}), 400
    payload = {"segment_id": segment_id, "rating": rating}
    if body.get("correction"):
        payload["correction"] = str(body["correction"])[:1000]
    resp = requests.post(
        f"{API_BASE}/feedback",
        headers=_headers({"Content-Type": "application/json"}),
        json=payload,
        timeout=20,
    )
    if resp.status_code >= 400:
        return _api_error(resp)
    return jsonify({"ok": True})


if __name__ == "__main__":
    if not API_KEY:
        print("WARNING: SIGN_SPEAK_API_KEY is not set. Copy .env.example to .env and add your key.")
    port = int(os.getenv("PORT", "5000"))
    app.run(host="0.0.0.0", port=port, debug=os.getenv("FLASK_DEBUG") == "1")
