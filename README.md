# MotoComm 🏍️

An offline-first **group intercom** for motorcycle riders that runs entirely on a local WiFi hotspot. One device hosts a room, everyone else joins with a 4-letter code, and every rider hears every other rider directly over WebRTC (full mesh, peer-to-peer audio). No internet, no cellular data, no accounts.

The web client is designed to be wrapped in a fullscreen Android WebView kiosk (Jetpack Compose) for standalone use — planned as a separate native shell.

## 📐 Architecture Overview

* **Rooms & Signaling:** A local Node.js server (Express + Socket.io) tracks rooms (code, host, lock state, members) and **relays WebRTC signaling point-to-point** — offers/answers/ICE candidates only ever travel between two members of the same room. The server never stores audio; it only passes it along when two phones can't link up (see below).
* **Audio Pipeline:** Web Audio API mixes your microphone and local music into separate streams; each live rider's stream is sent directly to every other live rider (full mesh). When two phones can't reach each other directly — common when one of them *is* the hotspot — the server relays their encrypted audio over UDP (built-in TURN relay on the same port number, 3000). If no link comes up within 3 seconds, or a link drops, that pair's audio travels as plain PCM (voice 24 kHz, music full range, mono) over the page's own HTTPS connection through the server, and WebRTC keeps retrying in the background. Standby riders can still listen. **Bluetooth mic:** a connected headset's mic is used automatically, also when it connects or drops mid-ride, and the voice card has a mic chooser. **Auto-duck:** while a voice analyser detects speech (remote voice streams + your own post-gain mic), every music gain — yours and each rider's — ramps down to a level you set, recovering ~1.5 s after silence. Each rider's phone lowers only what that rider hears, never what the others get.
* **Screen-off resilience:** A live intercom is declared to Android via the **MediaSession API**, so Chrome keeps the tab running with the screen off and pins a notification (mute from it without unlocking). If a socket still dies (tunnel, OS kill), the server **holds the rider's seat for 2 minutes** and re-binds it on return (`room:rejoin` + secret token) — peer connections survive untouched and the audio never drops. Past the grace window the rider rejoins as a fresh member and the mesh rebuilds itself.
* **Refresh resilience:** An accidental refresh no longer dumps you in the lobby — the seat secret rides in `sessionStorage` (tab-scoped, wiped on leave/kick/room-end) and the client silently re-binds on load, muted or live as before (the browser may want one tap on the screen first). The URL mirrors the room as `?room=CODE`, so a shared link pre-fills the join form, and the code chip's 📋 button copies that one-tap invite link.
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

Riders can pocket the phone (screen off, gloves on) and stay in the intercom. Phones only keep a page running in the background while it plays audio, so MotoComm makes sure it always does:

* **Keep-alive sound** — while you're in a room, live or on standby, the page loops a hum too low and quiet to hear.
* **MediaSession notification** — while you're in a room, the app pins an Android notification (`MotoComm — Room XXXX`) with **mute/unmute buttons**, giving the browser an audio-focus reason to stay alive and you a way to mute without unlocking the phone.
* **Seat rebind rejoin** — if the socket still drops (tunnel, aggressive battery saver), the server holds your seat for **2 minutes** and your client silently re-binds to it on reconnect. Nobody else hears a gap; peer connections survive.
* **Dead-connection check** — every 10 s, and as soon as you return to the page, it checks that the server still answers and reconnects if not.
* **Wake-up recovery** — when the screen comes back on, the client resumes a suspended AudioContext, retries autoplay-blocked audio, and reconnects immediately instead of waiting out the backoff.

To make it reliable on the **host phone (Termux)**:

```bash
node server.js          # runs termux-wake-lock for you; Ctrl+C releases it
```

1. Android **Settings → Apps → Termux → Battery → Unrestricted** — without this, Doze can still suspend the server.
2. Keep the phone on the charger during the ride.
3. Aggressive OEM battery managers (Samsung/Xiaomi "sleeping apps") may need Termux *and* Chrome exempted too.

> **iPhone:** use a normal Safari tab, not a Home Screen icon, which [loses the mic in the background](https://bugs.webkit.org/show_bug.cgi?id=239602). MotoComm stops the iPhone from locking by itself while you're in a room. Whether the mic keeps working after you lock it yourself depends on the iOS version, so test it before a ride.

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
