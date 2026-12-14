# Syncplay Web

**Watch together in the browser on a regular [Syncplay](https://syncplay.pl/) server. Nothing to install.**

Syncplay keeps everyone's video players in sync: when one person pauses, seeks or presses play, everyone else's player does the same. Normally everyone needs the Syncplay desktop app plus mpv/VLC/MPC-HC. Syncplay Web lets people join from Chrome instead. They pick a **local** video file, and the browser plays it and stays in sync with everyone else.

- 🧩 **Mixed rooms.** Browser users and desktop Syncplay users sit in the same rooms on the same unmodified Syncplay server.
- 💾 **Local playback.** The file never leaves your computer. The server only sees what the desktop client sends anyway: file name, size, duration, position and pause state.
- 🎞 **Real-world MKV.** H.264/HEVC/AV1/VP9 video through WebCodecs (hardware). AC3, E-AC3 (Atmos), DTS/DTS-HD core, FLAC and Opus audio through WebAssembly decoders. Chrome can't play these audio formats natively.
- 🔊 **Track selection.** Pick the audio and subtitle tracks before the video starts, and switch them on the fly. Your preferred languages are remembered.
- 💬 **Subtitles.** Embedded ASS/SSA (styled), SRT, WebVTT and PGS. External `.srt` / `.ass` / `.vtt` files can be picked together with the video or dropped onto the player.
- 🤝 **The desktop client's behaviour.** Desktop sync rules and defaults: slow down to 0.95× when ahead, rewind when more than 4 s out of sync, readiness ("play when everyone is ready"), chat, and a warning when someone has a different file.

> The UI is in Russian for now. This is an unofficial project, not affiliated with Syncplay.

## How it works

```
Browser ──wss──► nginx ──/ws──► bridge (WebSocket ↔ TCP) ──► Syncplay server :8999 ◄── desktop clients
```

Browsers can't open raw TCP sockets, so a tiny **bridge** (`bridge/`, about 100 lines of Node) gives each tab its own TCP connection to the Syncplay server. One WebSocket message is one JSON line of the Syncplay protocol. The bridge doesn't parse the protocol and only connects to one fixed server. The **client** (`web/`) speaks the Syncplay protocol itself:

| File | What |
|---|---|
| `web/src/syncplay/protocol.ts` | Port of `SyncClientProtocol`: Hello / Set / List / State / Chat, ping and latency compensation, `ignoringOnTheFly` |
| `web/src/syncplay/client.ts` | Port of the sync logic from `client.py`: slowdown, rewind, readiness, sync on pause |
| `web/src/player/player.ts` | Wrapper around [libmedia](https://github.com/zhaohappy/libmedia)'s AVPlayer: local `File` playback, tracks, seeking |

## Requirements

- **Viewers:** a recent **Chrome or Edge** on Windows, macOS or Linux. 4K HEVC needs hardware decoding (most Macs and modern PCs have it).
- **Server:** a running Syncplay server (any 1.6+/1.7 server; tested with 1.7.6), Docker, nginx and a domain with HTTPS. HTTPS is mandatory: WebCodecs and multithreaded WebAssembly only work in a secure, cross-origin-isolated page. A free name like `1-2-3-4.sslip.io` for IP `1.2.3.4` plus Let's Encrypt is enough.

## Development

Requires Node 20+ and git.

```bash
cd web
npm install
npm run libmedia      # fetches libmedia's prebuilt player + wasm decoders (not on npm) into public/libmedia
npm run dev           # http://localhost:5173 (localhost counts as a secure context)

# in another terminal: a bridge pointing at some Syncplay server
cd bridge && npm install
SYNCPLAY_HOST=your.syncplay.server SYNCPLAY_PORT=8999 node server.js   # listens on 127.0.0.1:8998
```

Vite proxies `/ws` to the bridge and sets the COOP/COEP headers.

## Deploying next to your Syncplay server

`deploy/deploy.sh` targets a Linux host where the Syncplay server already runs in Docker as a container named `syncplay` (for example [`dnomd343/syncplay`](https://hub.docker.com/r/dnomd343/syncplay)), with nginx and certbot installed.

```bash
cp deploy/local.env.example deploy/local.env   # HOST=user@server, DOMAIN=..., EXTRA_CONTAINERS=...
FIRST_TIME=1 bash deploy/deploy.sh             # first run: also issues the Let's Encrypt certificate
bash deploy/deploy.sh                          # later updates
```

It builds the client, uploads it to `/var/www/syncplay-web`, runs the bridge as the container `syncplay-web-bridge` (host network, `127.0.0.1:8998`), installs the nginx site from `deploy/nginx-syncplay-web.conf` and installs a small `sp` helper on the server:

```bash
ssh user@server sp start   # start Syncplay + web access (+ EXTRA_CONTAINERS)
ssh user@server sp stop    # stop all of them
ssh user@server sp         # status
```

Browser clients reconnect automatically when the service comes back. The bridge container is only recreated when the bridge code changes, because recreating it briefly disconnects browser viewers.

## Tests

End-to-end tests drive two real Chrome instances in one room on a real Syncplay server:

```bash
cd e2e && npm install
SP_PASSWORD=... node sync-test.cjs /path/to/video.mkv https://your.domain/   # play/seek/pause sync, track switching
SYNCPLAY_HOST=... SP_PASSWORD=... node settings-test.cjs                     # join, rename, room change, reconnect (needs `npm run dev`)
```

## Limitations

- Shared playlists aren't supported yet. A notice is shown when someone changes the playlist.
- TrueHD/MLP audio isn't supported (no decoder in libmedia); such tracks are greyed out.
- Managed rooms (`+room:password`) get no special handling.
- Chrome/Edge only for now. Firefox and Safari are untested.

## License

[Apache License 2.0](LICENSE). The sync and protocol code is ported from [Syncplay](https://github.com/syncplay/syncplay) (Apache-2.0).
The built client ships [libmedia](https://github.com/zhaohappy/libmedia) unmodified as separate files under the LGPL-3.0-or-later. See [NOTICE](NOTICE).

[Русская версия](README.ru.md)
