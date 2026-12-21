import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BOTTOM_BAR_TABS,
  defaultBottomBar,
  inBottomBar,
  parseBottomBar,
  setBottomTab
} from "../ui/src/bottom-bar.ts";

describe("bottom bar choice", () => {
  const DEFAULT_BAR = BOTTOM_BAR_TABS.filter((tab) => tab !== "multiview");

  it("defaults to every button except Multiview, in the fixed order", () => {
    assert.deepEqual(defaultBottomBar(), DEFAULT_BAR);
    assert.deepEqual(parseBottomBar(null), DEFAULT_BAR);
    assert.deepEqual(parseBottomBar(""), DEFAULT_BAR);
  });

  it("falls back to the default for unreadable or non-list values", () => {
    assert.deepEqual(parseBottomBar("{not json"), DEFAULT_BAR);
    assert.deepEqual(parseBottomBar('{"sound":true}'), DEFAULT_BAR);
  });

  it("keeps the stored tabs in the fixed order, drops unknown names, and always keeps outputs", () => {
    assert.deepEqual(parseBottomBar('["status","sound","bogus",3]'), ["outputs", "sound", "status"]);
    assert.deepEqual(parseBottomBar("[]"), ["outputs"]);
  });

  it("toggles one tab on and off; outputs cannot be turned off", () => {
    let prefs = setBottomTab(defaultBottomBar(), "radio", false);
    assert.equal(inBottomBar(prefs, "radio"), false);
    assert.equal(inBottomBar(prefs, "sound"), true);
    prefs = setBottomTab(prefs, "radio", true);
    assert.deepEqual(prefs, DEFAULT_BAR);
    prefs = setBottomTab(prefs, "multiview", true);
    assert.equal(inBottomBar(prefs, "multiview"), true);
    assert.deepEqual(setBottomTab(["outputs"], "outputs", false), ["outputs"]);
  });

  it("ignores a toggle for a name that is not a bottom tab", () => {
    assert.deepEqual(setBottomTab(["outputs", "sound"], "timer", true), ["outputs", "sound"]);
  });
});
