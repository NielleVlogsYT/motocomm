# Product

<!-- impeccable:product-schema 1 -->

## Platform

web (PWA) and native Android

## Users

Motorcycle riders on a group ride (2–6 bikes). Primary user: a rider with a phone mounted on the handlebars, wearing gloves and a helmet, on a group WiFi hotspot. Secondary: the ride host who creates the room and manages riders. Owner/operator: the developer, who may run the Node server on a PC or Termux (Android).

## Product Purpose

MotoComm is a group intercom + music player. Riders join a room by short code, online or on the same WiFi hotspot; the Node.js server relays WebRTC signaling only — voice audio is a peer-to-peer mesh. Success: riders talk and listen to music with zero internet, and the intercom survives screen-off, reconnects, and server moves.

## Positioning

It works with or without internet: the same server runs online for riders on mobile data, or inside the Android app on a hotspot where there is no signal. Riders log in once and join with a code only, never a link or address.

## Operating Context

- Phone mounted on handlebars/mirror stem; read at arm's length in direct sunlight, often at a single glance while stopped
- Gloves on: taps must be large and forgiving; no fine gestures, no long presses
- Wind/engine noise: state must be readable without hearing; high contrast
- Screen-off rides (Android Chrome + MediaSession); hotspot with no internet
- Host may run the server from Termux on a phone or a laptop in a backpack

## Capabilities and Constraints

- Home screen: night ride film (black and green), welcome, accounts (email or Google, Firebase), profile with name, photo and motorcycle
- Choice of connection: hotspot, router (room on an Android phone, 4-char code) or mobile data (online server, 6-char code)
- Create/join rooms by code, up to 6 riders, full mesh voice
- GO LIVE voice toggle, mute, mic gain, own music level, per-rider listener music volume, auto-duck music for voices (toggle + depth)
- GPS speedometer (KM/H), local music player (track/folder load, playlist, MediaSession)
- Host: lock room, kick rider (confirm modal), end for all (confirm modal)
- Screen-off resilience: rejoin tokens hold seats ~120 s; Android MediaSession notification
- Confirmed constraints: able to run without internet (no CDN; fonts/icons bundled), HTTPS with self-signed certs, PWA-lite service worker (CACHE_VERSION must bump whenever CSS/HTML changes), dark UI for glare, PWA manifest theme color must stay in sync with the UI

## Brand Commitments

- Name: MotoComm ("Moto" + "Comm")
- 4-letter room code shown large, uppercase, tabular
- Icons: Phosphor (bundled woff2) — bundled icon font required, set itself replaceable
- Owner's global standards (binding): WCAG AA min / AAA aim on body text, 48px+ touch targets, never color-only states, no AI-slop aesthetics (no purple-blue gradients, no stock SaaS hero, cards on a real grid)
- The previous glassmorphism look is REPLACED by this redesign per owner decision; its look is evidence and anti-reference, not a constraint

## Evidence on Hand

- Repo: `C:\Users\Doba\Desktop\projects\motocomm` (github.com/NielleVlogsYT/motocomm), v1.3.0, main == origin/main
- Working app: 34/34 socket.io smoke tests (`npm test`), live HTTPS boot verified
- Bundled fonts: Poppins 400/600/800, Phosphor regular (`public/fonts/`)
- App icons: `public/icons/icon.svg` + `icon-maskable.svg` (broadcast-waves mark, green #1db954)

## Product Principles

1. Glance beats tap: live state readable at arm's length in sunlight, no interaction required
2. Gloves first: every control large, forgiving, reachable one-handed
3. Hotspot rides keep working: nothing may require internet when the server runs on a hotspot
4. Graceful under failure: disconnects, screen-off, power drops never corrupt state or strand riders
5. Honest states: live/standby/muted/locked always shown with more than color alone

## Accessibility & Inclusion

WCAG 2.1 AA minimum; AAA contrast aim on body text; assume visually impaired and older riders; large type; focus-visible rings; aria-live status; never color alone.
