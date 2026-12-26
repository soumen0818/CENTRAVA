// Records a page as a 1920 × 1080 video with a strip of explanation under it.
//
// Playwright's own recorder is made for debugging: low quality and no way to cut. This one takes the
// browser's frames, leaves out what happens while it is paused, and lets ffmpeg put them together.
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { CDPSession, Locator, Page } from "@playwright/test";

const run = promisify(execFile);
const root = resolve(import.meta.dirname, "../../../..");

/** The app above, the explanation below: 1280 × 720 CSS pixels together, 1.5 device pixels each. */
export const VIEW = { width: 1280, height: 632 } as const;
const STRIP_HEIGHT = 88;
export const SCALE = 1.5;

export interface Chapter {
  readonly atMs: number;
  /** The number of the Definition of Done item, or null for the frame around them. */
  readonly item: number | null;
  readonly title: string;
}

interface Still {
  readonly file: string;
  readonly atMs: number;
}

const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export class Recorder {
  readonly chapters: Chapter[] = [];
  readonly #page: Page;
  readonly #strip: Page;
  readonly #folder: string;
  readonly #fonts: string;
  readonly #frames: Still[] = [];
  readonly #captions: Still[] = [];
  readonly #writes: Promise<void>[] = [];
  #session: CDPSession | undefined;
  #recordedMs = 0;
  /** When recording last started; undefined while paused. */
  #since: number | undefined;
  #item: number | null = null;
  #title = "";

  private constructor(page: Page, strip: Page, folder: string, fonts: string) {
    this.#page = page;
    this.#strip = strip;
    this.#folder = folder;
    this.#fonts = fonts;
  }

  static async create(page: Page, strip: Page, folder: string): Promise<Recorder> {
    await rm(folder, { recursive: true, force: true });
    await mkdir(folder, { recursive: true });
    const face = async (family: string, name: string) => {
      const file = join(
        root,
        `apps/web/node_modules/@fontsource-variable/${name}/files/${name}-latin-wght-normal.woff2`,
      );
      const data = (await readFile(file)).toString("base64");
      return `@font-face{font-family:${family};font-weight:100 900;src:url(data:font/woff2;base64,${data})}`;
    };
    const fonts = (await Promise.all([face("Geist", "geist"), face("GeistMono", "geist-mono")])).join("");
    await strip.setViewportSize({ width: VIEW.width, height: STRIP_HEIGHT });
    const recorder = new Recorder(page, strip, folder, fonts);
    await recorder.#showPointer();
    recorder.#session = await page.context().newCDPSession(page);
    recorder.#session.on("Page.screencastFrame", ({ data, sessionId }) => {
      void recorder.#session?.send("Page.screencastFrameAck", { sessionId }).catch(() => undefined);
      recorder.#keep(Buffer.from(data, "base64"));
    });
    return recorder;
  }

  get #now(): number {
    return this.#recordedMs + (this.#since === undefined ? 0 : performance.now() - this.#since);
  }

  #keep(image: Buffer): void {
    if (this.#since === undefined) return;
    const file = join(this.#folder, `frame-${String(this.#frames.length).padStart(6, "0")}.jpg`);
    this.#frames.push({ file, atMs: this.#now });
    this.#writes.push(writeFile(file, image));
  }

  /** Goes on recording, beginning with what the page shows now. */
  async resume(): Promise<void> {
    if (this.#since !== undefined) return;
    const first = await this.#page.screenshot({ type: "jpeg", quality: 92 });
    this.#since = performance.now();
    this.#keep(first);
    await this.#session?.send("Page.startScreencast", {
      format: "jpeg",
      quality: 92,
      maxWidth: VIEW.width * SCALE,
      maxHeight: VIEW.height * SCALE,
    });
  }

  /** Leaves out what follows: setting up, secrets, and long waits. */
  async pause(): Promise<void> {
    this.#recordedMs = this.#now;
    this.#since = undefined;
    await this.#session?.send("Page.stopScreencast");
  }

  hold(ms: number): Promise<void> {
    return this.#page.waitForTimeout(ms);
  }

  /** Starts showing an item of the Definition of Done. */
  async chapter(item: number | null, title: string, text: string): Promise<void> {
    this.#item = item;
    this.#title = title;
    this.chapters.push({ atMs: this.#now, item, title });
    await this.say(text);
  }

  /** Explains what is on screen, long enough to read it. */
  async say(text: string, readingMs = 1_200 + text.length * 38): Promise<void> {
    const badge = this.#item === null ? "" : `<b>${this.#item}</b>`;
    await this.#strip.setContent(
      `<style>${this.#fonts}
        body{margin:0;height:${STRIP_HEIGHT}px;display:flex;align-items:center;gap:18px;padding:0 28px;box-sizing:border-box;
          background:#083A40;color:#F2F8F7;font-family:Geist}
        b{flex:none;width:44px;height:44px;border-radius:12px;background:#146F7A;display:grid;place-items:center;font:600 21px Geist}
        h1{margin:0 0 5px;font:600 18px/1.2 Geist}p{margin:0;font:400 15.5px/1.35 Geist;color:#C9DDDF}
      </style>${badge}<div><h1>${escapeHtml(this.#title)}</h1><p>${escapeHtml(text)}</p></div>`,
    );
    await this.#strip.evaluate(() => document.fonts.ready.then(() => undefined));
    const file = join(this.#folder, `caption-${String(this.#captions.length).padStart(3, "0")}.png`);
    await this.#strip.screenshot({ path: file });
    this.#captions.push({ file, atMs: this.#now });
    if (this.#since !== undefined) await this.hold(readingMs);
  }

  /** Moves the pointer there so that the viewer can follow, then clicks. */
  async click(target: Locator): Promise<void> {
    await this.point(target);
    await target.click();
  }

  async point(target: Locator): Promise<void> {
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    if (box === null) throw new Error("nothing to point at");
    await this.#page.mouse.move(box.x + Math.min(box.width / 2, 260), box.y + box.height / 2, { steps: 24 });
    await this.hold(350);
  }

  async type(target: Locator, text: string): Promise<void> {
    await this.point(target);
    await target.fill("");
    await target.pressSequentially(text, { delay: text.length > 40 ? 8 : 45 });
  }

  /** A full page in the brand's colours: the beginning and the end. */
  async card(title: string, lines: readonly string[]): Promise<void> {
    const logo = await readFile(join(root, "apps/web/public/brand/centrava-logo-white.svg"), "utf8");
    await this.#show(
      `<style>body{margin:0;height:100vh;box-sizing:border-box;padding:0 110px;display:flex;flex-direction:column;justify-content:center;
          background:#083A40;color:#F2F8F7;font-family:Geist}
        svg{height:44px;width:auto;align-self:flex-start;margin-bottom:44px}
        h1{font:600 46px/1.15 Geist;letter-spacing:-.02em;margin:0 0 22px;max-width:900px}
        p{font:400 20px/1.5 Geist;color:#C9DDDF;margin:0 0 8px;max-width:900px}</style>
      ${logo}<h1>${escapeHtml(title)}</h1>${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}`,
    );
  }

  /** An empty terminal. What `print` adds to it comes from commands that really ran. */
  async terminal(title: string): Promise<void> {
    await this.#show(
      `<style>body{margin:0;height:100vh;box-sizing:border-box;padding:26px;background:#E4EBEA}
        main{height:100%;box-sizing:border-box;border-radius:12px;background:#0A1416;overflow:hidden;display:flex;flex-direction:column}
        header{flex:none;padding:11px 20px;font:500 13px Geist;color:#93A8A9;border-bottom:1px solid #1E3033}
        pre{flex:1;margin:0;padding:16px 20px;overflow:hidden;display:flex;flex-direction:column;justify-content:flex-start;
          font:400 16px/1.6 GeistMono;color:#EAF2F1;white-space:pre-wrap;overflow-wrap:anywhere}
        .command{color:#74CFD8}.good{color:#86D28A}.bad{color:#FF8A8F}.dim{color:#93A8A9}</style>
      <main><header>${escapeHtml(title)}</header><pre></pre></main>`,
    );
  }

  async print(text: string, kind: "command" | "good" | "bad" | "dim" | "plain" = "plain"): Promise<void> {
    await this.#page.evaluate(
      ([line, name]) => {
        const pre = document.querySelector("pre");
        const row = document.createElement("div");
        row.className = name as string;
        row.textContent = (line as string) || "\u00a0"; // an empty line keeps its height
        pre?.append(row);
      },
      [kind === "command" ? `$ ${text}` : text, kind],
    );
    await this.hold(kind === "command" ? 700 : 250);
  }

  async #show(body: string): Promise<void> {
    await this.#page.goto("about:blank");
    await this.#page.setContent(`<style>${this.#fonts}</style>${body}`);
    await this.#page.evaluate(() => document.fonts.ready.then(() => undefined));
  }

  /** A headless browser draws no pointer: this one follows the real mouse events. */
  async #showPointer(): Promise<void> {
    await this.#page.addInitScript(() => {
      let dot: HTMLElement | undefined;
      const move = (event: MouseEvent, size: number) => {
        if (dot === undefined || !dot.isConnected) {
          dot = document.createElement("div");
          dot.setAttribute("aria-hidden", "true");
          Object.assign(dot.style, {
            position: "fixed",
            zIndex: "2147483647",
            pointerEvents: "none",
            borderRadius: "50%",
            background: "rgba(20,111,122,.35)",
            border: "2px solid #0B5A63",
            transform: "translate(-50%,-50%)",
            boxSizing: "border-box",
          });
          document.documentElement.append(dot);
        }
        Object.assign(dot.style, {
          left: `${event.clientX}px`,
          top: `${event.clientY}px`,
          width: `${size}px`,
          height: `${size}px`,
        });
      };
      addEventListener("mousemove", (event) => move(event, 22), true);
      addEventListener("mousedown", (event) => move(event, 34), true);
      addEventListener("mouseup", (event) => move(event, 22), true);
    });
  }

  /** Puts everything together. Returns the length in seconds. */
  async save(video: string): Promise<number> {
    await this.pause();
    await Promise.all(this.#writes);
    const total = this.#recordedMs;
    const list = async (name: string, stills: readonly Still[]) => {
      const lines = stills.flatMap(({ file, atMs }, n) => {
        const seconds = ((stills[n + 1]?.atMs ?? total) - atMs) / 1000;
        return [`file '${file}'`, `duration ${Math.max(seconds, 0.001).toFixed(4)}`];
      });
      const path = join(this.#folder, name);
      // ffmpeg ignores the last duration unless the file is named once more.
      await writeFile(path, [...lines, `file '${stills.at(-1)?.file}'`, ""].join("\n"));
      return path;
    };
    const metadata = join(this.#folder, "chapters.txt");
    const blocks = this.chapters.map(({ atMs, title }, n) =>
      ["[CHAPTER]", "TIMEBASE=1/1000", `START=${Math.round(atMs)}`]
        .concat(`END=${Math.round(this.chapters[n + 1]?.atMs ?? total)}`, `title=${title.replace(/[=;#\\]/g, "\\$&")}`)
        .join("\n"),
    );
    await writeFile(metadata, [";FFMETADATA1", ...blocks, ""].join("\n"));
    const size = (height: number) => `${VIEW.width * SCALE}:${height * SCALE}`;
    await run(
      "ffmpeg",
      [
        ...["-y", "-v", "error"],
        ...["-f", "concat", "-safe", "0", "-i", await list("frames.txt", this.#frames)],
        ...["-f", "concat", "-safe", "0", "-i", await list("captions.txt", this.#captions)],
        ...["-i", metadata, "-map_metadata", "2", "-map_chapters", "2"],
        "-filter_complex",
        `[0:v]fps=30,scale=${size(VIEW.height)},setsar=1,format=yuv420p[app];` +
          `[1:v]fps=30,scale=${size(STRIP_HEIGHT)},setsar=1,format=yuv420p[strip];[app][strip]vstack[out]`,
        ...["-map", "[out]", "-t", (total / 1000).toFixed(3)],
        ...["-c:v", "libx264", "-preset", "medium", "-crf", "23", "-tune", "animation", "-movflags", "+faststart"],
        video,
      ],
      { maxBuffer: 16 * 1024 * 1024 },
    );
    // ffmpeg can end early without an error.
    const { stdout } = await run("ffprobe", [
      ...["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=duration", "-of", "csv=p=0"],
      video,
    ]);
    const seconds = Number.parseFloat(stdout);
    if (!(Math.abs(seconds - total / 1000) < 1)) {
      throw new Error(`the video is ${seconds} s long instead of ${total / 1000} s; the frames are in ${this.#folder}`);
    }
    await rm(this.#folder, { recursive: true });
    return seconds;
  }
}
