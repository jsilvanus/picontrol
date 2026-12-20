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
  it("defaults to every button, in the fixed order", () => {
    assert.deepEqual(defaultBottomBar(), [...BOTTOM_BAR_TABS]);
    assert.deepEqual(parseBottomBar(null), [...BOTTOM_BAR_TABS]);
    assert.deepEqual(parseBottomBar(""), [...BOTTOM_BAR_TABS]);
  });

  it("falls back to the default for unreadable or non-list values", () => {
    assert.deepEqual(parseBottomBar("{not json"), [...BOTTOM_BAR_TABS]);
    assert.deepEqual(parseBottomBar('{"sound":true}'), [...BOTTOM_BAR_TABS]);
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
    assert.deepEqual(prefs, [...BOTTOM_BAR_TABS]);
    assert.deepEqual(setBottomTab(["outputs"], "outputs", false), ["outputs"]);
  });

  it("ignores a toggle for a name that is not a bottom tab", () => {
    assert.deepEqual(setBottomTab(["outputs", "sound"], "timer", true), ["outputs", "sound"]);
  });
});
