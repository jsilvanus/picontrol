// "Add content" in the Library: one place to record or upload a sound, and to add slides, images, videos, YouTube links
// and hymns. It keeps its own form state and returns HTML; the library page owns the root element and passes events on.
import { PipgmError, type PipgmClient } from "./api";
import {
  composeHymnNumber, extensionForMime, normalizeType, pickRecorderMime, recordingFilename, recordingSupport, titleFromFilename,
  typeLabel, type RecordingSupport
} from "./library";
import type { Hymnal, LibraryItem } from "./types";
import { acceptOf, checkUpload, mimeOf, type UploadKind } from "./uploads";

type AddKind = UploadKind | "youtube" | "hymn";

interface PendingFile {
  id: number;
  blob: Blob;
  filename: string;
  mime: string;
  kind: UploadKind;
  recorded: boolean;
  title: string;
  type: string;
  /** Object URL for the preview on this device. */
  url: string;
  state: "waiting" | "uploading" | "failed";
  error?: string;
}

export interface AddPanelContext {
  client: PipgmClient;
  render: (force?: boolean) => void;
  /** Shows a problem above the page. */
  warn: (title: string, next: string) => void;
  showError: (error: unknown) => void;
  /** Items reached the library. */
  saved: (items: LibraryItem[]) => void;
  /** Asks whether an item without a use date is a permanent asset, then runs the add. */
  confirmPermanent: (run: () => void) => void;
  hymnals: () => Hymnal[];
  types: () => string[];
}

const TILES: ReadonlyArray<{ kind: AddKind; label: string; icon: string }> = [
  { kind: "sound", label: "Sound", icon: "mic" },
  { kind: "slides", label: "Slides", icon: "slideshow" },
  { kind: "image", label: "Image", icon: "image" },
  { kind: "video", label: "Video", icon: "movie" },
  { kind: "youtube", label: "YouTube", icon: "smart_display" },
  { kind: "hymn", label: "Hymn or song", icon: "music_note" }
];

const FILE_HELP: Record<UploadKind, { button: string; help: string }> = {
  sound: { button: "Choose sound files", help: "wav, mp3, m4a, ogg, flac… up to 30 MB. Adding a sound plays nothing." },
  slides: { button: "Choose PowerPoint or PDF", help: "pptx, ppsx, ppt, odp or pdf, up to 35 MB. Each slide becomes a picture; animations and videos inside the file are not played." },
  image: { button: "Choose images", help: "jpg, png, webp, gif or svg, up to 35 MB." },
  video: { button: "Choose video files", help: "mp4, webm or mov, up to 35 MB. For a longer video, add a YouTube link." }
};

const INPUT = "h-10 px-3 rounded-lg bg-surface-container-highest font-body-sm";
const BTN = "h-10 px-3 rounded-lg bg-surface-container-highest font-label-md";
const BTN_PRIMARY = "h-10 px-3 rounded-lg bg-primary text-on-primary font-label-md font-bold";
const HINT = "font-label-sm text-[11px] text-on-surface-variant";
const MAX_RECORDING_SECONDS = 15 * 60;

function esc(value: unknown): string {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function readBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file"));
    reader.readAsDataURL(blob);
  });
}

function support(): RecordingSupport {
  return recordingSupport({
    isSecureContext: window.isSecureContext,
    hasGetUserMedia: !!navigator.mediaDevices?.getUserMedia,
    hasMediaRecorder: typeof MediaRecorder !== "undefined"
  });
}

const emptyForm = () => ({ youtube: "", youtubeTitle: "", hymnal: "VK", hymnNumber: "", hymnTitle: "", hymnText: "" });

export function createAddPanel(ctx: AddPanelContext) {
  let open: AddKind | null = null;
  let files: PendingFile[] = [];
  let useAt = "";
  let form = emptyForm();
  let busy = false;
  let recording: { recorder: MediaRecorder; tick: number } | null = null;
  let nextId = 1;

  function removeFile(id: number): void {
    const gone = files.find((f) => f.id === id);
    if (gone) URL.revokeObjectURL(gone.url);
    files = files.filter((f) => f.id !== id);
  }

  function push(blob: Blob, filename: string, mime: string, kind: UploadKind, recorded = false): void {
    files.push({
      id: nextId++, blob, filename, mime, kind, recorded, title: recorded ? "" : titleFromFilename(filename), type: "",
      url: URL.createObjectURL(blob), state: "waiting"
    });
    open = kind;
  }

  function addFiles(list: readonly File[]): void {
    const problems: string[] = [];
    for (const file of list) {
      const check = checkUpload(file);
      if ("problem" in check) problems.push(`${file.name}: ${check.problem}`);
      else push(file, file.name, mimeOf(file), check.kind);
    }
    if (problems.length) ctx.warn(problems.length === 1 ? "Cannot use this file" : "Some files cannot be used", problems.join(" "));
    ctx.render(true);
  }

  async function startRecording(): Promise<void> {
    const can = support();
    if (!can.ok) { ctx.warn("Cannot record here", can.reason ?? ""); return; }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      ctx.warn("The microphone is not available", "Allow microphone access for this page in the browser, or choose a sound file instead.");
      return;
    }
    const release = () => stream.getTracks().forEach((track) => track.stop());
    const mime = pickRecorderMime((m) => MediaRecorder.isTypeSupported(m)) ?? "";
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    } catch {
      release();
      ctx.warn("Recording is not supported", "This browser cannot record in a usable format. Choose a sound file instead.");
      return;
    }
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = () => {
      release();
      if (recording) window.clearInterval(recording.tick);
      recording = null;
      const type = recorder.mimeType || mime || "audio/webm";
      const blob = new Blob(chunks, { type });
      if (blob.size) push(blob, recordingFilename(new Date(), type), type, "sound", true);
      else ctx.warn("Nothing was recorded", "Check the microphone and try again.");
      ctx.render(true);
    };
    const startedAt = Date.now();
    const tick = window.setInterval(() => {
      const secs = Math.floor((Date.now() - startedAt) / 1000);
      const el = document.querySelector("[data-rec-elapsed]");
      if (el) el.textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
      if (secs >= MAX_RECORDING_SECONDS) stopRecording();
    }, 500);
    recording = { recorder, tick };
    recorder.start(1000);
    ctx.render(true);
  }

  function stopRecording(): void {
    if (recording && recording.recorder.state !== "inactive") recording.recorder.stop();
  }

  async function upload(f: PendingFile): Promise<LibraryItem> {
    const dataBase64 = await readBase64(f.blob);
    const type = normalizeType(f.type);
    const common = { filename: f.filename, dataBase64, title: f.title.trim(), ...(type ? { type } : {}), ...(useAt ? { useAt } : {}) };
    if (f.kind === "slides") return ctx.client.uploadSlides(common);
    if (f.kind === "sound") {
      const filename = /\.[a-z0-9]+$/i.test(f.filename) ? f.filename : `${f.filename}.${extensionForMime(f.mime)}`;
      return ctx.client.uploadSound({ ...common, filename, mimeType: f.mime, recorded: f.recorded });
    }
    return ctx.client.uploadPicture(f.kind, { ...common, mimeType: f.mime });
  }

  /** One file at a time; a file that fails stays in the list with its reason and does not stop the others. */
  async function saveFiles(): Promise<void> {
    if (busy) return;
    busy = true;
    const done: LibraryItem[] = [];
    for (const f of [...files]) {
      if (!files.includes(f)) continue;
      f.state = "uploading";
      delete f.error;
      ctx.render(true);
      try {
        done.push(await upload(f));
        removeFile(f.id);
      } catch (error) {
        f.state = "failed";
        f.error = error instanceof PipgmError && error.status === 413 ? "The file is too large for the server."
          : error instanceof Error && error.message ? error.message : "The upload failed.";
      }
    }
    busy = false;
    if (!files.length) { useAt = ""; open = null; }
    if (done.length) ctx.saved(done);
    ctx.render(true);
  }

  /** Saves a link or a hymn. The form is kept when it fails. */
  async function saveForm(add: () => Promise<LibraryItem>): Promise<void> {
    if (busy) return;
    busy = true;
    ctx.render(true);
    try {
      const item = await add();
      if (useAt) await ctx.client.setUseAt(item.id, useAt);
      form = { ...emptyForm(), hymnal: form.hymnal };
      useAt = "";
      ctx.saved([item]);
    } catch (error) {
      ctx.showError(error);
    }
    busy = false;
    ctx.render(true);
  }

  function save(): void {
    let run: () => void;
    if (open === "youtube") {
      const link = form.youtube.trim();
      if (!link) { ctx.warn("The link is empty", "Paste the address of the YouTube video."); return; }
      run = () => void saveForm(() => ctx.client.addYoutube(link, form.youtubeTitle.trim() || undefined));
    } else if (open === "hymn") {
      const typed = form.hymnNumber.trim();
      const title = form.hymnTitle.trim() || (typed ? `Virsi ${typed}` : "");
      const text = form.hymnText.trim();
      if (!title || !text) { ctx.warn("Hymn needs a title and text", "Fill in the title (or number) and paste the stanzas."); return; }
      run = () => void saveForm(() => ctx.client.addHymn(title, composeHymnNumber(form.hymnal, typed), text));
    } else {
      const unnamed = files.find((f) => !f.title.trim());
      if (unnamed) { ctx.warn("A title is missing", `Give a title to ${unnamed.recorded ? "the recording" : unnamed.filename}.`); return; }
      run = () => void saveFiles();
    }
    if (useAt) run();
    else ctx.confirmPermanent(run);
  }

  function renderFile(f: PendingFile): string {
    const preview = f.kind === "sound" ? `<audio controls src="${esc(f.url)}" class="w-full" aria-label="Preview on this device"></audio>`
      : f.kind === "image" ? `<img src="${esc(f.url)}" alt="" class="max-h-32 rounded-md object-contain self-start">`
      : f.kind === "video" ? `<video controls preload="metadata" playsinline src="${esc(f.url)}" class="max-h-40 rounded-md bg-black self-start" aria-label="Preview on this device"></video>` : "";
    const locked = f.state === "uploading" ? "disabled" : "";
    const icon = TILES.find((t) => t.kind === f.kind)?.icon ?? "article";
    return `<li class="flex flex-col gap-2 p-2 rounded-lg bg-surface-container" data-add-item="${f.id}">
      <div class="flex items-center gap-2"><span class="material-symbols-outlined text-on-surface-variant">${icon}</span>
        <span class="flex-1 min-w-0 truncate font-label-sm text-on-surface-variant">${f.recorded ? "Recording" : esc(f.filename)}</span>
        ${f.state === "uploading" ? `<span class="font-label-sm text-primary" role="status">Uploading…</span>` : `<button type="button" data-action="add-remove" data-file="${f.id}" aria-label="Remove ${esc(f.filename)}" class="h-9 w-9 rounded-md bg-surface-container-highest"><span class="material-symbols-outlined">close</span></button>`}</div>
      ${preview}
      <div class="flex gap-2 flex-wrap">
        <input data-add-file="${f.id}" data-field="title" value="${esc(f.title)}" maxlength="200" placeholder="Title" aria-label="Title" ${locked} class="${INPUT} flex-1 min-w-[10rem]">
        <input data-add-file="${f.id}" data-field="type" value="${esc(f.type)}" list="add-types" placeholder="Type (default ${esc(typeLabel(f.kind).toLowerCase())})" aria-label="Library type" ${locked} class="${INPUT} w-48">
      </div>
      ${f.error ? `<div role="alert" class="font-label-sm text-error">${esc(f.error)}</div>` : ""}
    </li>`;
  }

  function renderFiles(kind: UploadKind): string {
    if (recording) {
      return `<div class="flex items-center gap-3"><span class="inline-block w-3 h-3 rounded-full bg-error animate-pulse" aria-hidden="true"></span>
        <span class="font-body-md">Recording <span data-rec-elapsed>0:00</span></span>
        <button type="button" data-action="add-record-stop" class="${BTN_PRIMARY}">Stop</button></div>`;
    }
    const can = support();
    const record = kind !== "sound" ? "" : `<button type="button" data-action="add-record" ${can.ok ? "" : "disabled"} class="${BTN} inline-flex items-center gap-1 ${can.ok ? "" : "opacity-50"}"><span class="material-symbols-outlined">mic</span>Record sound</button>`;
    return `<div class="flex gap-2 flex-wrap items-center">${record}
        <label class="${BTN} inline-flex items-center gap-1 cursor-pointer focus-within:outline focus-within:outline-2"><span class="material-symbols-outlined">upload_file</span>${FILE_HELP[kind].button}<input type="file" multiple data-add-files accept="${acceptOf(kind)}" class="sr-only"></label>
        <span class="${HINT}">or drop files here</span></div>
      <div class="${HINT}">${FILE_HELP[kind].help}</div>
      ${kind === "sound" && !can.ok ? `<div class="${HINT}">${esc(can.reason)}</div>` : ""}`;
  }

  function renderYoutube(): string {
    return `<div class="flex gap-2 flex-wrap">
      <input data-add="youtube" type="url" value="${esc(form.youtube)}" placeholder="YouTube link" aria-label="YouTube link" class="${INPUT} flex-1 min-w-[14rem]">
      <input data-add="youtubeTitle" value="${esc(form.youtubeTitle)}" maxlength="200" placeholder="Title (optional)" aria-label="Title" class="${INPUT} flex-1 min-w-[10rem]"></div>`;
  }

  function renderHymn(): string {
    return `<div class="flex gap-2 flex-wrap items-start">
      <select data-add="hymnal" aria-label="Hymnal" class="${INPUT}">${ctx.hymnals().map((h) => `<option value="${esc(h.prefix)}" title="${esc(h.name)}" ${h.prefix === form.hymnal ? "selected" : ""}>${esc(h.prefix)} · ${esc(h.name.length > 24 ? `${h.name.slice(0, 22)}…` : h.name)}</option>`).join("")}</select>
      <input data-add="hymnNumber" value="${esc(form.hymnNumber)}" placeholder="Number" aria-label="Number" inputmode="numeric" class="${INPUT} w-24">
      <input data-add="hymnTitle" value="${esc(form.hymnTitle)}" maxlength="200" placeholder="Title" aria-label="Title" class="${INPUT} flex-1 min-w-[10rem]">
      <textarea data-add="hymnText" rows="5" placeholder="Stanzas (blank line between stanzas)" aria-label="Stanzas" class="px-3 py-2 rounded-lg bg-surface-container-highest font-body-sm w-full">${esc(form.hymnText)}</textarea></div>`;
  }

  function render(): string {
    const tiles = TILES.map((t) => `<button type="button" data-action="add-kind" data-kind="${t.kind}" aria-pressed="${open === t.kind}" class="min-h-[4rem] px-1 py-2 rounded-lg flex flex-col items-center justify-center gap-1 font-label-sm text-[12px] ${open === t.kind ? "bg-primary text-on-primary" : "bg-surface-container-highest text-on-surface"}"><span class="material-symbols-outlined">${t.icon}</span>${t.label}</button>`).join("");
    const upload = open !== null && open !== "youtube" && open !== "hymn";
    const body = open === null ? `<div class="${HINT}">Choose what to add, or drop files here.</div>`
      : open === "youtube" ? renderYoutube() : open === "hymn" ? renderHymn() : renderFiles(open);
    const list = upload && files.length ? `<ul class="flex flex-col gap-2">${files.map(renderFile).join("")}</ul>
      <datalist id="add-types">${ctx.types().map((t) => `<option value="${esc(t)}"></option>`).join("")}</datalist>` : "";
    const ready = open !== null && !recording && (!upload || files.length > 0);
    const label = busy ? "Saving…" : upload && files.length > 1 ? `Save ${files.length} files to library` : "Save to library";
    const footer = ready ? `<div class="flex gap-2 flex-wrap items-center">
        <label class="flex items-center gap-2 font-label-sm text-on-surface-variant">Use date <input data-add="useAt" type="date" value="${esc(useAt)}" class="${INPUT}"></label>
        <span class="${HINT} flex-1 min-w-[10rem]">Without a date the item is kept as a permanent asset.</span>
        <button type="button" data-action="add-save" ${busy ? "disabled" : ""} class="${BTN_PRIMARY} ${busy ? "opacity-60" : ""}">${label}</button></div>` : "";
    return `<section data-add-drop class="rounded-xl bg-surface-container-low border border-outline-variant/40 p-3 flex flex-col gap-3">
      <div class="font-label-md font-bold uppercase">Add content</div>
      <div class="grid grid-cols-3 sm:grid-cols-6 gap-1.5" role="group" aria-label="What to add">${tiles}</div>
      ${body}${list}${footer}</section>`;
  }

  return {
    render,
    /** Changes when the panel must be drawn again. Typed text is left out: the fields hold it. */
    signature: () => [open, busy, !!recording, files.map((f) => [f.id, f.state, f.error]), support().ok, ctx.types().length, ctx.hymnals().length],
    addFiles,
    /** Handles a data-action of the panel; false when it is not one of them. */
    click(action: string, target: HTMLElement): boolean {
      switch (action) {
        case "add-kind": { const kind = target.dataset.kind as AddKind; open = open === kind && !recording ? null : recording ? "sound" : kind; ctx.render(true); return true; }
        case "add-record": void startRecording(); return true;
        case "add-record-stop": stopRecording(); return true;
        case "add-remove": removeFile(Number(target.dataset.file)); ctx.render(true); return true;
        case "add-save": save(); return true;
        default: return false;
      }
    },
    /** Takes a change or input event of a field; false when the field is not the panel's. */
    field(t: HTMLElement, event: "input" | "change"): boolean {
      if (t instanceof HTMLInputElement && t.dataset.addFiles !== undefined) {
        const chosen = event === "change" ? [...(t.files ?? [])] : [];
        if (event === "change") t.value = "";
        if (chosen.length) addFiles(chosen);
        return true;
      }
      const value = (t as HTMLInputElement).value;
      if (t.dataset.addFile) {
        const f = files.find((x) => x.id === Number(t.dataset.addFile));
        if (f) f[t.dataset.field as "title" | "type"] = value;
        return true;
      }
      const name = t.dataset.add;
      if (!name) return false;
      if (name === "useAt") useAt = value;
      else form[name as keyof typeof form] = value;
      return true;
    }
  };
}

export type AddPanel = ReturnType<typeof createAddPanel>;
