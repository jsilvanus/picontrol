# picontrol

Ecosystem UI housing and CLI for the Pi stack: `pigateway`, `pimatrix`, `pitube`, `pitally`, `pivoice`, and `piprogram`.

Provides **UI**, **CLI**, and **control plane access** for all church broadcast operations.

---

## Architecture & Responsibilities

```
                      ┌──────────────────────────────────────┐
                      │    picontrol (Browser UI & CLI)      │
                      └──────────────────┬───────────────────┘
                                         │ HTTP REST & SSE
                                         ▼
                             ┌───────────────────────┐
                             │       pigateway       │
                             └───────────┬───────────┘
               ┌─────────────┬───────────┼───────────┬─────────────┐
               ▼             ▼           ▼           ▼             ▼
          [ pitube ]   [ pitally ]  [ pivoice ] [ pimatrix ]  [ ATEM / Cam ]
           YouTube       Tally       Audio &      Video &       Hardware
          Broadcasts    Lights      Captions     Routing       Switching
```

---

## 1. Browser UI (`ui/`)

Responsive Material Design / Tailwind UI built for phones, tablets, and booth touchscreens.

### Bottom Navigation Bar & Overflow (`...`)
The bottom navigation bar presents primary tabs:
- **Outputs**: Pi 1 (`hdmi 0`) & Pi 2 (`hdmi 1`) hardware outputs, crop/effects, and tactile switching.
- **Video**: Double/single camera feeds, parameter matrix, PTZ directional controls, optical zoom, preset bank, and **operator tally cue buttons**.
- **YouTube (`pitube`)**: Live broadcast selector, ad-hoc broadcast creation modal (`+ Uusi lähetys`), 16:9 confidence monitor iframe preview (`~30s delay`, muted for sound booth hygiene, with `[CC]` caption check), stream health, and **[ Aloita lähetys / Go Live ]** / **[ Lopeta lähetys / End ]** controls.
- **Tally (`pitally`)**: 8-unit Tally-Ma wireless monitor strip, live PGM (Red) / PRV (Green) / OFF state toggles, talent `[ CALL ]` (flash 3x white), `[ HOLD ]`, `[ Brightness ]`, 9-LED cycle test, and **PTZ Camera Director Cues** (`Pan Left`, `Pan Right`, `Zoom In`, `Zoom Out`, `Cue Operator`).
- **Voice (`pivoice`)**: Microphone capture status, voice activity detection, live transcription feed from the Auditor hub, and modes (Auditor, Radio, Relay, YouTube).
- **Audio (`pisound`)** (Sound tab, in the `...` overflow): the **Mikseri** page (channel faders, master outputs, write gate) and the **DSP** page: a searchable object → group → parameter tree from the catalog (`/api/v1/dsp/catalog?q=`), live values with unit and a stale badge, per-row visible and subscribe toggles (operators), editable toggles (admin role only), **Lue nyt** per object (sweep, then status polling of that job), meters that are painted only while the page is open (from the SSE `dsp_value` stream, no polling), and the drift summary (`/api/v1/dsp/drift`). Value edits go only through the proposal and confirm dialogs (PA changes keep the double confirmation).
- **More (`...`) Overflow Button**: Tapping `...` opens a bottom sheet with the remaining destinations:
  - **Web Radio**: Icecast2 relay client status, transmission start/stop, and HTML5 audio confidence preview player.
  - **Matrix Inputs**: Atlona 4x4 hardware video switcher routing and safety lock.
  - **PiPGM Renderer**: operates the three piprogram feeds through the gateway (`/api/v1/pipgm/*`): feed cards with Next/Back/Pause/fade and a Kill audio button that is always visible, a **Publish** row on the Operate view with one on/off button per feed (publishing of PiPGM1-3 to MediaMTX, piprogram `PUT /api/v1/pipgm/publish {feeds:{PiPGM2:true}}`; only that feed is started or stopped, all off by default, "Set address" fills in the local MediaMTX when none is stored), a feed focus view with the current picture, coming-up thumbnails and a draft playlist editor (drag to reorder, Apply), saved playlists (save, load, import, export, generate for a date), a library view and monitor tiles. The library is typed (sound, tts, hymn, song, image, video, slides, canva, custom): type chips with counts, a text search, used-from/to date filters (presets, no-date), sorting and paging are answered by piprogram; **Add content** at the top of the library is the one place for adding: record a sound (MediaRecorder, needs https, falls back to a message on plain http) or choose or drop files (sound, PowerPoint, PDF, image, video; several at a time, the kind is detected), or add a YouTube link or a hymn. Previews play on the device only. Slides become pictures on the Pi after the upload, and the card says when they are being made, failed, or the converter is missing. A card shows who added the item when Tunnus gives the name (nothing is stored). The **Usage** view is the log of what the feeds showed and played, for one item (Usage on its card) or all, filtered by text, type, feed and days, by time or by item; an **active folder** (items whose use date covers the day plus hand-picked ones, with reason badges) can become a saved playlist. The views have their own addresses: `/content`, `/monitor`, `/library`, `/usage` (`/pipgm` opens `/content`). Delete and Clear picked are LAN-only and hidden on the relay. Hidden unless the `piprogram` module is enabled (`VITE_PICONTROL_MODULES` at build, or `localStorage["picontrol.modules"]`). Writes that the relay listener refuses show a banner. Checked only against a mock API in headless Chromium; plan in `docs/piprogram-control-plan.md`.
  - **Rules** (module `rules`): pigateway event rules: state per rule, enable/disable, pause for 15 min to 2 h or until end of day, a replay dry run, and the audit log. Read-only apart from those toggles. See [docs/rules-panel.md](docs/rules-panel.md).
  - **Multiview**: Direct link to the standalone multiview monitoring grid.

### Running & Building the UI
```sh
pnpm run dev:ui     # Starts Vite development server at http://localhost:5173
pnpm run build:ui   # Typechecks and builds production bundle in ui/dist
```

---

## 2. picontrol CLI (`bin/picontrol.mjs`)

Command-line interface to monitor and control the entire Pi stack via `pigateway`.

### Global Options
- `--gateway <url>`: Gateway URL (default `http://127.0.0.1:3000` or `PIGATEWAY_URL`)
- `--youtube <url>`: pitube URL (default `http://127.0.0.1:3500` or `PITUBE_URL`)
- `--tally <url>`: pitally URL (default `http://127.0.0.1:3107` or `PITALLY_URL`)
- `--api-key <key>`: Gateway API authorization token (`PIGATEWAY_API_KEY`)
- `--json`: Output raw JSON for scripts and agents

### Commands

#### Overall Status
```sh
picontrol status
picontrol --json status
```

#### YouTube & Broadcasts (pitube)
```sh
picontrol youtube status                                  # Ingest health, state, and caption counts
picontrol youtube list                                    # List upcoming scheduled broadcasts
picontrol youtube select <broadcastId|auto>               # Select active broadcast
picontrol youtube create --title "Messu 1.11.2026"        # Create ad-hoc broadcast
picontrol youtube start                                   # Transition broadcast to LIVE
picontrol youtube stop                                    # Transition broadcast to COMPLETE
```

#### Tally Lights & Director Cues (pitally)
```sh
picontrol tally list                                      # List all lights and states
picontrol tally set tally01 pgm                           # Set solid Program (Red)
picontrol tally set 1 prv                                 # Set solid Preview (Green)
picontrol tally cue 1 pan-left                            # Cue camera operator to pan left
picontrol tally cue 1 zoom-in                             # Cue camera operator to zoom in
picontrol tally cue 1 operator-call                       # Flash rear operator LEDs 1 & 9
picontrol tally call tally01                              # Flash talent call (white 3x)
picontrol tally hold tally01 1                            # Enable HOLDDATA
picontrol tally brightness tally01 high                   # Set brightness (low/medium/high)
picontrol tally cycle 1                                   # Run 9-LED cycle diagnostic test
```

#### Voice & Audio (pivoice)
```sh
picontrol voice status                                    # Voice detection & capture state
picontrol voice capture start                             # Start ALSA audio capture
picontrol voice capture stop                              # Stop audio capture
```

#### Web Radio Relay
```sh
picontrol radio status                                    # Relay lifecycle and listeners
picontrol radio start                                     # Start streaming to web radio
picontrol radio stop                                      # Stop web radio stream
```

#### ATEM Switcher & Hardware
```sh
picontrol atem status                                     # ATEM connection & preview/program inputs
picontrol atem preview 2                                  # Set preview to input 2
picontrol atem cut                                        # Trigger CUT transition
picontrol atem auto                                       # Trigger AUTO transition
picontrol atem ftb                                        # Fade to black
```

#### Atlona Video Matrix
```sh
picontrol matrix status                                   # Route mapping
picontrol matrix route 1 2                                # Route input 1 to output 2
```

#### Cameras & PTZ
```sh
picontrol camera list                                     # List cameras & connection status
picontrol camera move cam1 left                           # Move camera
picontrol camera zoom cam1 in                             # Zoom camera
picontrol camera preset cam1 3                            # Recall preset 3
picontrol camera preset cam1 3 --save                     # Save current position to preset 3
```

---

## 3. Production Deployment (Nginx & Reverse Proxy)

In production, `picontrol` is deployed as a **static build** served directly by **Nginx** at the church domain (e.g. `keskuskirkko.riihimaenseurakunta.fi`).

### Architecture Highlights
- **Static Assets**: Nginx serves the pre-compiled UI (`ui/dist`) directly with aggressive asset caching.
- **Local Domain & Router Split-DNS**: The local church router overrides DNS so all devices on the LAN resolve `keskuskirkko.riihimaenseurakunta.fi` directly to the local Pi's IP address. The Pi is also configured locally in `/etc/hosts` to answer to that domain name.
- **Reverse Proxy Routing**:
  - `/api/...` & `/multiview`: Proxied to `pigateway` (`http://127.0.0.1:3000`) with unbuffered SSE support for `/api/v1/events`.
  - `/mcp`: Proxied to `picontrol-mcp` (`http://127.0.0.1:3600`) for AI agent tool execution and OAuth/PAT headers.
  - `/canva` (or dedicated port `:8443`): Proxied to `canva-pieco-app` (`http://127.0.0.1:3103`) for slide generation.

- **Authentication & Rights**:
  - **Operator Fail-Safe**: Physical sound booth console / LAN subnet is guaranteed full operator rights (`*:write`) to ensure an operator is never locked out during a service.
  - **User-Based Remote Control**: Multi-user and remote access uses individual **Username & Password** authentication with granular, user-level rights (`extraGrants` / `extraDenies`). See **[docs/authentication-and-permissions.md](docs/authentication-and-permissions.md)**.

Detailed setup instructions and systemd service templates are in **[docs/deployment.md](docs/deployment.md)**.  
Reference Nginx configuration: **[deploy/nginx/picontrol.conf](deploy/nginx/picontrol.conf)**.

---

## 4. Testing & Building Everything

```sh
pnpm test         # Runs unit and integration test suite
pnpm run build    # Compiles CLI TypeScript and UI bundle
```

---

## Pi Ecosystem Integration & Status Updates

This project is an integral component of the [Pi Production Ecosystem](file:///d:/piecosystem).

> [!IMPORTANT]
> Any changes to this repository's architectural role, API routes, communication protocols, exposed ports, dependencies, or runtime status **must be documented in the central `piecosystem` coordination repository** (`docs/projects-catalog.md` and `docs/inter-service-matrix.md`).
> Always verify cross-system health with `npm run status` in `D:\piecosystem`.


## Outside the LAN

`ui/.env.production` sets `VITE_RELAY_URL` (the public relay, `https://kehitys.riihimaenseurakunta.fi/picontrol`). The UI first probes the LAN backend on its own origin; a 403 or no answer (nginx allows `/api` and `/ui/api` only from the LAN) switches it to the relay, which asks for the PIN (24 h sliding session). The relay's `PIGATEWAY_UI_CORS_ORIGINS` must list the UI origin. Rebuild the UI (`pnpm run build:ui`) and copy `ui/dist` to the web root for the change to take effect.
