import test from "node:test";
import assert from "node:assert/strict";
import {
  createMeterLeaseController,
  leaseBackoffMs,
  METER_LEASE_RENEW_MS,
  METER_LEASE_TTL_MS
} from "../ui/src/dsp-meter-lease.ts";

const LEASE_PATH = "/api/v1/dsp/meters/lease";

// Fake clock, request and visibility. Timers fire in order when advance() moves the clock.
function harness({ visible = true } = {}) {
  let seq = 0;
  const env = {
    visible,
    now: 0,
    calls: [],
    keepalives: [],
    timers: [],
    timerIds: 0,
    respond(method, path, body) {
      if (method === "POST" && body?.leaseId === undefined) {
        seq++;
        return { ok: true, status: 201, body: { leaseId: `L${seq}`, expiresAt: "2026-12-13T10:00:30Z" } };
      }
      if (method === "POST") return { ok: true, status: 200, body: { leaseId: body.leaseId, expiresAt: "2026-12-13T10:00:30Z" } };
      return { ok: true, status: 200, body: { released: path.split("/").pop() } };
    },
    async flush() {
      for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve));
    },
    async advance(ms) {
      const end = env.now + ms;
      for (;;) {
        const due = env.timers
          .filter((t) => !t.cancelled && t.at <= end)
          .sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!due) break;
        env.now = due.at;
        due.cancelled = true;
        due.fn();
        await env.flush();
      }
      env.now = end;
    }
  };
  env.ctrl = createMeterLeaseController({
    request: async (method, path, body) => {
      env.calls.push({ method, path, body });
      return env.respond(method, path, body);
    },
    keepalive: (method, path) => env.keepalives.push({ method, path }),
    isVisible: () => env.visible,
    setTimer: (fn, ms) => {
      const t = { at: env.now + ms, fn, id: ++env.timerIds, cancelled: false };
      env.timers.push(t);
      return t;
    },
    clearTimer: (t) => {
      if (t) t.cancelled = true;
    }
  });
  return env;
}

function sent(env) {
  return env.calls.map((c) => `${c.method} ${c.path}${c.body?.leaseId ? ` ${c.body.leaseId}` : ""}`);
}

test("a closed page takes no lease and sends nothing", async () => {
  const env = harness();
  env.ctrl.setPageOpen(false);
  await env.flush();
  await env.advance(60000);
  assert.deepEqual(env.calls, []);
  assert.equal(env.ctrl.leaseId, null);
});

test("an open, visible page creates one lease with the 30 s ttl", async () => {
  const env = harness();
  env.ctrl.setPageOpen(true);
  await env.flush();
  assert.deepEqual(env.calls[0], { method: "POST", path: LEASE_PATH, body: { ttlMs: 30000 } });
  assert.equal(env.ctrl.leaseId, "L1");
  assert.equal(METER_LEASE_TTL_MS, 30000);
});

test("the held lease is renewed every ~10 s with its id and the same ttl", async () => {
  const env = harness();
  env.ctrl.setPageOpen(true);
  await env.flush();
  await env.advance(METER_LEASE_RENEW_MS);
  assert.deepEqual(env.calls[1], { method: "POST", path: LEASE_PATH, body: { leaseId: "L1", ttlMs: 30000 } });
  await env.advance(METER_LEASE_RENEW_MS);
  assert.deepEqual(sent(env), [
    `POST ${LEASE_PATH}`,
    `POST ${LEASE_PATH} L1`,
    `POST ${LEASE_PATH} L1`
  ]);
  assert.equal(env.ctrl.leaseId, "L1");
});

test("closing the page releases with DELETE and stops renewing", async () => {
  const env = harness();
  env.ctrl.setPageOpen(true);
  await env.flush();
  env.ctrl.setPageOpen(false);
  await env.flush();
  assert.equal(env.calls.at(-1).method, "DELETE");
  assert.equal(env.calls.at(-1).path, `${LEASE_PATH}/L1`);
  assert.equal(env.ctrl.leaseId, null);
  const before = env.calls.length;
  await env.advance(120000);
  assert.equal(env.calls.length, before);
});

test("hiding the document releases the lease, and no renewal runs while hidden", async () => {
  const env = harness();
  env.ctrl.setPageOpen(true);
  await env.flush();
  env.visible = false;
  env.ctrl.visibilityChanged();
  await env.flush();
  assert.deepEqual(sent(env), [`POST ${LEASE_PATH}`, `DELETE ${LEASE_PATH}/L1`]);
  await env.advance(60000);
  assert.equal(env.calls.length, 2);
});

test("showing the document again re-acquires a lease while the page is open", async () => {
  const env = harness();
  env.ctrl.setPageOpen(true);
  await env.flush();
  env.visible = false;
  env.ctrl.visibilityChanged();
  await env.flush();
  env.visible = true;
  env.ctrl.visibilityChanged();
  await env.flush();
  assert.deepEqual(env.calls.at(-1), { method: "POST", path: LEASE_PATH, body: { ttlMs: 30000 } });
  assert.equal(env.ctrl.leaseId, "L2");
});

test("a hidden document never takes a lease when the page opens", async () => {
  const env = harness({ visible: false });
  env.ctrl.setPageOpen(true);
  await env.flush();
  assert.deepEqual(env.calls, []);
  env.visible = true;
  env.ctrl.visibilityChanged();
  await env.flush();
  assert.equal(env.ctrl.leaseId, "L1");
});

test("a renew answered with 404 creates a new lease", async () => {
  const env = harness();
  env.ctrl.setPageOpen(true);
  await env.flush();
  const respond = env.respond;
  env.respond = (method, path, body) =>
    body?.leaseId ? { ok: false, status: 404, body: { error: "unknown_lease" } } : respond.call(env, method, path, body);
  await env.advance(METER_LEASE_RENEW_MS);
  env.respond = respond;
  await env.flush();
  assert.deepEqual(sent(env).slice(1), [
    `POST ${LEASE_PATH} L1`,
    `POST ${LEASE_PATH}`
  ]);
  assert.equal(env.ctrl.leaseId, "L2");
});

test("failed creates back off (2 s, 4 s, 8 s) and never send a renew without an id", async () => {
  const env = harness();
  const respond = env.respond;
  env.respond = () => ({ ok: false, status: 500, body: null });
  env.ctrl.setPageOpen(true);
  await env.flush();
  assert.equal(env.calls.length, 1);
  await env.advance(1999);
  assert.equal(env.calls.length, 1);
  await env.advance(1);
  assert.equal(env.calls.length, 2);
  await env.advance(3999);
  assert.equal(env.calls.length, 2);
  await env.advance(1);
  assert.equal(env.calls.length, 3);
  await env.advance(8000);
  assert.equal(env.calls.length, 4);
  assert.ok(env.calls.every((c) => c.body?.leaseId === undefined));
  env.respond = respond;
  await env.advance(16000);
  assert.equal(env.ctrl.leaseId, "L1");
});

test("backoff doubles from 2 s and is capped at 60 s", () => {
  assert.equal(leaseBackoffMs(1), 2000);
  assert.equal(leaseBackoffMs(2), 4000);
  assert.equal(leaseBackoffMs(3), 8000);
  assert.equal(leaseBackoffMs(10), 60000);
});

test("a renew error keeps the same lease and retries the renew with backoff", async () => {
  const env = harness();
  env.ctrl.setPageOpen(true);
  await env.flush();
  const respond = env.respond;
  env.respond = (method, path, body) =>
    body?.leaseId ? { ok: false, status: 503, body: null } : respond.call(env, method, path, body);
  await env.advance(METER_LEASE_RENEW_MS);
  assert.equal(env.ctrl.leaseId, "L1");
  await env.advance(2000);
  const renews = env.calls.filter((c) => c.body?.leaseId === "L1");
  assert.equal(renews.length, 2);
  assert.equal(env.calls.filter((c) => c.body?.leaseId === undefined).length, 1);
  env.respond = respond;
});

test("never more than one lease per page, however often the state flips while a call is in flight", async () => {
  const env = harness();
  env.ctrl.setPageOpen(true);
  env.ctrl.setPageOpen(true);
  env.ctrl.visibilityChanged();
  env.ctrl.visibilityChanged();
  await env.flush();
  assert.equal(env.calls.filter((c) => c.method === "POST" && c.body?.leaseId === undefined).length, 1);
  await env.advance(METER_LEASE_RENEW_MS * 3);
  assert.equal(env.calls.filter((c) => c.method === "POST" && c.body?.leaseId === undefined).length, 1);
});

test("hiding while the create is in flight releases the lease once it arrives", async () => {
  const env = harness();
  env.ctrl.setPageOpen(true);
  env.visible = false;
  env.ctrl.visibilityChanged();
  await env.flush();
  assert.deepEqual(sent(env), [`POST ${LEASE_PATH}`, `DELETE ${LEASE_PATH}/L1`]);
  assert.equal(env.ctrl.leaseId, null);
  await env.advance(60000);
  assert.equal(env.calls.length, 2);
});

test("a page hide releases with keepalive, not a normal request, and renewal stops", async () => {
  const env = harness();
  env.ctrl.setPageOpen(true);
  await env.flush();
  env.ctrl.pageHide();
  assert.deepEqual(env.keepalives, [{ method: "DELETE", path: `${LEASE_PATH}/L1` }]);
  assert.equal(env.ctrl.leaseId, null);
  env.ctrl.pageHide();
  assert.equal(env.keepalives.length, 1);
  const before = env.calls.length;
  await env.advance(60000);
  assert.equal(env.calls.length, before);
  assert.ok(env.calls.every((c) => c.method !== "DELETE"));
});

test("a release after a hide does not send a second DELETE for the same lease", async () => {
  const env = harness();
  env.ctrl.setPageOpen(true);
  await env.flush();
  env.ctrl.pageHide();
  env.ctrl.setPageOpen(false);
  await env.flush();
  assert.equal(env.calls.filter((c) => c.method === "DELETE").length, 0);
});
