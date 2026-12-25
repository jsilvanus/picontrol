import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { ensureUiSession, registerPinPromptHandler } from "../ui/src/ui-access.ts";
import { refusedCommandText } from "../ui/src/command-error.ts";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const json = (status, body) => new Response(JSON.stringify(body), { status });

describe("login on a same-origin page (empty base)", () => {
  it("asks for a login on 401 and returns the session read after it", async () => {
    let loggedIn = false;
    let prompts = 0;
    globalThis.fetch = async () => loggedIn ? json(200, { role: "relay", listener: "relay" }) : json(401, {});
    registerPinPromptHandler(async (base, mandatory) => {
      prompts++;
      assert.equal(base, "");
      assert.equal(mandatory, true);
      loggedIn = true;
      return { role: "relay", auth: "pin" };
    });
    const session = await ensureUiSession("");
    assert.equal(prompts, 1);
    assert.equal(session.listener, "relay");
  });

  it("stays locked on a gateway error or without a network", async () => {
    let prompts = 0;
    registerPinPromptHandler(async () => { prompts++; return null; });
    globalThis.fetch = async () => json(502, {});
    assert.equal(await ensureUiSession(""), null);
    globalThis.fetch = async () => { throw new Error("offline"); };
    assert.equal(await ensureUiSession(""), null);
    assert.equal(prompts, 2);
  });

  it("does not ask when there is no login endpoint", async () => {
    globalThis.fetch = async () => json(404, {});
    registerPinPromptHandler(async () => { throw new Error("must not prompt"); });
    assert.deepEqual(await ensureUiSession(""), { role: "local" });
  });
});

describe("refused command text", () => {
  it("names a missing login and a missing right", async () => {
    assert.equal(await refusedCommandText(json(401, {}), "Zoom command failed"), "Zoom command failed: sign in first");
    assert.equal(await refusedCommandText(json(403, {}), "Zoom command failed"), "Zoom command failed: not allowed with this login");
  });

  it("shows the status and the gateway's message otherwise", async () => {
    assert.equal(await refusedCommandText(json(502, { error: { message: "camera busy" } }), "PTZ Move failed"), "PTZ Move failed (502: camera busy)");
    assert.equal(await refusedCommandText(new Response("x", { status: 500 }), "PTZ Move failed"), "PTZ Move failed (500)");
  });
});
