# Rundown module in picontrol + designer access through pigateway (plan only)

Date: 2026-12-10. Requested by Juha. Plan only: no code, no PRs beyond this doc.
Checked: jsilvanus/picontrol, jsilvanus/pigateway, jsilvanus/pirundown-designer (main, fetched 2026-12-10).
No IPs, secrets or network map here (pi* repos and this plan are public-safe).

## 1. What exists today

| Piece | State |
|---|---|
| picontrol UI (`ui/src`) | No rundown tab. Tabs: status, sound, tally, radio, timer, youtube, voice, pipgm (hymn/slide), composite, renderer, multiview. |
| picontrol CLI (`src/cli`) | Has `picontrol rundown ...` (status, next, prev, reset, fire, cues, storage). `client.ts` reads `PIRUNDOWN_URL` (default `127.0.0.1:3400`, the old pirundown) and falls back to `pigateway /api/v1/rundown`. |
| pigateway | Already has `/api/v1/rundown/*` (pirundown proxy, `src/rundown/`) and `/api/v1/designer/*` (proxy to pirundown-designer, `src/designer/`, mounted on the main :3000 API). Config: `PIGATEWAY_PIRUNDOWN_API_URL`, `PIGATEWAY_PIRUNDOWN_DESIGNER_API_URL`. |
| pigateway UI listeners | `ui-listener.ts` route table already maps `/api/v1/designer/*` and `/api/v1/rundown*` to module `pirundown`. Auth: PIN adapter, or Tunnus wrapper (`withOidcAuth`, Bearer or `POST /ui/api/login {token}`). Relay listener 3012 is the VPS path. |
| pirundown-designer | Own web editor + JSON API on :3610 (Pi, user systemd). **No auth of its own**; CORS `origin: true`. Agent column and "Copy for AI" handoff in PR #3 (open). |

So the gateway proxy already exists. What is missing is (a) a Tunnus-only rule for designer routes, (b) a picontrol UI tab, and (c) the CLI still pointing at the old :3400.

## 2. Goals (from Juha)

1. picontrol gets a rundown module, with a link to the designer.
2. pigateway passes designer traffic through, **only with a Tunnus OIDC login**.
3. Plan only.

## 3. Proposed design

### 3a. pigateway: Tunnus-only designer access
- Keep designer routes on the gateway. Never expose pirundown-designer :3610 directly (no auth, CORS open).
- New gate: designer routes (`/api/v1/designer/*`, plus any designer UI static path) require a **Tunnus-authenticated** session or Bearer token with a rights group (e.g. `parish/riihimaki/pirundown` or reuse `picontrol-operator`; name to confirm). A PIN session gets 403 `TUNNUS_REQUIRED` for designer routes, even on LAN.
- Implement as a per-route `requireTunnus` check in `ui-listener.ts` (the auth result already carries `user` from OIDC), plus the same check on the main :3000 designer routes (API key is not enough there either: keep designer off the main listener unless an API key plus Tunnus is provided, or mount designer only on UI listeners).
- Relay listener 3012 (VPS path) is the natural home: Tunnus only, no PIN fallback for designer.
- Off by default behind a flag `PIGATEWAY_DESIGNER_REQUIRE_TUNNUS=1` (default on once deployed), matching how #51 shipped Tunnus off by default.
- Logs: record user `sub` and designer action, never the token.

### 3b. picontrol: rundown module
- New tab `rundown` in `ui/src` (same pattern as `timer-tab.ts` / `pipgm`):
  - Status and cue list from `GET /api/v1/rundown` (gateway), next/prev/reset/fire buttons (`/api/v1/rundown/next` etc.). Works with PIN or Tunnus, since it is operations only.
  - "Open designer" button: opens the designer through the gateway. Shown only when the session has a Tunnus user (hidden for PIN-only sessions, and the gateway enforces it anyway).
  - Designer editing is **not** rebuilt inside picontrol. The "Open designer" button opens the designer UI in a new tab, via the gateway (Juha decision 2: no embedding).
- Module name `pirundown` added to `VITE_PICONTROL_MODULES` / `PIGATEWAY_UI_MODULES` so a restricted listener can show it.
- CLI: change default `PIRUNDOWN_URL` to the gateway (`PICONTROL_GATEWAY_URL` path), keep the `:3400` override for dev only. Small change, separate PR.
- Tests: mock gateway in picontrol UI tests (as with the existing mock.js flow); no live rundown run in this work (no fire on the real Pi without Juha, see rules: no TTS or test audio during services).

### 3c. Interaction with picontrol PIN auth
- picontrol UI listeners use a PIN (24 h sliding) and operator PC is LAN-trusted (`PIGATEWAY_UI_LAN_TRUSTED_IPS`).
- Proposal: PIN keeps working for rundown **operations** (next, fire), matching how other picontrol tabs work during services. Designer **editing** needs Tunnus. This keeps the service-day operator flow unchanged and only adds a stricter gate to editing.
- Alternative (stricter): Tunnus for everything in rundown. Simpler to reason about, but operators without a Tunnus login could not fire cues. Not recommended.

### 3d. Deploy order (later, not now)
1. pigateway PR (Tunnus gate + flag) merged on main, tests green.
2. Deploy pigateway from main only, on the Pi. Restart it (rule: any stop of pigateway must restart it; AMX link 6600).
3. picontrol rundown tab + CLI change, merged, deployed to Pi from main.
4. Designer PR #3 (Copy for AI) is independent; merge when green.
5. Verify relay path with a Tunnus test user; verify PIN session gets 403 on designer edits.

## 4. Decisions (Juha, 2026-12-10)

1. Tunnus group for designer editing: a new `pirundown` group under parish/riihimaki. Agreed.
2. Designer opens through a button in picontrol, in a new tab. Not embedded.
3. PIN-only operators can fire cues during services. Agreed.
4. No API-key access to the designer from the main API. Only Tunnus.
5. Designer PR #3 (Copy for AI) is merged (2026-12-10 13:20 UTC) and the designer runs on the Pi. Nothing to wait for.

Still plan only. Build starts only when Juha says build.

## 5. Not in scope
- No change to sound, PA or AMX routing (sound rule: Juha confirms first).
- No change to the old pirundown :3400 service itself.
- No VPS deployment (Seurakunnan appit project owns VPS/Tunnus deploy); this plan only uses the existing relay path.

## 6. Work estimate
- pigateway gate + tests: 1 PR, small.
- picontrol rundown tab + CLI default: 1 PR, medium.
- Deploy and verify on Pi: 1 session, needs Juha for the Tunnus test user.
