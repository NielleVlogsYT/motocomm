# MotoComm 🏍️

A **group intercom** for motorcycle riders. One rider creates a room, the others join with a short code, and everyone hears everyone. Riders log in once, with an email or Google, and bring their name, photo and motorcycle into the room.

There are two apps, and they can share a room:

| | Android app (`android/`) | Web app / PWA (`index.html`) |
|---|---|---|
| For | Android 8 and newer | iPhones, and anyone who doesn't want to install anything |
| Screen off or another app open | Keeps running, with a mute button in the notification | Android Chrome: usually. iPhone: may cut the microphone |
| Bluetooth headset | Chosen by the app, sound and microphone | Chosen by the web app, as far as the browser allows |

After logging in, a rider picks how the group is connected and then only needs the room's code:

| | Hotspot | Router | Mobile data |
|---|---|---|---|
| Internet needed | No | No | Yes |
| Room runs on | The Android phone that creates it | The Android phone that creates it | The online server |
| Code | 4 characters | 4 characters | 6 characters |
| Joining from Android | Type the code, the app finds the room | Type the code, the app finds the room | Type the code |
| Joining from an iPhone | Scan the QR code on the host's screen | Scan the QR code on the host's screen | Type the code |

An iPhone has to scan because a web page can't search the network for a room. When the phone that hosts a hotspot or router room leaves, the room ends for everyone.

Without internet to log in, riders can use the Android app as a guest with just a name. Hotspot rooms never ask for a login.

## 🌐 Put it online (Render, free plan)

1. Sign in at [render.com](https://render.com) with GitHub.
2. Choose **New > Blueprint** and pick this repository. `render.yaml` has all the settings.
3. Open the address Render shows, such as `https://motocomm.onrender.com`. That's the web app. Put the same address in `config.json` as `server`, so the Android app uses it too.

Good to know:

* The free plan sleeps after 15 minutes without traffic. The first rider then waits about a minute.
* Voice goes directly between phones when it can. Some mobile networks block that, and then it goes through the server, which counts against the plan's traffic: about 170 MB an hour per listener while someone talks. To avoid it, set `TURN_URL`, `TURN_USERNAME` and `TURN_PASSWORD` to a TURN service. Anyone who opens the site can read these, so use ones made for this.
* Music shared from the Android app always goes through the server, also about 170 MB an hour per listener.
* Any host that runs Node.js and handles HTTPS works: start `node server.js` with `ONLINE=1`.

## 👤 Accounts (Firebase, free plan)

Logins and profiles live in your own Firebase project. Until `config.json` has one, riders are guests.

1. In the [Firebase console](https://console.firebase.google.com), create a project.
2. **Authentication > Sign-in method**: turn on **Email/Password** and **Google**.
3. **Firestore**: create a database in production mode, and publish the contents of `firestore.rules` in its **Rules** tab. Each rider can then only read and change their own profile.
4. **Project settings > Your apps**: add a web app, and an Android app with package `com.motocomm.app` and the SHA-1 of your signing key (`keytool -list -v -keystore motocomm.keystore`).
5. In [Google Cloud > Clients](https://console.cloud.google.com/auth/clients), open the web client and add your online address under **Authorized JavaScript origins**.
6. Fill in `config.json`: `apiKey` and `projectId` from the web app's `firebaseConfig`, and the web client's ID as `googleClientId`. All of these are public values.

## 📱 Android app

Download `motocomm.apk` from [Releases](https://github.com/NielleVlogsYT/motocomm/releases/latest) on the phone and open it. Android asks once to allow installs from the browser.

Every push to `main` that passes the tests publishes a new one. Android only installs an update over an app signed with the same key, so set a key once, or each update needs an uninstall first:

```bash
keytool -genkeypair -keystore motocomm.keystore -alias motocomm -keyalg RSA -keysize 4096 -validity 10000 -dname CN=MotoComm
base64 -w0 motocomm.keystore
```

Save the long text as the repository secret `ANDROID_KEYSTORE` and the password as `ANDROID_KEYSTORE_PASSWORD` (Settings > Secrets and variables > Actions). Keep the file and password somewhere safe: without them, the app can't be updated.

To build it yourself (needs Node.js too): `cd android && ./gradlew assembleDebug`. The app carries `server.js` and the web app, and runs them on [nodejs-mobile](https://github.com/nodejs-mobile/nodejs-mobile) (Node.js 18) when it hosts a room.

## 📐 Architecture Overview

This describes the server and the web app. The Android app speaks the same protocol (`android/app/src/main/java/com/motocomm/app/Intercom.kt`).

* **Rooms & Signaling:** A local Node.js server (Express + Socket.io) tracks rooms (code, host, lock state, members) and **relays WebRTC signaling point-to-point** — offers/answers/ICE candidates only ever travel between two members of the same room. The server never stores audio; it only passes it along when two phones can't link up (see below).
* **Audio Pipeline:** Web Audio API mixes your microphone and local music into separate streams; each live rider's stream is sent directly to every other live rider (full mesh). When two phones can't reach each other directly — common when one of them *is* the hotspot — the server relays their encrypted audio over UDP (built-in TURN relay on the same port number, 3000). If no link comes up within 3 seconds, or a link drops, that pair's audio travels as plain PCM (voice 24 kHz, music full range, mono) over the page's own HTTPS connection through the server, and WebRTC keeps retrying in the background. Standby riders can still listen. **Bluetooth mic:** a connected headset's mic is used automatically, also when it connects or drops mid-ride, and the voice card has a mic chooser. **Auto-duck:** while a voice analyser detects speech (remote voice streams + your own post-gain mic), every music gain — yours and each rider's — ramps down to a level you set, recovering ~1.5 s after silence. Each rider's phone lowers only what that rider hears, never what the others get.
* **Screen-off resilience:** A live intercom is declared to Android via the **MediaSession API**, so Chrome keeps the tab running with the screen off and pins a notification (mute from it without unlocking). If a socket still dies (tunnel, OS kill), the server **holds the rider's seat for 2 minutes** and re-binds it on return (`room:rejoin` + secret token) — peer connections survive untouched and the audio never drops. Past the grace window the rider rejoins as a fresh member and the mesh rebuilds itself.
* **Refresh resilience:** An accidental refresh no longer dumps you in the lobby — the seat secret rides in `sessionStorage` (tab-scoped, wiped on leave/kick/room-end) and the client silently re-binds on load, muted or live as before (the browser may want one tap on the screen first). The URL mirrors the room as `?room=CODE`, so a shared link pre-fills the join form, and the code chip's 📋 button copies that one-tap invite link.
* **QR invites:** While you're the only rider, the Riders card shows a **scan-to-join QR** encoding the invite link (`…/?room=XXXX`) — a rider's camera lands on the pre-filled lobby, one typed name away from joining. It disappears the moment someone joins and stays reachable anytime via **Show invite QR** (also in a pinch for riders sharing with the next arrival). QR rendering is a vendored single-file encoder (`public/js/qrcode.js`, MIT) so it works fully offline.
* **Frontend:** Single-page client (`index.html`) with a lobby (create/join) and an in-room bento dashboard: voice button, rider list with host controls, GPS speedometer, and a local music player. Poppins + Phosphor are bundled locally in `public/fonts/` so the UI renders fully offline.

## 🎛️ How a ride works

1. Host: pick **Hotspot**, **Router** or **Mobile data** → **Create room** → read the code aloud, or show the QR code.
2. Riders: pick the same connection → type the code → **Join room**. On an iPhone without internet: connect to the hotspot, scan the QR code, type your name → **Join room**.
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
├── server.js            # Rooms, signaling and fallback audio (web host, Termux or PC)
├── render.yaml          # Settings for running it online on Render
├── config.json          # Online address and Firebase project (public values)
├── accounts.js          # Checks logins on the online server
├── firestore.rules      # Who may read and change profiles
├── find-room.js         # Lets the Android app find a room by its code
├── android/             # Native Android app (Kotlin, Jetpack Compose)
├── turn-relay.js        # Voice relay (TURN) for phones with no direct path
├── generate-certs.js    # Self-signed SSL certificate generator (pure JS)
├── public/css/          # Single stylesheet (offline)
├── public/js/           # Accounts, vendored QR encoder (qrcode.js, MIT), fallback audio worklet
├── public/media/        # The night ride film on the home screen
├── public/fonts/        # Poppins + Phosphor (bundled, offline)
├── public/sw.js         # Service worker: app-shell precache + offline
├── test/smoke-rooms.js  # Signaling smoke test (npm test)
├── package.json
└── README.md
```

---

## 🛠️ System Pre-requisites & Requirements

### Host Environment (Termux/PC)
* Node.js v18+ (certificates are generated with the pure-JS `selfsigned` package — no OpenSSL binary needed)

### Mobile Client Environment
* Any modern browser (Chrome/Edge on Android recommended)
* Physical hardware access to GPS and microphone

---

## 🚀 Technical Setup & Deployment

The Android app hosts rooms by itself. A server in Termux or on a PC still works, and the app finds its rooms by code too.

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
npm test          # rooms, relay, host powers, promotion, teardown, screen-off rejoin, online mode
npm run test:voice  # real audio between two Chromium pages (PC only; setup in test/voice-mesh.js)
node test/home.js  # the home screen with accounts, in Chromium
npm run test:android  # the Android app and a web rider in one room (setup in test/android.js)
```
