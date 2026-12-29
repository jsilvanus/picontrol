import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { detectView, isDetectFeeds } from "../ui/src/detect-logic.ts";

const feed = (extra) => ({ config: { cameraId: "cam1" }, status: "active", ...extra });

describe("person detection state", () => {
  it("is off, running or unavailable", () => {
    assert.equal(detectView(feed({ status: "stopped" })).state, "off");
    assert.equal(detectView(null).state, "unavailable");
    const on = detectView(feed({ detection: "remote", people: 2 }));
    assert.equal(on.state, "on");
    assert.equal(on.text, "running on the operator PC, 2 people");
  });
  it("tells waiting from too busy, and a press then turns it off", () => {
    assert.equal(detectView(feed({ status: "waiting", waitReason: "pc-away" })).state, "waiting");
    const busy = detectView(feed({ status: "waiting", waitReason: "pc-busy" }));
    assert.equal(busy.state, "busy");
    assert.equal(busy.on, true);
  });
  it("keeps unknown apart from nobody", () => {
    assert.equal(detectView(feed({ people: 0 })).people, 0);
    assert.equal(detectView(feed({ people: null })).people, null);
    assert.equal(detectView(feed({ status: "waiting", people: 3 })).people, null);
  });
  it("accepts only a list of feeds", () => {
    assert.equal(isDetectFeeds([feed({})]), true);
    assert.equal(isDetectFeeds({ error: "x" }), false);
  });
});
