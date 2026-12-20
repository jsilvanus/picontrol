import test from "node:test";
import assert from "node:assert/strict";
import { matchesLibraryDate, cutHappened } from "../ui/src/graphics-logic.ts";

const now = Date.parse("2026-12-20T12:00:00Z");
const day = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

test("library: all passes everything, even without a date", () => {
  assert.equal(matchesLibraryDate(undefined, { day: "", range: "all", now }), true);
});

test("library: range chips look back from now", () => {
  const old = "2026-11-01T10:00:00Z";
  const recent = "2026-12-19T10:00:00Z";
  assert.equal(matchesLibraryDate(recent, { day: "", range: "week", now }), true);
  assert.equal(matchesLibraryDate(old, { day: "", range: "week", now }), false);
  assert.equal(matchesLibraryDate(old, { day: "", range: "month", now }), false);
  assert.equal(matchesLibraryDate(recent, { day: "", range: "month", now }), true);
});

test("library: day picker matches the local calendar day", () => {
  const iso = "2026-12-18T10:00:00Z";
  assert.equal(matchesLibraryDate(iso, { day: day(new Date(iso)), range: "all", now }), true);
  assert.equal(matchesLibraryDate(iso, { day: "2026-01-01", range: "all", now }), false);
});

test("library: a dated filter hides undated graphics", () => {
  assert.equal(matchesLibraryDate(undefined, { day: "2026-12-18", range: "all", now }), false);
  assert.equal(matchesLibraryDate("not a date", { day: "", range: "today", now }), false);
});

test("cut: program change or finished AUTO counts as a cut", () => {
  const a = { connected: true, programInput: 1, transition: { inTransition: false } };
  assert.equal(cutHappened(a, { ...a, programInput: 2 }), true);
  const auto = { ...a, transition: { inTransition: true } };
  assert.equal(cutHappened(auto, a), true);
  assert.equal(cutHappened(a, a), false);
});

test("cut: nothing fires without a previous reading or with ATEM offline", () => {
  const a = { connected: true, programInput: 1, transition: { inTransition: false } };
  assert.equal(cutHappened(null, a), false);
  assert.equal(cutHappened(a, { ...a, connected: false, programInput: 2 }), false);
});
