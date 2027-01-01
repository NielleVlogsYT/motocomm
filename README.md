# MotoComm 🏍️

An offline-first **group intercom** for motorcycle riders that runs entirely on a local WiFi hotspot. One device hosts a room, everyone else joins with a 4-letter code, and every rider hears every other rider directly over WebRTC (full mesh, peer-to-peer audio). No internet, no cellular data, no accounts.

The web client is designed to be wrapped in a fullscreen Android WebView kiosk (Jetpack Compose) for standalone use — planned as a separate native shell.

## 📐 Architecture Overview

* **Rooms & Signaling:** A local Node.js server (Express + Socket.io) tracks rooms (code, host, lock state, members) and **relays WebRTC signaling point-to-point** — offers/answers/ICE candidates only ever travel between two members of the same room. The server never stores audio; it only passes it along when two phones can't link up (see below).
* **Audio Pipeline:** Web Audio API mixes your microphone and local music into separate streams; each live rider's stream is sent directly to every other live rider (full mesh). When two phones can't reach each other directly — common when one of them *is* the hotspot — the server relays their encrypted audio over UDP (built-in TURN relay on the same port number, 3000). If no link comes up within 6 seconds, that pair's audio travels as plain PCM over the page's own HTTPS connection through the server, and WebRTC keeps retrying in the background. Standby riders can still listen. **Feedback guard:** when two phones on loudspeaker start to howl, the mic closes for 2–16 s and the status line says so. **Bluetooth mic:** a connected headset's mic is used automatically, also when it connects or drops mid-ride, and the voice card has a mic chooser. **Auto-duck:** while a voice analyser detects speech (remote voice streams + your own post-gain mic), every music gain — yours and each rider's — ramps down to a level you set, recovering ~1.5 s after silence; on iOS it falls back to ducking while any rider is live (remote-stream analysis is unreliable there).
* **Screen-off resilience:** A live intercom is declared to Android via the **MediaSession API**, so Chrome keeps the tab running with the screen off and pins a notification (mute from it without unlocking). If a socket still dies (tunnel, OS kill), the server **holds the rider's seat for 2 minutes** and re-binds it on return (`room:rejoin` + secret token) — peer connections survive untouched and the audio never drops. Past the grace window the rider rejoins as a fresh member and the mesh rebuilds itself.
* **Refresh resilience:** An accidental refresh no longer dumps you in the lobby — the seat secret rides in `sessionStorage` (tab-scoped, wiped on leave/kick/room-end) and the client silently re-binds on load, landing on standby with one tap to GO LIVE. The URL mirrors the room as `?room=CODE`, so a shared link pre-fills the join form, and the code chip's 📋 button copies that one-tap invite link.
* **QR invites:** While you're the only rider, the Riders card shows a **scan-to-join QR** encoding the invite link (`…/?room=XXXX`) — a rider's camera lands on the pre-filled lobby, one typed name away from joining. It disappears the moment someone joins and stays reachable anytime via **Show invite QR** (also in a pinch for riders sharing with the next arrival). QR rendering is a vendored single-file encoder (`public/js/qrcode.js`, MIT) so it works fully offline.
* **Frontend:** Single-page client (`index.html`) with a lobby (create/join) and an in-room bento dashboard: voice button, rider list with host controls, GPS speedometer, and a local music player. Poppins + Phosphor are bundled locally in `public/fonts/` so the UI renders fully offline.

## 🎛️ How a ride works

1. Host: open `https://<server-ip>:3000` → **Create room** → share the code: hold up the **scan-to-join QR** (shown automatically while the room is empty, or tap **Show invite QR**), tap 📋 to copy a one-tap invite link (`…/?room=XXXX`), or read the 4 letters aloud.
2. Riders: connect to the same hotspot → scan the QR (or open the same address / the invite link, which pre-fills the code) → type your name → **Join room**.
3. Everyone taps **GO LIVE** to talk. **Mute mic** silences only your outgoing voice; **GO STANDBY** drops you out of the voice mesh entirely (standby riders still hear everyone who is live). In the music card, **Auto-duck music for voices** (on by default) dips your music while anyone talks — the slider underneath sets how low it goes.
4. Host powers: **Lock room** (no new joins), **remove a rider** (✕ on the rider row), **End for all**.
5. If the host's browser dies mid-ride, the longest-standing remaining rider is **automatically promoted to host** — the ride continues (promotion waits out the 2-minute rejoin grace window first, so a screen-off host who comes back stays host).

**Limits:** max 6 riders per room; a room closes when its last member leaves.

## 🔋 Keeping the ride alive with the screen off

Riders can pocket the phone (screen off, gloves on) and stay in the intercom. Android Chrome keeps a live WebRTC tab running in the background, and MotoComm reinforces that:

* **MediaSession notification** — while live, the app pins an Android notification (`MotoComm — Room XXXX`) with **mute/unmute buttons**, giving the browser an audio-focus reason to stay alive and you a way to mute without unlocking the phone.
* **Seat rebind rejoin** — if the socket still drops (tunnel, aggressive battery saver), the server holds your seat for **2 minutes** and your client silently re-binds to it on reconnect. Nobody else hears a gap; peer connections survive.
* **Wake-up recovery** — when the screen comes back on, the client resumes a suspended AudioContext, retries autoplay-blocked audio, and reconnects immediately instead of waiting out the backoff.

To make it reliable on the **host phone (Termux)**:

```bash
termux-wake-lock        # keep the CPU running with the screen off
node server.js
```

1. Run `termux-wake-lock` **before** starting the server (the startup banner reminds you). Release later with `termux-wake-unlock`.
2. Android **Settings → Apps → Termux → Battery → Unrestricted** — without this, Doze can still suspend the server.
3. Keep the phone on the charger during the ride.
4. Aggressive OEM battery managers (Samsung/Xiaomi "sleeping apps") may need Termux *and* Chrome exempted too.

> iOS Safari cannot keep WebRTC alive with the screen off in a browser — that needs the planned Android WebView kiosk wrapper (or an iPhone that stays awake on a mount).

## 📂 Repository Structure

```
├── index.html           # Lobby + room UI, WebRTC mesh, music, speedometer
├── server.js            # Room-tracked signaling relay (Termux/PC backend)
├── turn-relay.js        # Voice relay (TURN) for phones with no direct path
├── generate-certs.js    # Self-signed SSL certificate generator (pure JS)
├── public/css/          # Single stylesheet (offline)
├── public/js/           # Vendored QR encoder (qrcode.js, MIT) + fallback audio worklet
├── public/fonts/        # Poppins + Phosphor (bundled, offline)
├── public/sw.js         # Service worker: app-shell precache + offline
├── test/smoke-rooms.js  # Signaling smoke test (npm test)
├── package.json
└── README.md
```

> **Note:** A fullscreen Android WebView kiosk wrapper (Jetpack Compose
> `MainActivity.kt`, hardware feature locks for GPS/Mic) is planned as a
> separate native shell around this web client. It is not part of this
> repository yet.

---

## 🛠️ System Pre-requisites & Requirements

### Host Environment (Termux/PC)
* Node.js v18+ (certificates are generated with the pure-JS `selfsigned` package — no OpenSSL binary needed)

### Mobile Client Environment
* Any modern browser (Chrome/Edge on Android recommended)
* Physical hardware access to GPS and microphone

---

## 🚀 Technical Setup & Deployment

### 1. Automated One-Line Termux Setup (Host)
Ensure the device has internet once, open **Termux**, and paste:

```bash
pkg update -y && pkg install git nodejs -y && git clone https://github.com/NielleVlogsYT/motocomm.git && cd motocomm && npm install && npm run certs && node server.js
```

To update an existing clone:

```bash
cd motocomm
git pull
npm install
```

To start the server on subsequent offline trips:

```bash
node server.js
```

### 2. First run on any machine

```bash
npm install       # express, socket.io, selfsigned
npm run certs     # generates server.key + server.crt (self-signed)
npm start         # prints the exact https://<hotspot-ip>:3000 URL
```

> The first visit on each phone shows a certificate warning (self-signed HTTPS is required for mic + GPS). Tap *Advanced → Proceed anyway* — once per device per trip.

### 3. Verify the build

```bash
npm test          # 34 smoke tests: rooms, relay, host powers, promotion, teardown, screen-off rejoin
npm run test:voice  # real audio between two Chromium pages (PC only; setup in test/voice-mesh.js)
```
