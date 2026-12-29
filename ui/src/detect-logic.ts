// Person detection (piperception, through pigateway): what a camera's state is and how it is told.

export type DetectState = "off" | "starting" | "on" | "waiting" | "busy" | "error" | "unavailable";
export type Placement = "operator-pc" | "operator-pc-or-pi";

/** One entry of GET /api/v1/perception/feeds. */
export interface DetectFeed {
  config: { cameraId: string };
  status: "stopped" | "starting" | "active" | "waiting" | "error";
  waitReason?: "pc-away" | "pc-busy" | "no-picture" | "job-failed";
  detection?: "local" | "remote";
  people?: number | null;
}

export interface DetectView {
  state: DetectState;
  /** The state in words, for screen readers and the tooltip. The button itself shows only colour. */
  text: string;
  /** People seen now; null when unknown, which is not the same as nobody. */
  people: number | null;
  /** Whether a press turns detection off. */
  on: boolean;
}

const WAIT_TEXT: Record<NonNullable<DetectFeed["waitReason"]>, string> = {
  "pc-away": "waiting for the operator PC",
  "pc-busy": "paused, the operator PC is too busy",
  "no-picture": "waiting, no picture from the camera",
  "job-failed": "waiting, the camera stream could not be read",
};

/** `feed` is null when the detection service could not be asked. */
export function detectView(feed: DetectFeed | null | undefined): DetectView {
  if (!feed) return { state: "unavailable", text: "not available", people: null, on: false };
  const people = feed.status === "active" && typeof feed.people === "number" ? feed.people : null;
  switch (feed.status) {
    case "stopped":
      return { state: "off", text: "off", people, on: false };
    case "starting":
      return { state: "starting", text: "starting", people, on: true };
    case "active": {
      const where = feed.detection === "local" ? "running on the Pi" : "running on the operator PC";
      const seen = people === null ? "number of people not known" : people === 1 ? "1 person" : `${people} people`;
      return { state: "on", text: `${where}, ${seen}`, people, on: true };
    }
    case "waiting":
      return {
        state: feed.waitReason === "pc-busy" ? "busy" : "waiting",
        text: WAIT_TEXT[feed.waitReason ?? "pc-away"],
        people,
        on: true,
      };
    default:
      return { state: "error", text: "failed", people, on: false };
  }
}

export function isDetectFeeds(body: unknown): body is DetectFeed[] {
  return Array.isArray(body) && body.every((f) => typeof (f as DetectFeed)?.config?.cameraId === "string");
}
