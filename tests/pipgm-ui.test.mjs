import test from "node:test";
import assert from "node:assert/strict";
import {
  groupSteps, comingUp, pollIntervalMs, armSecondsLeft, formatCountdown, moveEntry, removeAt, addUnique, draftFromPipeline,
  parsePlaylistDocument, describeLoadReport, filterLibrary, useAtMatchesDay, adviceFor, toDocument,
  ASPECT_CHOICES, frameRatio
} from "../ui/src/pipgm/logic.ts";
import { createPipgmClient, createPoller, PipgmError } from "../ui/src/pipgm/api.ts";
import { checkUpload, detectKind, MAX_FILE_BYTES, mimeOf } from "../ui/src/pipgm/uploads.ts";
import { byDay, lastDays, usageLength, usageQueryString, usageText, usedFor } from "../ui/src/pipgm/usage.ts";
import { isConverting, previewOf as previewOfItem, slideNote } from "../ui/src/pipgm/library.ts";
import { contentPageFromPath, contentPath, tabFromPath, tabPath } from "../ui/src/page-address.ts";

const row = (itemId, itemIndex, stepIndex, isActive = false) => ({
  itemId, itemIndex, itemTitle: itemId, itemKind: "pptx", stepIndex, label: `s${stepIndex}`, thumbnailUrl: null, isActive
});

test("groupSteps keeps item boundaries", () => {
  const groups = groupSteps([row("a", 0, 0), row("a", 0, 1), row("b", 1, 0)]);
  assert.deepEqual(groups.map((g) => [g.itemId, g.steps.length]), [["a", 2], ["b", 1]]);
});

test("comingUp starts at the active step", () => {
  const rows = [row("a", 0, 0), row("a", 0, 1, true), row("b", 1, 0)];
  assert.equal(comingUp(rows).length, 2);
  assert.equal(comingUp([row("a", 0, 0)]).length, 1);
});

test("pollIntervalMs is fast on air and slow idle", () => {
  assert.equal(pollIntervalMs([{ state: "live", playbackState: "stopped" }]), 1000);
  assert.equal(pollIntervalMs([{ state: "idle", playbackState: "stopped" }]), 10000);
  assert.equal(pollIntervalMs([{ state: "live", playbackState: "playing" }], true), 15000);
});

test("arm countdown", () => {
  const now = Date.parse("2026-11-18T10:00:00Z");
  assert.equal(armSecondsLeft({ audioEnabled: true, audioArmedUntil: "2026-11-18T10:01:30Z" }, now), 90);
  assert.equal(armSecondsLeft({ audioEnabled: false, audioArmedUntil: "2026-11-18T10:01:30Z" }, now), 0);
  assert.equal(armSecondsLeft({ audioEnabled: true, audioArmedUntil: "2026-11-18T09:00:00Z" }, now), 0);
  assert.equal(formatCountdown(90), "1:30");
});

test("draft edits", () => {
  assert.deepEqual(moveEntry(["a", "b", "c"], 0, 2), ["b", "c", "a"]);
  assert.deepEqual(moveEntry(["a", "b"], 5, 0), ["a", "b"]);
  assert.deepEqual(removeAt(["a", "b", "c"], 1), ["a", "c"]);
  assert.deepEqual(addUnique(["a"], "a"), ["a", "a"]);
  assert.deepEqual(addUnique(["a"], "b"), ["a", "b"]);
});

test("a draft keeps the entry id of each copy so the same item can repeat", () => {
  const p = { playlist: [{ id: "i1", entryId: "e1" }, { id: "i1", entryId: "e2" }, { id: "i2" }] };
  assert.deepEqual(draftFromPipeline(p), ["e1", "e2", "i2"]);
});

test("playlist document import is validated", () => {
  assert.equal(parsePlaylistDocument("nope").ok, false);
  assert.equal(parsePlaylistDocument(JSON.stringify({ schema: "x/2", name: "n", items: [] })).ok, false);
  assert.equal(parsePlaylistDocument(JSON.stringify({ name: "", items: [] })).ok, false);
  assert.equal(parsePlaylistDocument(JSON.stringify({ name: "n", items: [{ itemId: "a", pause: true }] })).ok, false);
  const ok = parsePlaylistDocument(JSON.stringify({ name: " Sunday ", orientation: "portrait", items: [{ itemId: "a" }, { pause: true }] }));
  assert.equal(ok.ok, true);
  assert.equal(ok.doc.name, "Sunday");
  assert.equal(ok.doc.schema, "piprogram.playlist/1");
});

test("toDocument keeps hymn numbers", () => {
  const doc = toDocument("x", { orientation: "landscape" }, [{ id: "h", kind: "hymn", title: "Virsi 336", hymn: { hymnNumber: "336", title: "t" } }]);
  assert.deepEqual(doc.items[0].hymn, { number: "336" });
});

test("load report lines", () => {
  const lines = describeLoadReport({
    mode: "replace", resolved: [], missing: [{ index: 1, itemId: "x", title: "Kuulutukset" }], duplicates: [],
    skipped: [{ index: 2, reason: "pause-not-supported" }], keptActiveItemId: null, carriedActiveItem: true
  });
  assert.equal(lines.length, 3);
  assert.match(lines[0], /Kuulutukset/);
});

test("library filter by day, kind and text", () => {
  const items = [
    { id: "1", title: "Virsi 336", kind: "hymn", useAt: ["2026-11-22"] },
    { id: "2", title: "Kuulutukset", kind: "pptx", useAt: ["2026-11-20/2026-11-23"] },
    { id: "3", title: "Muu", kind: "pptx" }
  ];
  assert.equal(useAtMatchesDay(["2026-11-22T10:30"], "2026-11-22"), true);
  assert.deepEqual(filterLibrary(items, { day: "2026-11-22" }).map((i) => i.id), ["1", "2"]);
  assert.deepEqual(filterLibrary(items, { kind: "pptx", day: "2026-11-22" }).map((i) => i.id), ["2"]);
  assert.deepEqual(filterLibrary(items, { text: "virsi" }).map((i) => i.id), ["1"]);
});

test("error advice", () => {
  assert.match(adviceFor(409, "AUDIO_NOT_ARMED", "").title, /not armed/);
  assert.match(adviceFor(503, "STORE_UNAVAILABLE", "").title, /store/);
  assert.match(adviceFor(0, "NETWORK", "").title, /Cannot reach/);
});

function fakeFetch(handler) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    const r = handler(url, init);
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status ?? 200 });
  };
  return { f, calls };
}

test("client sends control with credentials and parses errors", async () => {
  const { f, calls } = fakeFetch((url) => (url.endsWith("/audio/kill") ? { status: 200, body: { items: [] } } : { status: 409, body: { error: { code: "AUDIO_NOT_ARMED", message: "arm first" } } }));
  const client = createPipgmClient({ resolve: (p) => p, fetch: f });
  await assert.rejects(client.control("PiPGM1", { action: "next" }), (e) => e instanceof PipgmError && e.status === 409 && e.code === "AUDIO_NOT_ARMED");
  assert.equal(calls[0].url, "/api/v1/pipgm/pipelines/PiPGM1/control");
  assert.equal(calls[0].init.credentials, "include");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(await client.audioKill(), []);
  assert.equal(calls[1].url, "/api/v1/pipgm/audio/kill");
});

test("getPipelines hides hidden feeds; order puts ids in the body", async () => {
  const { f, calls } = fakeFetch((url) => (url.endsWith("/pipelines") ? { body: { items: [{ id: "PiPGM1" }, { id: "PiPGM3", hidden: true }] } } : { body: {} }));
  const client = createPipgmClient({ resolve: (p) => p, fetch: f });
  assert.deepEqual((await client.getPipelines()).map((p) => p.id), ["PiPGM1"]);
  await client.setOrder("PiPGM2", ["a", "b"]);
  assert.deepEqual(JSON.parse(calls[1].init.body), { itemIds: ["a", "b"] });
  assert.equal(calls[1].init.method, "PUT");
});

test("network failure becomes status 0", async () => {
  const client = createPipgmClient({ resolve: (p) => p, fetch: async () => { throw new Error("down"); } });
  await assert.rejects(client.getItems(), (e) => e.status === 0);
});

test("poller uses the interval from the data and backs off on error", async () => {
  const delays = [];
  const timers = { set: (fn, ms) => { delays.push(ms); return 1; }, clear: () => {} };
  let fail = false;
  const seen = [];
  const poller = createPoller(
    { getPipelines: async () => { if (fail) throw new PipgmError(0, "NETWORK", "x"); return [{ id: "PiPGM1", state: "live", playbackState: "playing" }]; } },
    { onData: (p) => seen.push(p.length), onError: () => seen.push("err") },
    pollIntervalMs,
    timers
  );
  poller.start();
  await new Promise((r) => setImmediate(r));
  fail = true;
  poller.refresh();
  await new Promise((r) => setImmediate(r));
  poller.stop();
  assert.deepEqual(seen, [1, "err"]);
  assert.deepEqual(delays, [1000, 5000]);
});

import { runIdFromPath, shouldAutoRun, blockedOnRelay, describeStep, whyNotRunnable } from "../ui/src/run-logic.ts";

test("run page: id from the path, auto-run only on the LAN for a fresh single-use list", () => {
  const id = "11111111-2222-3333-4444-555555555555";
  assert.equal(runIdFromPath(`/run/${id}`), id);
  assert.equal(runIdFromPath(`/picontrol/run/${id}/`), id);
  assert.equal(runIdFromPath("/run/nope"), null);
  assert.equal(runIdFromPath("/"), null);
  assert.equal(shouldAutoRun({ state: "ready", singleUse: true }, false), true);
  assert.equal(shouldAutoRun({ state: "ready", singleUse: true }, true), false);
  assert.equal(shouldAutoRun({ state: "ready", singleUse: false }, false), false);
  assert.equal(shouldAutoRun({ state: "used", singleUse: true }, false), false);
  assert.equal(shouldAutoRun({ state: "expired", singleUse: true }, false), false);
  assert.equal(blockedOnRelay({ routesProjector: true }, true), true);
  assert.equal(blockedOnRelay({ routesProjector: true }, false), false);
  assert.equal(blockedOnRelay({ routesProjector: false }, true), false);
  assert.equal(whyNotRunnable({ state: "ready" }), null);
  assert.match(whyNotRunnable({ state: "expired" }), /expired/);
  assert.match(whyNotRunnable({ state: "used" }), /already/);
  assert.equal(describeStep({ action: "matrix:route", params: { input: 3, output: 2 } }), "Send Pi input 3 to the right projector");
  assert.equal(describeStep({ action: "pipgm:ftb", params: { feed: "PiPGM1", on: false } }), "Show the picture of PiPGM1");
});

// ---- typed library, sound upload, active folder ----------------------------
import {
  itemsQueryString, toggleType, presetRange, recordingSupport, pickRecorderMime, extensionForMime, titleFromFilename,
  normalizeType, canRemoveFromActive, reasonLabel, typeLabel, MAX_SOUND_BYTES
} from "../ui/src/pipgm/library.ts";

test("items query string carries types, dates, sort and paging", () => {
  assert.equal(itemsQueryString({}), "");
  const qs = itemsQueryString({ type: ["hymn", "tts"], q: " virsi ", usedFrom: "2026-11-23", usedTo: "2026-11-30", sort: "used", limit: 100 });
  const p = new URLSearchParams(qs.slice(1));
  assert.equal(p.get("type"), "hymn,tts");
  assert.equal(p.get("q"), "virsi");
  assert.equal(p.get("usedFrom"), "2026-11-23");
  assert.equal(p.get("limit"), "100");
  // unscheduled replaces the dates
  const u = new URLSearchParams(itemsQueryString({ unscheduled: true, usedFrom: "2026-11-23" }).slice(1));
  assert.equal(u.get("unscheduled"), "true");
  assert.equal(u.has("usedFrom"), false);
});

test("type chips toggle and date presets", () => {
  assert.deepEqual(toggleType(["a"], "b"), ["a", "b"]);
  assert.deepEqual(toggleType(["a", "b"], "a"), ["b"]);
  assert.deepEqual(presetRange("week", new Date(2026, 10, 23)), { from: "2026-11-23", to: "2026-11-30" });
  assert.deepEqual(presetRange("today", new Date(2026, 10, 23)), { from: "2026-11-23", to: "2026-11-23" });
});

test("recording needs a secure page and MediaRecorder", () => {
  assert.equal(recordingSupport({ isSecureContext: false, hasGetUserMedia: true, hasMediaRecorder: true }).ok, false);
  assert.match(recordingSupport({ isSecureContext: false, hasGetUserMedia: true, hasMediaRecorder: true }).reason, /https/);
  assert.equal(recordingSupport({ isSecureContext: true, hasGetUserMedia: false, hasMediaRecorder: true }).ok, false);
  assert.equal(recordingSupport({ isSecureContext: true, hasGetUserMedia: true, hasMediaRecorder: true }).ok, true);
});

test("recorder mime preference and file naming", () => {
  assert.equal(pickRecorderMime((m) => m === "audio/mp4"), "audio/mp4");
  assert.equal(pickRecorderMime(() => false), undefined);
  assert.equal(extensionForMime("audio/webm;codecs=opus"), "webm");
  assert.equal(titleFromFilename("Aamen_jingle.final.mp3"), "Aamen jingle.final");
});

test("type normalisation", () => {
  assert.equal(normalizeType(" Jingle Pack! "), "jingle-pack");
  assert.equal(normalizeType("  "), undefined);
});

test("active folder reasons", () => {
  assert.equal(canRemoveFromActive("date"), false);
  assert.equal(canRemoveFromActive("manual"), true);
  assert.equal(canRemoveFromActive("both"), true);
  assert.equal(reasonLabel("both"), "by date + picked");
  assert.equal(typeLabel("tts"), "TTS");
  assert.equal(typeLabel("jingle"), "Jingle");
});

test("client talks to the library, active folder and sound upload routes", async () => {
  const { f, calls } = fakeFetch(() => ({ body: { items: [], total: 0, types: [], standardTypes: [] } }));
  const client = createPipgmClient({ resolve: (p) => p, fetch: f });
  await client.getLibraryPage({ type: ["sound"], limit: 100 });
  assert.equal(calls[0].url, "/api/v1/pipgm/items?type=sound&limit=100");
  await client.getActive("2026-11-23");
  assert.equal(calls[1].url, "/api/v1/pipgm/library/active?date=2026-11-23");
  await client.addActive("a b");
  assert.equal(calls[2].url, "/api/v1/pipgm/library/active/a%20b");
  assert.equal(calls[2].init.method, "PUT");
  await client.removeActive("x");
  assert.equal(calls[3].init.method, "DELETE");
  await client.playlistFromActive({ name: "Sunday", includeAudio: false });
  assert.equal(calls[4].url, "/api/v1/pipgm/library/active/playlist");
  assert.deepEqual(JSON.parse(calls[4].init.body), { name: "Sunday", includeAudio: false });
  await client.uploadSound({ filename: "r.webm", mimeType: "audio/webm", dataBase64: "AAA", recorded: true, type: "sound" });
  assert.equal(calls[5].url, "/api/v1/pipgm/items/media");
  assert.deepEqual(JSON.parse(calls[5].init.body), { kind: "audio", filename: "r.webm", mimeType: "audio/webm", dataBase64: "AAA", type: "sound", recorded: true });
});

test("client changes the library type with PATCH, null restores the default", async () => {
  const { f, calls } = fakeFetch(() => ({ body: { id: "a" } }));
  const client = createPipgmClient({ resolve: (p) => p, fetch: f });
  await client.setItemType("a", "jingle");
  await client.setItemType("a", null);
  assert.equal(calls[0].init.method, "PATCH");
  assert.equal(calls[0].url, "/api/v1/pipgm/items/a");
  assert.deepEqual(JSON.parse(calls[0].init.body), { type: "jingle" });
  assert.deepEqual(JSON.parse(calls[1].init.body), { type: null });
});

import { hymnalPrefixOf, composeHymnNumber, previewOf, originLabel, formatStamp, itemsQueryString as qs2 } from "../ui/src/pipgm/library.ts";

test("hymnal prefix: none or VK is the Virsikirja, LV is Lasten virsi", () => {
  assert.equal(hymnalPrefixOf("123"), "VK");
  assert.equal(hymnalPrefixOf("VK 123"), "VK");
  assert.equal(hymnalPrefixOf("lv12"), "LV");
  assert.equal(hymnalPrefixOf(undefined), "VK");
  assert.equal(composeHymnNumber("LV", "12"), "LV 12");
  assert.equal(composeHymnNumber("VK", "12"), "12");
  assert.equal(composeHymnNumber("LV", "VK 5"), "VK 5");
  assert.equal(composeHymnNumber("LV", ""), "");
  assert.equal(qs2({ hymnal: ["LV", "VK"] }), "?hymnal=LV%2CVK");
});

test("previewOf picks the preview by kind and resolves asset paths", () => {
  const r = (p) => `http://gw${p}`;
  assert.deepEqual(previewOf({ id: "a", title: "a", kind: "audio", audio: { assetUrl: "/api/v1/pipgm/assets/x", mimeType: "audio/mpeg" } }, r), { kind: "audio", url: "http://gw/api/v1/pipgm/assets/x", mime: "audio/mpeg" });
  assert.equal(previewOf({ id: "b", title: "b", kind: "image", image: { assetUrl: "/api/v1/pipgm/assets/y" } }, r).kind, "image");
  assert.equal(previewOf({ id: "c", title: "c", kind: "video", video: { assetUrl: "/api/v1/pipgm/assets/z" } }, r).kind, "video");
  const hymn = previewOf({ id: "d", title: "d", kind: "hymn", hymn: { hymnNumber: "1", title: "t", stanzas: [{ stanzaNumber: "1", lines: ["a", "b"] }] } }, r);
  assert.deepEqual(hymn, { kind: "hymn", stanzas: [{ number: "1", text: "a\nb" }] });
  assert.equal(previewOf({ id: "e", title: "e", kind: "pptx", steps: [{}, {}] }, r).kind, "steps");
  assert.equal(previewOf({ id: "f", title: "f", kind: "audio" }, r).kind, "none");
});

test("origin label and time stamp", () => {
  assert.equal(originLabel({ kind: "audio", audio: { origin: "recording" } }), "Recorded");
  assert.equal(originLabel({ kind: "audio", audio: { origin: "tts" } }), "Created");
  assert.equal(originLabel({ kind: "image" }), "Uploaded");
  assert.equal(originLabel({ kind: "hymn" }), "Created");
  assert.match(formatStamp("2026-11-23T12:30:00Z"), /2026/);
  assert.equal(formatStamp("nope"), "");
  assert.equal(formatStamp(undefined), "");
});

test("publishing is switched per feed and only that feed is sent", async () => {
  const calls = [];
  const client = createPipgmClient({
    resolve: (p) => p,
    fetch: async (url, init) => {
      calls.push([init.method, String(url), init.body]);
      return new Response(JSON.stringify({ enabled: true, feeds: { PiPGM1: false, PiPGM2: true, PiPGM3: false }, rtspBase: "rtsp://127.0.0.1:8554", audio: false, running: true }), { status: 200, headers: { "content-type": "application/json" } });
    }
  });
  const state = await client.setPublishFeed("PiPGM2", true);
  assert.equal(state.feeds.PiPGM2, true);
  await client.getPublish();
  await client.setPublishAddress("rtsp://127.0.0.1:8554");
  assert.deepEqual(calls.map((c) => [c[0], c[1]]), [["PUT", "/api/v1/pipgm/publish"], ["GET", "/api/v1/pipgm/publish"], ["PUT", "/api/v1/pipgm/publish"]]);
  assert.deepEqual(JSON.parse(calls[0][2]), { feeds: { PiPGM2: true } });
  assert.deepEqual(JSON.parse(calls[2][2]), { rtspBase: "rtsp://127.0.0.1:8554" });
});

test("client records and removes used-on days of a library item", async () => {
  const { f, calls } = fakeFetch(() => ({ status: 200, body: { id: "h-1", usedOn: ["2026-11-08"] } }));
  const client = createPipgmClient({ resolve: (p) => p, fetch: f });
  await client.addUsedOn("h-1", "2026-11-08");
  await client.removeUsedOn("h-1", "2026-11-08");
  assert.equal(calls[0].url, "/api/v1/pipgm/items/h-1/used-on");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body), { date: "2026-11-08" });
  assert.equal(calls[1].url, "/api/v1/pipgm/items/h-1/used-on/2026-11-08");
  assert.equal(calls[1].init.method, "DELETE");
});

test("picture shape choices cover 16:9, 9:16 and the projectors' 10:16", () => {
  assert.deepEqual(ASPECT_CHOICES.map((c) => c.value), ["16:9", "9:16", "10:16"]);
});

test("frame ratio follows the real size, falling back to orientation", () => {
  assert.equal(frameRatio({ resolution: { width: 1200, height: 1920 }, orientation: "portrait" }), "1200 / 1920");
  assert.equal(frameRatio({ resolution: undefined, orientation: "portrait" }), "9 / 16");
  assert.equal(frameRatio({ resolution: undefined, orientation: "landscape" }), "16 / 9");
});

test("the kind of an added file is found from its name and type, and problems are told in plain words", () => {
  const file = (name, type = "", size = 1000) => ({ name, type, size });
  assert.equal(detectKind(file("Joulu.PPTX")), "slides");
  assert.equal(detectKind(file("ohjelma.pdf", "application/pdf")), "slides");
  assert.equal(detectKind(file("kello.mp3")), "sound");
  assert.equal(detectKind(file("puhe.webm", "audio/webm")), "sound");
  assert.equal(detectKind(file("leike.webm", "video/webm")), "video");
  assert.equal(detectKind(file("kuva.jpeg")), "image");
  assert.equal(detectKind(file("notes.docx")), null);
  assert.equal(mimeOf(file("leike.mov")), "video/quicktime");
  assert.deepEqual(checkUpload(file("a.pptx")), { kind: "slides" });
  assert.match(checkUpload(file("a.heic", "image/heic")).problem, /JPEG/);
  assert.match(checkUpload(file("a.mp4", "video/mp4", 36 * 1048576)).problem, /36 MB.*35 MB.*YouTube/);
  assert.match(checkUpload(file("a.pdf", "", 0)).problem, /empty/);
  assert.ok("problem" in checkUpload(file("a.mp3", "audio/mpeg", MAX_SOUND_BYTES + 1)));
  // base64 of the largest file must fit in the 50 MB body the page, the gateway and piprogram accept
  assert.ok((MAX_FILE_BYTES * 4) / 3 + 4096 < 50 * 1048576);
});

test("usage: query string, lengths, texts and days", () => {
  assert.equal(usageQueryString({}), "");
  assert.equal(usageQueryString({ text: " enkeli ", type: "hymn", feed: "PiPGM1", from: "2026-12-01", minSeconds: 5, limit: 100 }),
    "?q=enkeli&type=hymn&feed=PiPGM1&from=2026-12-01&minSeconds=5&limit=100");
  assert.deepEqual(lastDays(7, new Date(2026, 11, 24, 12)), { from: "2026-12-18", to: "2026-12-24" });
  assert.deepEqual([4, 200, 1200, 3600, 3900].map(usedFor), ["4 s", "3 min 20 s", "20 min", "1 h", "1 h 5 min"]);
  assert.equal(usageText({ mode: "shown", feed: "PiPGM2" }), "Shown on PiPGM 2");
  assert.equal(usageText({ mode: "marked", feed: null }), "Marked by hand");
  assert.equal(usageLength({ mode: "shown", seconds: 9, endedAt: null }), "on now");
  assert.equal(usageLength({ mode: "shown", seconds: null, endedAt: null, interrupted: true }), "end not known");
  assert.deepEqual(byDay([{ day: "b", n: 1 }, { day: "b", n: 2 }, { day: "a", n: 3 }]).map((d) => [d.day, d.entries.length]), [["b", 2], ["a", 1]]);
});

test("slide files show their pictures, and why they are missing", () => {
  const item = (pptx) => ({ id: "p", title: "p", kind: "pptx", pptx });
  assert.deepEqual(previewOfItem(item({ pages: [{ pageNumber: 1, assetUrl: "/a" }] }), (p) => `x${p}`), { kind: "slides", pictures: ["x/a"], count: 1 });
  assert.equal(isConverting(item({ conversion: { state: "queued" } })), true);
  assert.equal(slideNote(item({ conversion: { state: "done" } })), null);
  assert.equal(slideNote(item({ conversion: { state: "converting" } })).retry, false);
  assert.match(slideNote(item({ conversion: { state: "failed", error: "no slides" } })).text, /no slides/);
  assert.match(slideNote(item({ conversion: { state: "unavailable" } })).text, /not installed/);
});

test("every page has an address that opens it again, also under a subpath, and the old ones still work", () => {
  for (const tab of ["outputs", "inputs", "cameras", "youtube", "voice", "radio", "renderer", "sound", "rules", "status"]) assert.equal(tabFromPath(tabPath(tab)), tab);
  for (const page of ["operate", "monitor", "library", "usage"]) {
    assert.equal(contentPageFromPath(contentPath(page)), page);
    assert.equal(tabFromPath(contentPath(page)), "renderer");
  }
  assert.equal(tabFromPath("/pipgm"), "renderer");
  assert.equal(tabFromPath("/control/library/"), "renderer");
  assert.equal(tabFromPath("/"), null);
  assert.equal(tabFromPath("/run/1234"), null);
});

test("client: slides, usage and creator names go to their routes", async () => {
  const calls = [];
  const c = createPipgmClient({ resolve: (p) => p, fetch: async (url, init) => { calls.push(`${init.method} ${url}`); return new Response(JSON.stringify({ names: { u: "Maija" } }), { status: 200 }); } });
  await c.uploadSlides({ filename: "a.pptx", dataBase64: "AA" });
  await c.convertSlides("p 1");
  await c.getUsage({ itemId: "p" });
  assert.deepEqual(await c.getCreatorNames(), { u: "Maija" });
  assert.deepEqual(calls, ["POST /api/v1/pipgm/items/pptx", "POST /api/v1/pipgm/items/p%201/slides/convert", "GET /api/v1/pipgm/usage?itemId=p", "POST /api/v1/pipgm/creators/names"]);
});
