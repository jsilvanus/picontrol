# Rules panel (picontrol UI)

The **Rules** tab shows pigateway's event rules (`/api/v1/rules`) and lets an operator enable, disable, pause or dry-run them. It sits in the More (`...`) overflow, like PiTimer.

## Enabling the module

- Build time: add `rules` to `VITE_PICONTROL_MODULES` (or to `localStorage["picontrol.modules"]` per browser). The default list does not include it, so the tab stays hidden.
- Gateway: `rules` must be in `PIGATEWAY_UI_MODULES` (or unset, which serves every module). The rules routes answer 404 without it and 503 `RULES_NOT_CONFIGURED` when `PIGATEWAY_RULES_DIR` is not set.

## What it does

- **Master switch banner**: "Actions enabled" or "Actions are OFF (master switch)", from `actionsEnabled` in the list. With the switch off, action and http steps are audited only.
- **Per rule**: name, tags, badges (Temporarily disabled until HH:MM, Disabled, Live or Dry, Armed, Tripped), and state (condition, waiting for a `for` timer, last fired, cooldown).
- **Enable / Disable**: a disable asks for confirmation. Re-enabling a rule that is off for good is a permanent edit and needs LAN write rights on the gateway, so the panel shows "Not allowed" when the gateway refuses it.
- **Pause for…**: 15 min, 30 min, 1 hour, 2 hours, or until end of day (next local midnight). The gateway restores the rule when the time runs out, also after a restart. "Resume now" enables a paused rule.
- **Test (replay)**: a dry run over the buffered bus events. It shows the condition's leaf trace, whether the rule would fire (or why not), and each action it would run with its gate. Nothing runs and nothing is saved.
- **Audit log**: last 50 entries, newest first, optionally filtered by rule.

Polling: the list is refreshed every 5 s, only while the Rules tab is the visible tab and the document is visible. A 503 stops polling until the tab is opened again.

## What the panel cannot do

Rules are created, edited, validated and deleted through the API or the `pigateway` CLI only. The UI listeners do not serve those routes, and the panel never calls them. The panel cannot set a rule live or armed either (that needs the admin right).

## Code

- `ui/src/rules-logic.ts`: pure helpers (parsing, badges, presets, request bodies, log formatting, dry-run summary). Tests: `tests/rules-logic.test.mjs`.
- `ui/src/rules-tab.ts`: rendering, polling, confirm dialog and actions.
- Wiring: `ui/src/main.ts` (tab switching), `ui/src/ui-access.ts` (`TAB_MODULE_MAP`, `MODULE_TABS`), `ui/index.html` (panel, More tile, `rules-confirm-modal`).
