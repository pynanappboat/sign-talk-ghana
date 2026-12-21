# SignTalk 🤟 — sign to English, live

SignTalk is a two-way conversation bridge between a Deaf signer and a hearing person.

- **You sign** → English captions appear live on the screen → SignTalk can **speak them aloud**.
- **They talk** → their words appear as **big captions** (with a screen flash) → an avatar can **sign them back** to you.
- **You fix mistakes** → your correction updates the transcript and is sent to Sign-Speak to improve recognition.

Built with Python (Flask) + Bootstrap 5 on the **Sign-Speak API / IRIS 5**.

## Pages (sidebar)

| Page | Model | What it does |
|---|---|---|
| Home | | Overview and shortcuts |
| Conversation | all | Two-way live bridge: signs → captions + voice; speech → captions + avatar |
| Sign to Text | SLR (IRIS 5) | Live camera or uploaded video → English. Translate to Hausa, French, … |
| Text to Sign | Avatar (slg.3) | English text → signing avatar video (replay, slow motion) |
| Speech to Text | STT (asr.1) | Microphone or audio file → text → "Sign it with the avatar" |
| Text to Speech | TTS | Type → spoken MP3, with a visual "speaking" indicator and quick phrases |

Every page has a History panel (saved in the browser), and Settings for text size, caption size, voice and high contrast.

## How it works

```
Browser (camera + mic) ──WebRTC──► Sign-Speak realtime (IRIS 5 sign recognition, speech recognition, avatar)
      │                                   ▲
      │ fetch                             │ client secret (one session, expires in 2 min)
      ▼                                   │
Flask server (main.py) ── secret API key ─┘   also: /audio/speech, /sign/translations, /feedback
```

The secret API key stays on the server. The browser only gets a short-lived client secret.

| Sign-Speak API | Used for |
|---|---|
| `POST /realtime/client_secrets` + `POST /realtime/calls` (WebRTC) | Live sign recognition (`slr`, IRIS 5 `iris.5.glance`, interim results by `iris.5.glimpse`), speech captions (`asr`), avatar (`slg`) |
| data channel `sign-speak-events` | `slr.start` / `slr.stop`, `slr.transcript.delta/done`, `asr.transcript.*`, `slg.render`, `asr.mute` |
| `POST /audio/speech` | Speak the signer's English out loud |
| `POST /sign/translations` | "Record clip" mode (works even if live mode is busy) |
| `POST /feedback` | 👍 / Fix buttons send ratings and corrections |

## Run it on your computer

1. Register at https://www.sign-speak.com/hackathon, then log in at https://client.sign-speak.com and create a **secret key** (`s8k_sk_...`).
2. In this folder:
   ```
   pip install -r requirements.txt
   copy .env.example .env
   ```
   Open `.env` and paste your key after `SIGN_SPEAK_API_KEY=`.
3. Start it: `python main.py` (or press Shift+F10 in PyCharm).
4. Open **http://localhost:5000** in Chrome or Edge.

### Using it
1. **Turn on camera**, then **Start live**. Wait for the badge to say **LIVE**.
2. Press **Space** (or the yellow button), sign, then press **Space** again. The English appears and is spoken.
3. The hearing person just talks. Their words appear in blue.
4. Settings (⚙️): voice, auto-detect signing, avatar, screen flash, caption size, high contrast.

## Put it online (judges need a live link until Jan 5, 2027)

The camera only works on `https://` (or localhost). Free option: **Render.com**
1. Push this folder to GitHub (the `.env` file is ignored, so your key is not uploaded).
2. On Render: New → Web Service → pick the repo.
   - Build command: `pip install -r requirements.txt`
   - Start command: `gunicorn main:app --bind 0.0.0.0:$PORT --timeout 120`
3. Add environment variable `SIGN_SPEAK_API_KEY` with your key.
