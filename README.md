# MotoComm 🏍️

An offline-first **group intercom** for motorcycle riders that runs entirely on a local WiFi hotspot. One device hosts a room, everyone else joins with a 4-letter code, and every rider hears every other rider directly over WebRTC (full mesh, peer-to-peer audio). No internet, no cellular data, no accounts.

The web client is designed to be wrapped in a fullscreen Android WebView kiosk (Jetpack Compose) for standalone use — planned as a separate native shell.

## 📐 Architecture Overview

* **Rooms & Signaling:** A local Node.js server (Express + Socket.io) tracks rooms (code, host, lock state, members) and **relays WebRTC signaling point-to-point** — offers/answers/ICE candidates only ever travel between two members of the same room. The server never touches audio.
* **Audio Pipeline:** Web Audio API mixes your microphone and local music into one stream; each live rider's stream is sent directly to every other live rider (full mesh, `iceServers: []` — host candidates suffice on a shared hotspot). Standby riders can still listen.
* **Frontend:** Single-page client (`index.html`) with a lobby (create/join) and an in-room bento dashboard: voice button, rider list with host controls, GPS speedometer, and a local music player. Poppins + Phosphor are bundled locally in `public/fonts/` so the UI renders fully offline.

## 🎛️ How a ride works

1. Host: open `https://<server-ip>:3000` → **Create room** → share the 4-letter code (shown top-left, tap 📋 to copy).
2. Riders: connect to the same hotspot → open the same address → **Join room** → enter the code.
3. Everyone taps **GO LIVE** to talk. **Mute mic** silences only your outgoing voice; **GO STANDBY** drops you out of the voice mesh entirely (standby riders still hear everyone who is live).
4. Host powers: **Lock room** (no new joins), **remove a rider** (✕ on the rider row), **End for all**.
5. If the host's browser dies mid-ride, the longest-standing remaining rider is **automatically promoted to host** — the ride continues.

**Limits:** max 6 riders per room; a room closes when its last member leaves.

## 📂 Repository Structure

```
├── index.html           # Lobby + room UI, WebRTC mesh, music, speedometer
├── server.js            # Room-tracked signaling relay (Termux/PC backend)
├── generate-certs.js    # Self-signed SSL certificate generator (pure JS)
├── public/fonts/        # Poppins + Phosphor (bundled, offline)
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
npm test          # 17 smoke tests: rooms, relay, host powers, promotion, teardown
```
