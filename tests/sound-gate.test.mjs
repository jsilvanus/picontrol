import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  errorMessage,
  formatZones,
  gateModeFor,
  isGateDisabled,
  isGateOn,
  isHardOff,
  isWriteProposal,
  nextConfirmStep,
  requiredCount
} from "../ui/src/sound-gate.ts";

const pa = { changeId: "c1", restatementHash: "h1", requiredConfirmations: 2 };
const single = { changeId: "c2", restatementHash: "h2", requiredConfirmations: 1 };

describe("sound write gate helpers", () => {
  it("maps soft gate modes for the DSP and AGC layers", () => {
    assert.equal(gateModeFor("dsp", true), "confirm");
    assert.equal(gateModeFor("dsp", false), "off");
    assert.equal(gateModeFor("agc", true), "bypass");
    assert.equal(gateModeFor("agc", false), "off");
    assert.equal(isGateOn("dsp", "confirm"), true);
    assert.equal(isGateOn("dsp", "bypass"), false);
    assert.equal(isGateOn("agc", "bypass"), true);
    assert.equal(isGateOn("agc", "off"), false);
  });

  it("detects a hard-off layer", () => {
    assert.equal(isHardOff({ hard: "off", soft: "off", effective: "off" }), true);
    assert.equal(isHardOff({ hard: "confirm", soft: "off", effective: "off" }), false);
  });

  it("recognises 202 proposals and 403 dsp_write_disabled", () => {
    assert.equal(isWriteProposal(pa), true);
    assert.equal(isWriteProposal({ error: "dsp_write_disabled" }), false);
    assert.equal(isWriteProposal(null), false);
    assert.equal(isGateDisabled(403, { error: "dsp_write_disabled" }), true);
    assert.equal(isGateDisabled(409, { error: "hard_gate_off" }), false);
    assert.equal(isGateDisabled(403, "forbidden"), false);
  });

  it("needs double confirmation for pa zones, first without hash", () => {
    assert.equal(requiredCount(pa), 2);
    assert.equal(requiredCount(single), 1);
    assert.equal(requiredCount({ changeId: "x", restatementHash: "y", requiresDoubleConfirmation: true }), 2);
    assert.deepEqual(nextConfirmStep(pa, 0), { step: 1, sendHash: false, label: "Vahvista (1/2)" });
    assert.deepEqual(nextConfirmStep(pa, 1), { step: 2, sendHash: true, label: "Vahvista PA-muutos (2/2)" });
    assert.equal(nextConfirmStep(pa, 2), null);
  });

  it("confirms single-step proposals with the hash", () => {
    assert.deepEqual(nextConfirmStep(single, 0), { step: 1, sendHash: true, label: "Vahvista" });
    assert.equal(nextConfirmStep(single, 1), null);
  });

  it("formats zones and error text", () => {
    assert.equal(formatZones(["pa", "stream"]), "pa, stream");
    assert.equal(formatZones(undefined), "");
    assert.equal(errorMessage(409, { error: "hard_gate_off" }, ""), "hard_gate_off");
    assert.equal(errorMessage(409, { message: "Relay refused" }, ""), "Relay refused");
    assert.equal(errorMessage(502, null, " upstream down \n"), "upstream down");
    assert.equal(errorMessage(500, null, ""), "HTTP 500");
  });
});

import {
  feedbackModeOptions,
  detectorSetBody,
  feedbackSetBody,
  guardCoverage,
  isFeedbackGuardState,
  needsArmingConfirm
} from "../ui/src/sound-gate.ts";

describe("PA feedback guard helpers", () => {
  it("offers only modes at or below the hard layer", () => {
    assert.deepEqual(feedbackModeOptions("off"), ["off"]);
    assert.deepEqual(feedbackModeOptions("alert"), ["off", "alert"]);
    assert.deepEqual(feedbackModeOptions("mute"), ["off", "alert", "mute"]);
    assert.deepEqual(feedbackModeOptions("garbage"), ["off"]);
  });

  it("only moving to mute counts as arming", () => {
    assert.equal(needsArmingConfirm("alert", "mute"), true);
    assert.equal(needsArmingConfirm("off", "mute"), true);
    assert.equal(needsArmingConfirm("mute", "mute"), false);
    assert.equal(needsArmingConfirm("mute", "alert"), false);
  });

  it("sends the restatement only when given", () => {
    assert.deepEqual(feedbackSetBody("alert"), { mode: "alert" });
    assert.deepEqual(feedbackSetBody("mute", "text"), { mode: "mute", restatement: "text" });
  });

  it("recognises the guard state body", () => {
    assert.equal(isFeedbackGuardState({ hard: "alert", soft: "off", effective: "off", mutedByGuard: false, mutedAt: null }), true);
    assert.equal(isFeedbackGuardState({ hard: "alert", soft: "off", effective: "off" }), false);
  });
});

describe("PA feedback guard coverage", () => {
  it("detector follows the switch: on for alert or mute, off for off", () => {
    assert.deepEqual(detectorSetBody("alert"), { enabled: true });
    assert.deepEqual(detectorSetBody("mute"), { enabled: true });
    assert.deepEqual(detectorSetBody("off"), { enabled: false });
  });

  it("shows when nothing is listening", () => {
    assert.equal(guardCoverage("off", null).ok, true);
    assert.equal(guardCoverage("alert", { enabled: true }).ok, true);
    assert.equal(guardCoverage("alert", { enabled: false }).ok, false);
    assert.equal(guardCoverage("mute", null).ok, false);
    assert.match(guardCoverage("alert", { enabled: false }).message, /off/);
  });
});
