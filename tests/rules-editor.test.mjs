import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  documentId,
  documentText,
  newRuleDocument,
  parseRuleDocument,
  saveRequest,
  validateRequest
} from "../ui/src/rules-logic.ts";

describe("rule editor helpers", () => {
  it("the new-rule template is dry, not armed, and uses only emit (no contact, no device)", () => {
    const doc = newRuleDocument();
    assert.equal(doc.mode, "dry");
    assert.equal(doc.armed, false);
    assert.deepEqual(doc.then, [{ type: "emit", data: {} }]);
    assert.equal(documentId(doc), "new-rule");
    assert.equal(parseRuleDocument(documentText(doc)).ok, true);
  });

  it("parses JSON and checks the id shape before anything is sent", () => {
    assert.equal(parseRuleDocument("{not json").ok, false);
    assert.equal(parseRuleDocument("[]").ok, false);
    assert.equal(parseRuleDocument('{"name":"x"}').ok, false);
    assert.equal(parseRuleDocument('{"id":"Bad Id"}').ok, false);
    assert.equal(parseRuleDocument('{"id":"stream-down"}').ok, true);
  });

  it("creates with POST and replaces with PUT on the rule's own path", () => {
    const doc = { id: "stream-down", mode: "dry" };
    assert.deepEqual(saveRequest(doc, true), { method: "POST", path: "/api/v1/rules", body: doc });
    assert.deepEqual(saveRequest(doc, false), { method: "PUT", path: "/api/v1/rules/stream-down", body: doc });
    assert.throws(() => saveRequest({ id: "../x" }, false));
  });

  it("validates with POST /api/v1/rules/validate and sends the document as the body", () => {
    const doc = { id: "stream-down" };
    assert.deepEqual(validateRequest(doc), { method: "POST", path: "/api/v1/rules/validate", body: doc });
  });
});
