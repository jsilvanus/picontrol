// Pure helpers for the "Add content" panel: what a chosen file is and whether it can be uploaded.
import { MAX_SOUND_BYTES } from "./library.ts";

export type UploadKind = "sound" | "slides" | "image" | "video";

/** base64 adds a third, and the page, the gateway and piprogram accept 50 MB. */
export const MAX_FILE_BYTES = 35 * 1024 * 1024;

const EXTENSIONS: Record<UploadKind, readonly string[]> = {
  sound: ["wav", "mp3", "m4a", "aac", "ogg", "oga", "opus", "flac"],
  slides: ["pptx", "ppsx", "ppt", "pps", "odp", "pdf"],
  image: ["jpg", "jpeg", "png", "webp", "gif", "svg"],
  video: ["mp4", "m4v", "webm", "mov"]
};

const MIME: Record<string, string> = {
  wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", flac: "audio/flac",
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime"
};

function extensionOf(name: string): string {
  return /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
}

/** What a file is, from its type and name; null when the library cannot take it. */
export function detectKind(file: { name: string; type: string }): UploadKind | null {
  const ext = extensionOf(file.name);
  if (EXTENSIONS.slides.includes(ext)) return "slides";
  if (file.type.startsWith("audio/")) return "sound";
  for (const kind of ["sound", "image", "video"] as const) if (EXTENSIONS[kind].includes(ext)) return kind;
  return null;
}

/** The `accept` list of a file picker. */
export function acceptOf(kind: UploadKind): string {
  const list = EXTENSIONS[kind].map((e) => `.${e}`);
  return (kind === "sound" ? ["audio/*", ...list] : list).join(",");
}

export function mimeOf(file: { name: string; type: string }): string {
  return file.type || MIME[extensionOf(file.name)] || "application/octet-stream";
}

/** The kind of a chosen file, or why it cannot be used. */
export function checkUpload(file: { name: string; type: string; size: number }): { kind: UploadKind } | { problem: string } {
  const kind = detectKind(file);
  if (!kind) {
    const ext = extensionOf(file.name);
    if (ext === "heic" || ext === "heif") return { problem: "HEIC photos cannot be shown on the feeds. Save the photo as JPEG first." };
    if (ext === "key") return { problem: "Keynote files cannot be read. Export the slides as PowerPoint or PDF first." };
    return { problem: "This kind of file is not supported. Use sound, PowerPoint, PDF, image or video files." };
  }
  if (file.size <= 0) return { problem: "The file is empty." };
  const limit = kind === "sound" ? MAX_SOUND_BYTES : MAX_FILE_BYTES;
  if (file.size > limit) {
    const hint = kind === "video" ? " Upload the video to YouTube and add its link instead." : kind === "slides" ? " Compress the pictures in the file, or save it as PDF." : "";
    return { problem: `The file is too large (${Math.ceil(file.size / 1048576)} MB). The limit is ${limit / 1048576} MB.${hint}` };
  }
  return { kind };
}
