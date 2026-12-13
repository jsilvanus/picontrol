/**
 * Meter lease for the DSP page. The meter points are subscribed only while a live lease exists, so the page
 * holds one lease while it is open AND the document is visible, and gives it back when either stops being true.
 *
 * Lifecycle: create (POST, ttlMs 30000) -> renew every 10 s (POST with leaseId) -> release (DELETE).
 * A renew that answers 404 (the lease expired or was released elsewhere) creates a new lease. Other errors keep
 * the same lease and retry with backoff; the server expiry is the backstop when the page cannot release.
 * At most one lease per controller, and every request goes through the injected request function.
 *
 * Pure logic: request, timers and visibility are injected, so the lifecycle can be tested without a browser.
 */

export const METER_LEASE_TTL_MS = 30000;
export const METER_LEASE_RENEW_MS = 10000;
export const METER_LEASE_BACKOFF_MIN_MS = 2000;
export const METER_LEASE_BACKOFF_MAX_MS = 60000;

const LEASE_PATH = "/api/v1/dsp/meters/lease";

export interface LeaseApiResult {
  ok: boolean;
  status: number;
  body: unknown;
}

export interface MeterLeaseDeps {
  /** Normal request through the page's API client (create, renew and release). */
  request: (method: string, path: string, body?: unknown) => Promise<LeaseApiResult>;
  /** Best-effort request that outlives the page (fetch with keepalive), used on pagehide and beforeunload. */
  keepalive: (method: string, path: string) => void;
  /** True when the document is visible. */
  isVisible: () => boolean;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

export interface MeterLeaseController {
  /** The page is open (the DSP page is the selected page of the visible audio tab). */
  setPageOpen(open: boolean): void;
  /** Call on visibilitychange. */
  visibilityChanged(): void;
  /** Call on pagehide and beforeunload: releases with keepalive. */
  pageHide(): void;
  /** Current lease id, null when none is held. */
  readonly leaseId: string | null;
}

export function leaseBackoffMs(failures: number): number {
  const n = Math.max(1, failures);
  return Math.min(METER_LEASE_BACKOFF_MAX_MS, METER_LEASE_BACKOFF_MIN_MS * 2 ** (n - 1));
}

function leasePath(id: string): string {
  return `${LEASE_PATH}/${encodeURIComponent(id)}`;
}

function leaseIdOf(res: LeaseApiResult): string | null {
  const id = (res.body as { leaseId?: unknown } | null)?.leaseId;
  return res.ok && typeof id === "string" && id !== "" ? id : null;
}

export function createMeterLeaseController(deps: MeterLeaseDeps): MeterLeaseController {
  let open = false;
  let leaseId: string | null = null;
  let busy = false;
  let timer: unknown = null;
  let failures = 0;

  const wanted = (): boolean => open && deps.isVisible();

  function cancel(): void {
    if (timer !== null) {
      deps.clearTimer(timer);
      timer = null;
    }
  }

  function schedule(fn: () => void, ms: number): void {
    cancel();
    timer = deps.setTimer(() => {
      timer = null;
      fn();
    }, ms);
  }

  /** Gives the held lease back now (DELETE through the normal request path). */
  function releaseNow(): void {
    cancel();
    if (leaseId === null) return;
    const id = leaseId;
    leaseId = null;
    void deps.request("DELETE", leasePath(id));
  }

  /** Brings the state in line with wanted(). While a call is in flight, its settle step does this. */
  function sync(): void {
    if (busy) return;
    if (!wanted()) {
      releaseNow();
      return;
    }
    if (leaseId === null && timer === null) void acquire();
  }

  async function acquire(): Promise<void> {
    cancel();
    busy = true;
    const res = await deps.request("POST", LEASE_PATH, { ttlMs: METER_LEASE_TTL_MS });
    busy = false;
    const id = leaseIdOf(res);
    if (id === null) {
      failures++;
      if (wanted()) schedule(() => void acquire(), leaseBackoffMs(failures));
      return;
    }
    failures = 0;
    leaseId = id;
    if (!wanted()) {
      releaseNow();
      return;
    }
    schedule(() => void renew(), METER_LEASE_RENEW_MS);
  }

  async function renew(): Promise<void> {
    const id = leaseId;
    if (id === null) {
      sync();
      return;
    }
    busy = true;
    const res = await deps.request("POST", LEASE_PATH, { leaseId: id, ttlMs: METER_LEASE_TTL_MS });
    busy = false;
    if (leaseId !== id) {
      // Released while the renew was in flight (the release already went out)
      sync();
      return;
    }
    if (!wanted()) {
      releaseNow();
      return;
    }
    if (res.ok) {
      failures = 0;
      schedule(() => void renew(), METER_LEASE_RENEW_MS);
      return;
    }
    if (res.status === 404) {
      // Expired or released elsewhere: this page creates a new lease, the old id is gone
      leaseId = null;
      failures = 0;
      sync();
      return;
    }
    // Other error: keep the same lease (it lives until its ttl), retry the renew with backoff
    failures++;
    schedule(() => void renew(), leaseBackoffMs(failures));
  }

  return {
    setPageOpen(next: boolean): void {
      open = next;
      sync();
    },
    visibilityChanged(): void {
      sync();
    },
    pageHide(): void {
      cancel();
      if (leaseId === null) return;
      const id = leaseId;
      leaseId = null;
      deps.keepalive("DELETE", leasePath(id));
    },
    get leaseId(): string | null {
      return leaseId;
    }
  };
}
