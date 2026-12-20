import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { muteLeftText } from "../ui/src/timer-mute.ts";

describe("mute time left", () => {
  const now = Date.parse("2026-12-20T18:00:00Z");
  it("counts minutes, hours and days, rounding up to the next minute", () => {
    assert.equal(muteLeftText("2026-12-20T18:40:00Z", now), "40 min left");
    assert.equal(muteLeftText("2026-12-20T20:05:00Z", now), "2 h 05 min left");
    assert.equal(muteLeftText("2026-12-27T19:00:00Z", now), "7 d 1 h left");
    assert.equal(muteLeftText("2026-12-20T18:00:30Z", now), "1 min left");
  });
  it("is empty when the mute has ended or the time is missing", () => {
    assert.equal(muteLeftText("2026-12-20T17:59:00Z", now), "");
    assert.equal(muteLeftText(null, now), "");
    assert.equal(muteLeftText("not a date", now), "");
  });
});
