// Records the product film (product.demo.ts): what the browser shows, and beside it when the pointer
// moved, what was clicked, where to look and what to say. compose.ts makes the video from it, so the
// camera and the pointer can be smooth however busy the browser was.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { CDPSession, Locator, Page } from "@playwright/test";

const root = resolve(import.meta.dirname, "../../../..");

/** The page in CSS pixels, recorded at twice that, so that it stays sharp when the camera comes close. */
export const VIEW = { width: 1280, height: 720 } as const;
export const SCALE = 2;

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Everything compose.ts needs. Times are milliseconds of the finished film. */
export interface Reel {
  totalMs: number;
  /** `cut`: something was left out just before, so the change is softened. */
  frames: { file: string; at: number; cut: boolean }[];
  pointer: { from: number; to: number; x: number; y: number }[];
  clicks: { at: number; x: number; y: number }[];
  keys: { from: number; to: number }[];
  /** `snap`: a new page, so the camera is there at once. */
  camera: { at: number; box: Box | null; snap: boolean }[];
  captions: { at: number; title: string; text: string }[];
  /** Full-screen text between scenes; the browser window steps aside. */
  cards: { from: number; to: number; kind: "title" | "chapter" | "end"; title: string; lines: string[] }[];
  addresses: { at: number; text: string }[];
}

export class Film {
  readonly reel: Reel = {
    totalMs: 0,
    ...{ frames: [], pointer: [], clicks: [], keys: [], camera: [], captions: [], cards: [], addresses: [] },
  };
  readonly #page: Page;
  readonly #folder: string;
  readonly #writes: Promise<void>[] = [];
  #session: CDPSession | undefined;
  #filmedMs = 0;
  #since: number | undefined;
  #cut = false;
  #title = "";
  /** Where the page was when filming stopped. */
  #url = "";
  #newTerminal = false;

  constructor(page: Page, folder: string) {
    this.#page = page;
    this.#folder = folder;
  }

  static async create(page: Page, folder: string): Promise<Film> {
    await rm(folder, { recursive: true, force: true });
    await mkdir(folder, { recursive: true });
    const film = new Film(page, folder);
    film.#session = await page.context().newCDPSession(page);
    film.#session.on("Page.screencastFrame", ({ data, sessionId }) => {
      void film.#session?.send("Page.screencastFrameAck", { sessionId }).catch(() => undefined);
      if (film.#since !== undefined) film.#keep(Buffer.from(data, "base64"));
    });
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame() && film.#since !== undefined) film.#address();
    });
    return film;
  }

  get #now(): number {
    return this.#filmedMs + (this.#since === undefined ? 0 : performance.now() - this.#since);
  }

  #address(text = this.#page.url()): void {
    const shown = text.startsWith("http") ? text.replace(/^https?:\/\//, "") : "";
    if (shown !== "" && this.reel.addresses.at(-1)?.text !== shown) {
      this.reel.addresses.push({ at: this.#now, text: shown });
    }
  }

  #keep(image: Buffer): void {
    const file = join(this.#folder, `frame-${String(this.reel.frames.length).padStart(6, "0")}.jpg`);
    this.reel.frames.push({ file, at: this.#now, cut: this.#cut });
    this.#cut = false;
    this.#writes.push(writeFile(file, image));
  }

  #still(): Promise<Buffer> {
    return this.#page.screenshot({ type: "jpeg", quality: 90 });
  }

  async roll(): Promise<void> {
    if (this.#since !== undefined) return;
    this.#cut = true;
    const first = await this.#still();
    const url = this.#page.url();
    if (url !== this.#url || this.#newTerminal) this.reel.camera.push({ at: this.#now, box: null, snap: true });
    this.#newTerminal = false;
    this.#address();
    this.#since = performance.now();
    this.#keep(first);
    await this.#session?.send("Page.startScreencast", {
      ...{ format: "jpeg", quality: 90, maxWidth: VIEW.width * SCALE, maxHeight: VIEW.height * SCALE },
    });
  }

  /** Leaves out what follows: waiting, secrets, preparing the next scene. */
  async pause(): Promise<void> {
    if (this.#since === undefined) return;
    this.#filmedMs = this.#now;
    this.#since = undefined;
    this.#url = this.#page.url();
    await this.#session?.send("Page.stopScreencast");
    this.reel.totalMs = this.#filmedMs;
    // Written at every pause, so that the scenes before a mistake can be looked at.
    await writeFile(join(this.#folder, "reel.json"), JSON.stringify(this.reel));
  }

  /** The end of a scene: like `pause`, once the caption could be read. */
  async endScene(): Promise<void> {
    await this.#letRead();
    await this.pause();
  }

  hold(ms: number): Promise<void> {
    return this.#page.waitForTimeout(ms);
  }

  /** A full-screen card; the film goes on `ms` later. Only between scenes. */
  card(kind: Reel["cards"][number]["kind"], title: string, lines: string[], ms: number): void {
    if (this.#since !== undefined) throw new Error("pause before a card");
    this.reel.cards.push({ from: this.#filmedMs, to: this.#filmedMs + ms, kind, title, lines });
    this.#filmedMs += ms;
  }

  /** Waits until the caption on screen could be read. */
  async #letRead(): Promise<void> {
    const caption = this.reel.captions.at(-1);
    if (caption === undefined || this.#since === undefined) return;
    const left = caption.at + 1_500 + caption.text.length * 48 - this.#now;
    if (left > 0) await this.hold(left);
  }

  /** The caption from now on, once the one before it could be read. A title stays until it is replaced. */
  async say(text: string, title = this.#title): Promise<void> {
    await this.#letRead();
    this.#title = title;
    this.reel.captions.push({ at: this.#now, title, text });
  }

  /** Brings the camera to a part of the page. */
  async look(target: Locator, margin = 60): Promise<void> {
    await this.#bring(target);
    const box = await this.#boxOf(target);
    this.reel.camera.push({
      at: this.#now,
      snap: false,
      box: { x: box.x - margin, y: box.y - margin, width: box.width + 2 * margin, height: box.height + 2 * margin },
    });
  }

  /** Back to the whole page. */
  wide(): void {
    this.reel.camera.push({ at: this.#now, box: null, snap: false });
  }

  async #boxOf(target: Locator): Promise<Box> {
    const box = await target.boundingBox();
    if (box === null) throw new Error("nothing to look at");
    return box;
  }

  async point(target: Locator, ms = 750): Promise<{ x: number; y: number }> {
    await this.#bring(target);
    const box = await this.#boxOf(target);
    const x = box.x + Math.min(box.width / 2, 200);
    const y = box.y + box.height / 2;
    const from = this.#now;
    this.reel.pointer.push({ from, to: from + ms, x, y });
    await this.hold(ms - 60);
    await this.#page.mouse.move(x, y); // hover effects appear as the pointer arrives
    await this.hold(120);
    return { x, y };
  }

  async click(target: Locator, afterMs = 350): Promise<void> {
    const at = await this.point(target);
    this.reel.clicks.push({ at: this.#now, ...at });
    await this.hold(90);
    await target.click();
    await this.hold(afterMs);
  }

  async type(target: Locator, text: string): Promise<void> {
    await this.click(target, 120);
    await target.fill("");
    const from = this.#now;
    await target.pressSequentially(text, { delay: text.length > 40 ? 12 : 62 });
    this.reel.keys.push({ from, to: this.#now });
    await this.hold(250);
  }

  /** Scrolls until the target is comfortably in view, one still per frame of the film: perfectly even. */
  async #bring(target: Locator): Promise<void> {
    await target.waitFor();
    const distance = await target.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const low = 90;
      const high = innerHeight - 90;
      if (box.top >= low && (box.bottom <= high || box.top < innerHeight * 0.3)) return 0;
      const wanted = Math.max(low, (innerHeight - box.height) / 2);
      return box.top - wanted;
    });
    if (Math.abs(distance) < 8) return;
    if (this.#since === undefined) await target.scrollIntoViewIfNeeded();
    else await this.scroll(target, distance, Math.min(1_400, 500 + Math.abs(distance)));
  }

  /** Scrolls what holds `inside` by `distance`. */
  async scroll(inside: Locator, distance: number, ms: number): Promise<void> {
    await this.pause();
    const steps = Math.round(ms / 33.3);
    let done = 0;
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      const goal = Math.round(distance * (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2));
      await inside.evaluate((element, by) => {
        let holder: Element | null = element.parentElement;
        // A table's own wrapper says "auto" too, because it scrolls sideways.
        const scrolls = (box: Element) =>
          /auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight + 1;
        while (holder !== null && !scrolls(holder)) holder = holder.parentElement;
        const scroller = holder === null || holder === document.body ? document.scrollingElement : holder;
        scroller?.scrollBy({ top: by, behavior: "instant" });
      }, goal - done);
      done = goal;
      const image = await this.#still();
      this.#filmedMs += ms / steps;
      this.#keep(image);
    }
    await this.roll();
    const first = this.reel.frames.at(-1);
    if (first !== undefined) first.cut = false; // nothing was left out
  }

  /** A terminal. What `print` adds comes from commands that really ran. */
  async terminal(title: string): Promise<void> {
    const face = async (family: string, name: string) => {
      const file = join(
        root,
        `apps/web/node_modules/@fontsource-variable/${name}/files/${name}-latin-wght-normal.woff2`,
      );
      const data = (await readFile(file)).toString("base64");
      return `@font-face{font-family:${family};font-weight:100 900;src:url(data:font/woff2;base64,${data})}`;
    };
    await this.#page.goto("about:blank");
    await this.#page.setContent(
      `<title></title><style>${await face("GeistMono", "geist-mono")}
        body{margin:0;height:100vh;background:#0A1416;color:#EAF2F1;font:400 25px/1.6 GeistMono}
        pre{font:inherit;margin:0;padding:44px 52px;white-space:pre-wrap;overflow-wrap:anywhere}
        div{animation:in .25s ease-out}@keyframes in{from{opacity:0;transform:translateY(6px)}}
        .command{color:#74CFD8}.good{color:#86D28A}.bad{color:#FF8A8F}.dim{color:#93A8A9}</style><pre></pre>`,
    );
    await this.#page.evaluate(() => document.fonts.ready.then(() => undefined));
    this.reel.addresses.push({ at: this.#now, text: title });
    this.#newTerminal = true;
  }

  async print(text: string, kind: "command" | "good" | "bad" | "dim" | "plain" = "plain", ms = 350): Promise<void> {
    await this.#page.evaluate(
      ([line, name]) => {
        const row = document.createElement("div");
        row.className = name as string;
        row.textContent = (line as string) || "\u00a0";
        document.querySelector("pre")?.append(row);
      },
      [kind === "command" ? `$ ${text}` : text, kind],
    );
    if (this.#since !== undefined) await this.hold(kind === "command" ? ms + 450 : ms);
  }

  async save(): Promise<Reel> {
    await this.pause();
    await Promise.all(this.#writes);
    this.reel.totalMs = this.#filmedMs;
    await writeFile(join(this.#folder, "reel.json"), JSON.stringify(this.reel));
    return this.reel;
  }
}
