import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  applyLiveValue,
  catalogPath,
  countPoints,
  dspRightsFor,
  editControlFor,
  escapeHtml,
  formatDspValue,
  indexPoints,
  meterPercent,
  pointValuePath,
  renderDriftHtml,
  renderPointRowHtml,
  runningSweepId,
  sweepRunning,
  sweepText,
  toggleEnabled,
  watchPatchBody,
  watchTargetPath
} from "../ui/src/dsp-logic.ts";

const here = dirname(fileURLToPath(import.meta.url));

const VIEWER = { operate: false, admin: false };
const OPERATOR = { operate: true, admin: false };
const ADMIN = { operate: true, admin: true };

// The toggle's <input> tag, and whether it carries the disabled attribute (not the disabled: class variant)
function toggleTag(html, field) {
  const m = html.match(new RegExp(`<input[^>]*data-field="${field}"[^>]*>`));
  return m ? m[0] : null;
}
function isDisabled(tag) {
  return /\sdisabled[\s>]/.test(tag);
}

function point(overrides = {}) {
  return {
    id: "mic-mixer.ch4.gain",
    key: "o260.p300",
    label: "Mic 4 gain",
    objectAddress: 260,
    objectName: "Mic mixer",
    paramId: 300,
    group: "Channel 4",
    channelName: "Kapula 4",
    kind: "gain",
    unit: "dB",
    min: -20,
    max: 20,
    editable: false,
    subscribable: true,
    visible: true,
    subscribe: true,
    zone: "pa",
    ...overrides
  };
}

const tree = {
  source: "generated",
  catalogSha256: "abc",
  count: 3,
  warnings: [],
  objects: [
    {
      address: 260,
      name: "Mic mixer",
      label: "Mic mixer",
      groups: [
        { name: "Channel 4", channelName: "Kapula 4", points: [point(), point({ key: "o260.p301", id: "mic-mixer.ch4.mute", kind: "mute", unit: null, label: "Mic 4 mute" })] }
      ]
    },
    {
      address: 300,
      name: "Meters",
      label: "Meters",
      groups: [{ name: "", channelName: null, points: [point({ key: "o300.p1", id: "meter.in1", kind: "meter", label: "In 1 level", unit: "dB", subscribable: true })] }]
    }
  ]
};

test("rights: viewers read only, operators operate on LAN, admins also edit the editable flag", () => {
  assert.deepEqual(dspRightsFor({ role: "viewer" }, false), VIEWER);
  assert.deepEqual(dspRightsFor({ role: "lan" }, false), OPERATOR);
  assert.deepEqual(dspRightsFor({ role: "admin" }, false), ADMIN);
  assert.deepEqual(dspRightsFor({ role: "operator", rights: ["*:admin"] }, false), ADMIN);
  assert.deepEqual(dspRightsFor({ role: "operator", rights: ["system:admin"] }, false), ADMIN);
  // Outside the LAN the gateway refuses watch writes, so nothing is operable there, even for admins
  assert.deepEqual(dspRightsFor({ role: "admin" }, true), VIEWER);
  assert.deepEqual(dspRightsFor(null, false), VIEWER);
});

test("only gain, frequency and mute can be edited from the page", () => {
  assert.equal(editControlFor("gain"), "number");
  assert.equal(editControlFor("frequency"), "number");
  assert.equal(editControlFor("mute"), "bool");
  for (const kind of ["onoff", "bypass", "meter", "enum", "string", "raw", "delay"]) {
    assert.equal(editControlFor(kind), null, kind);
  }
});

test("values are shown with their unit, switches and enum labels read as words", () => {
  assert.equal(formatDspValue(null, "dB", "gain"), "–");
  assert.equal(formatDspValue(-12.345, "dB", "gain"), "-12.3 dB");
  assert.equal(formatDspValue(1000, "Hz", "frequency"), "1000 Hz");
  assert.equal(formatDspValue(true, null, "mute"), "mykistetty");
  assert.equal(formatDspValue(false, null, "mute"), "auki");
  assert.equal(formatDspValue(false, null, "onoff"), "pois");
  assert.equal(formatDspValue("Phantom 48V", null, "enum"), "Phantom 48V");
});

test("meter bar maps -60 dBFS to 0 percent and 0 dBFS to 100 percent", () => {
  assert.equal(meterPercent(-60), 0);
  assert.equal(meterPercent(-30), 50);
  assert.equal(meterPercent(0), 100);
  assert.equal(meterPercent(-99), 0);
  assert.equal(meterPercent(6), 100);
  assert.equal(meterPercent(null), 0);
});

test("request paths are encoded and use the dsp prefix only", () => {
  assert.equal(catalogPath(""), "/api/v1/dsp/catalog");
  assert.equal(catalogPath("  mic 4 "), "/api/v1/dsp/catalog?q=mic%204");
  assert.equal(catalogPath("a&b"), "/api/v1/dsp/catalog?q=a%26b");
  assert.equal(pointValuePath("o260.p300"), "/api/v1/dsp/points/o260.p300");
  assert.equal(watchTargetPath("o260.p300"), "/api/v1/dsp/watch/o260.p300");
  assert.equal(watchTargetPath("mic/4 gain"), "/api/v1/dsp/watch/mic%2F4%20gain");
});

test("watch writes: viewers send nothing, editable needs the admin rights", () => {
  assert.equal(watchPatchBody("visible", true, VIEWER), null);
  assert.equal(watchPatchBody("subscribe", false, VIEWER), null);
  assert.deepEqual(watchPatchBody("visible", true, OPERATOR), { visible: true });
  assert.deepEqual(watchPatchBody("subscribe", false, OPERATOR), { subscribe: false });
  assert.equal(watchPatchBody("editable", true, OPERATOR), null);
  assert.deepEqual(watchPatchBody("editable", true, ADMIN), { editable: true });
});

test("row toggles: subscribe only for subscribable points, editable only for admins", () => {
  assert.equal(toggleEnabled("subscribe", point({ subscribable: false }), OPERATOR), false);
  assert.equal(toggleEnabled("subscribe", point(), OPERATOR), true);
  assert.equal(toggleEnabled("visible", point(), VIEWER), false);
  assert.equal(toggleEnabled("editable", point(), OPERATOR), false);
  assert.equal(toggleEnabled("editable", point(), ADMIN), true);
});

test("live values are stored by raw key and anything else is ignored", () => {
  const values = new Map();
  assert.equal(applyLiveValue(values, { key: "o260.p300", value: -6, stale: false, source: "subscribe" }), true);
  assert.equal(values.get("o260.p300").value, -6);
  assert.equal(applyLiveValue(values, { key: "o260.p300", value: -7, stale: true }), true);
  assert.equal(values.get("o260.p300").stale, true);
  assert.equal(applyLiveValue(values, { value: 1 }), false);
  assert.equal(applyLiveValue(values, null), false);
  assert.equal(applyLiveValue(values, "dsp_value"), false);
  assert.equal(values.size, 1);
});

test("sweep status text follows the job, and a 409 hands over to the running job", () => {
  assert.equal(sweepRunning({ id: "s", state: "running", progress: { done: 50, total: 300 } }), true);
  assert.equal(sweepText({ id: "s", state: "running", progress: { done: 50, total: 300 } }), "Luetaan 50/300");
  assert.equal(sweepText({ id: "s", state: "done", confirmed: 47, unconfirmed: ["o1.p1", "o1.p2", "o1.p3"] }), "Luettu: 47 vastasi, 3 ei vastannut");
  assert.equal(sweepText({ id: "s", state: "failed", error: "socket closed" }), "Luku epäonnistui: socket closed");
  assert.equal(runningSweepId(409, { error: "sweep_in_progress", running: "abc" }), "abc");
  assert.equal(runningSweepId(409, { error: "read_disabled" }), null);
  assert.equal(runningSweepId(202, { id: "abc" }), null);
});

test("point counts and the key index follow the tree", () => {
  assert.equal(countPoints(tree.objects), 3);
  const index = indexPoints(tree.objects);
  assert.equal(index.get("o260.p301").kind, "mute");
  assert.equal(index.has("o300.p1"), true);
  assert.equal(index.size, 3);
});

test("live value messages update a known map entry without a shape change", () => {
  const values = new Map();
  applyLiveValue(values, { pointId: "meter.in1", key: "o300.p1", value: -18.2, stale: false, source: "subscribe" });
  assert.match(renderPointRowHtml(tree.objects[1].groups[0].points[0], values.get("o300.p1"), OPERATOR), /-18\.2 dB/);
});

test("viewer rows show value and toggles disabled, with no edit control and no editable toggle", () => {
  const html = renderPointRowHtml(point({ editable: true }), { key: "o260.p300", value: -6, stale: false }, VIEWER);
  assert.match(html, /-6\.0 dB/);
  assert.doesNotMatch(html, /type="number"/);
  assert.doesNotMatch(html, /data-field="editable"/);
  assert.equal(isDisabled(toggleTag(html, "visible")), true);
});

test("operator rows: visible and subscribe enabled, editable toggle hidden, gain edit with range", () => {
  const html = renderPointRowHtml(point({ editable: true }), { key: "o260.p300", value: -6, stale: false }, OPERATOR);
  assert.equal(isDisabled(toggleTag(html, "visible")), false);
  assert.equal(isDisabled(toggleTag(html, "subscribe")), false);
  assert.doesNotMatch(html, /data-field="editable"/);
  assert.match(html, /type="number" step="any" data-action="edit" data-key="o260.p300" value="-6" min="-20" max="20"/);
});

test("admin rows show the editable toggle; a point not editable has no edit control", () => {
  const editable = renderPointRowHtml(point({ editable: true }), undefined, ADMIN);
  assert.equal(isDisabled(toggleTag(editable, "editable")), false);
  const locked = renderPointRowHtml(point({ editable: false }), undefined, ADMIN);
  assert.match(locked, /data-field="editable"/);
  assert.doesNotMatch(locked, /data-action="edit"/);
});

test("mute points get a switch button for operators, not for viewers", () => {
  const mute = point({ key: "o260.p301", kind: "mute", unit: null, editable: true });
  const op = renderPointRowHtml(mute, { key: "o260.p301", value: true, stale: false }, OPERATOR);
  assert.match(op, /data-action="edit-bool" data-key="o260.p301"/);
  assert.match(op, /Mykistetty/);
  assert.doesNotMatch(renderPointRowHtml(mute, undefined, VIEWER), /edit-bool/);
});

test("stale badge is shown only for stale values; meter rows carry a level bar", () => {
  const stale = renderPointRowHtml(point(), { key: "o260.p300", value: -6, stale: true }, OPERATOR);
  assert.match(stale, /data-stale-for="o260.p300" class="[^"]*">Vanhentunut/);
  const fresh = renderPointRowHtml(point(), { key: "o260.p300", value: -6, stale: false }, OPERATOR);
  assert.match(fresh, /data-stale-for="o260.p300" class="[^"]*hidden"/);
  const meter = renderPointRowHtml(point({ kind: "meter", key: "o300.p1" }), { key: "o300.p1", value: -30, stale: false }, VIEWER);
  assert.match(meter, /data-meter-for="o300.p1" class="h-full bg-emerald-500" style="width: 50%"/);
});

test("labels and names from the design are escaped", () => {
  assert.equal(escapeHtml('<img src=x onerror="a">&'), "&lt;img src=x onerror=&quot;a&quot;&gt;&amp;");
  const html = renderPointRowHtml(point({ label: "<script>x</script>" }), undefined, OPERATOR);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
});

test("drift panel: no sweep yet, catalog stale warning, counts and notable differences", () => {
  assert.match(renderDriftHtml({ state: "no_sweep", hint: "Lue ensin.", unconfirmed: [], differing: [], counts: {} }), /Lue ensin\./);
  assert.match(renderDriftHtml(null), /ei ole vielä/);
  const html = renderDriftHtml({
    state: "ok",
    sweepAt: "2026-12-13T10:00:00Z",
    catalogStale: true,
    unconfirmed: [{ key: "o1.p1", label: "Ghost" }],
    differing: [{ key: "o260.p301", label: "Mic 4 mute", notable: true, decoded: { design: false, live: true, unit: null } }],
    counts: { unconfirmed: 1, confirmed: 10, differing: 1, notable: 1 }
  });
  assert.match(html, /Suunnittelutiedosto on muuttunut/);
  assert.match(html, /Ghost/);
  assert.match(html, /Mic 4 mute: pois → päällä/);
  assert.match(html, /\(huomio\)/);
  assert.match(html, /vastaamattomia 1 · poikkeavia 1 \(huomio 1\)/);
});

test("the DSP page only calls /api/v1/dsp routes, never polls on a timer and never sets the role header", () => {
  const src = readFileSync(join(here, "..", "ui", "src", "dsp-page.ts"), "utf8");
  const paths = [...src.matchAll(/["'`](\/api\/v1\/[^"'`]*)["'`]/g)].map((m) => m[1]);
  assert.ok(paths.length > 0);
  for (const p of paths) assert.match(p, /^\/api\/v1\/dsp/, p);
  assert.doesNotMatch(src, /setInterval/);
  assert.doesNotMatch(src, /x-pisound-role/i);
  // Writes go through the injected proposal flow only, never a direct fetch
  assert.doesNotMatch(src, /\bfetch\(/);
});
