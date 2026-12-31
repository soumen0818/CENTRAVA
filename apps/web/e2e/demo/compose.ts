// Makes the product film from what film.ts recorded: the browser in a window, a camera that comes close to
// what happens, a pointer that glides, captions and sound. Every frame is drawn by a browser, so text stays
// sharp, and the result is the same every time.
//
//   node e2e/demo/compose.ts [--still <seconds>…]
//
// The narrator says the lines of narration.ts: one recording for each, in order, as line-01.wav, line-02.wav …
// in demo-output/film/voice (or the folder FILM_VOICE names). Without them the film is silent.
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { chromium } from "@playwright/test";
import type { Reel } from "./film.js";
import { NARRATION, narrate } from "./narration.ts";

const run = promisify(execFile);
const root = resolve(import.meta.dirname, "../../../..");
const output = join(root, "demo-output");
const folder = join(output, "film");
const FPS = 30;
const VIEW = { width: 1280, height: 720 };
/** The browser window on the 1920 × 1080 stage. */
const WINDOW = { x: 208, y: 34, width: 1504, height: 846, bar: 46 };
const MAX_ZOOM = 1.85;

const voice = process.env["FILM_VOICE"] ?? join(folder, "voice");
const recordings = existsSync(voice)
  ? NARRATION.map((_, n) => join(voice, `line-${String(n + 1).padStart(2, "0")}.wav`))
  : [];
const lengths = await Promise.all(
  recordings.map(async (file) => {
    const { stdout } = await run("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "csv=p=0",
      file,
    ]);
    return Number(stdout) * 1000;
  }),
);
const filmed = JSON.parse(await readFile(join(folder, "reel.json"), "utf8")) as Reel;
const { reel, spoken } = recordings.length === 0 ? { reel: filmed, spoken: [] } : narrate(filmed, lengths);
// The times of the finished film, for scripts/readme-media.sh.
await writeFile(
  join(folder, "timeline.json"),
  JSON.stringify({ totalMs: reel.totalMs, captions: reel.captions, spoken }),
);
const totalFrames = Math.ceil((reel.totalMs / 1000) * FPS);

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
/** Slow start, slow end, as a hand moves. */
const smooth = (t: number) => t ** 3 * (t * (t * 6 - 15) + 10);

interface View {
  zoom: number;
  x: number;
  y: number;
}
const WIDE: View = { zoom: 1, x: VIEW.width / 2, y: VIEW.height / 2 };

function viewOf(box: { x: number; y: number; width: number; height: number } | null): View {
  if (box === null) return WIDE;
  const zoom = clamp(Math.min(VIEW.width / box.width, VIEW.height / box.height), 1, MAX_ZOOM);
  const half = { x: VIEW.width / zoom / 2, y: VIEW.height / zoom / 2 };
  return {
    zoom,
    x: clamp(box.x + box.width / 2, half.x, VIEW.width - half.x),
    y: clamp(box.y + box.height / 2, half.y, VIEW.height - half.y),
  };
}

/** The camera on every frame: it is pulled towards its goal like a weight on a spring, without overshooting. */
function cameraPath(): View[] {
  const path: View[] = [];
  const now = [0, WIDE.x, WIDE.y];
  const speed = [0, 0, 0];
  const steps = 8;
  const stiffness = 4.6;
  let next = 0;
  let goal = [0, WIDE.x, WIDE.y];
  for (let frame = 0; frame < totalFrames; frame++) {
    for (let step = 0; step < steps; step++) {
      const ms = ((frame + step / steps) * 1000) / FPS;
      for (let event = reel.camera[next]; event !== undefined && event.at <= ms; event = reel.camera[next]) {
        const view = viewOf(event.box);
        goal = [Math.log(view.zoom), view.x, view.y];
        if (event.snap) {
          now.splice(0, 3, ...goal);
          speed.fill(0);
        }
        next++;
      }
      const dt = 1 / FPS / steps;
      for (let axis = 0; axis < 3; axis++) {
        const pull = stiffness ** 2 * ((goal[axis] ?? 0) - (now[axis] ?? 0)) - 2 * stiffness * (speed[axis] ?? 0);
        speed[axis] = (speed[axis] ?? 0) + pull * dt;
        now[axis] = (now[axis] ?? 0) + (speed[axis] ?? 0) * dt;
      }
    }
    const zoom = Math.max(1, Math.exp(now[0] ?? 0));
    const half = { x: VIEW.width / zoom / 2, y: VIEW.height / zoom / 2 };
    path.push({
      zoom,
      x: clamp(now[1] ?? 0, half.x, VIEW.width - half.x),
      y: clamp(now[2] ?? 0, half.y, VIEW.height - half.y),
    });
  }
  return path;
}

function pointerAt(ms: number): { x: number; y: number } {
  let from = { x: 900, y: 800 };
  for (const move of reel.pointer) {
    if (ms >= move.to) {
      from = move;
      continue;
    }
    if (ms <= move.from) break;
    const t = smooth((ms - move.from) / (move.to - move.from));
    // A hand moves in a slight curve.
    const bend = Math.sin(Math.PI * t) * 0.06;
    const [dx, dy] = [move.x - from.x, move.y - from.y];
    return { x: from.x + dx * t - dy * bend, y: from.y + dy * t + dx * bend };
  }
  return from;
}

const lastBefore = <T extends { at: number }>(list: readonly T[], ms: number): T | undefined =>
  list.findLast((item) => item.at <= ms);

const camera = cameraPath();

/** Everything on the stage at a moment, as plain values for the page. */
function stageAt(frame: number) {
  const ms = (frame * 1000) / FPS;
  const index = reel.frames.findLastIndex((one) => one.at <= ms);
  const shot = reel.frames[Math.max(index, 0)];
  // The latest cut: its picture appears over the one before it.
  const cutIndex = reel.frames.findLastIndex((one) => one.cut && one.at <= ms);
  const cut = reel.frames[cutIndex];
  const fade = cut === undefined ? 1 : clamp((ms - cut.at) / 260, 0, 1);
  const card = reel.cards.find((one) => ms >= one.from && ms < one.to);
  const previousCard = reel.cards.findLast((one) => one.to <= ms);
  const nextCard = reel.cards.find((one) => one.from > ms);
  const opening = previousCard === undefined ? 1 : clamp((ms - previousCard.to) / 700, 0, 1);
  const closing = nextCard === undefined ? 1 : clamp((nextCard.from - ms) / 350, 0, 1);
  const address = lastBefore(reel.addresses, ms)?.text ?? "";
  const terminal = !address.includes("/") && !address.includes(":");
  const caption = lastBefore(reel.captions, ms);
  const titleSince = caption === undefined ? 0 : (reel.captions.find((one) => one.title === caption.title)?.at ?? 0);
  const click = reel.clicks.findLast((one) => one.at <= ms && ms - one.at < 600);
  const view = camera[frame] ?? WIDE;
  return {
    shot: shot?.file ?? "",
    under: fade < 1 && cutIndex > 0 ? (reel.frames[cutIndex - 1]?.file ?? "") : "",
    fade,
    window: card === undefined ? smooth(Math.min(opening, 1)) * smooth(closing) : 0,
    rising: closing === 1,
    address,
    terminal,
    view,
    pointer: terminal ? null : pointerAt(ms),
    click: click === undefined ? null : { x: click.x, y: click.y, t: (ms - click.at) / 600 },
    caption: caption ?? null,
    captionIn: caption === undefined ? 0 : clamp((ms - caption.at) / 380, 0, 1),
    titleIn: clamp((ms - titleSince) / 380, 0, 1),
    card:
      card === undefined
        ? null
        : {
            ...card,
            in: clamp((ms - card.from) / 900, 0, 1),
            out: card.kind === "end" ? 1 : clamp((card.to - ms) / 380, 0, 1),
          },
    progress: ms / reel.totalMs,
    drift: ms / 1000,
  };
}
type Stage = ReturnType<typeof stageAt>;

async function stageHtml(): Promise<string> {
  const face = (family: string, name: string) =>
    `@font-face{font-family:${family};font-weight:100 900;src:url(file://${encodeURI(
      join(root, `apps/web/node_modules/@fontsource-variable/${name}/files/${name}-latin-wght-normal.woff2`),
    )})}`;
  const logo = await readFile(join(root, "apps/web/public/brand/centrava-logo-white.svg"), "utf8");
  const { x, y, width, height, bar } = WINDOW;
  return `<!doctype html><meta charset="utf-8"><style>
    ${face("Geist", "geist")}${face("GeistMono", "geist-mono")}
    *{box-sizing:border-box}
    body{margin:0;width:1920px;height:1080px;overflow:hidden;background:#052A2F;color:#F2F8F7;font-family:Geist;position:relative}
    .glow{position:absolute;border-radius:50%;filter:blur(120px)}
    #a{width:1300px;height:1000px;left:-280px;top:-420px;background:#0F6670;opacity:.75}
    #b{width:1200px;height:900px;right:-300px;bottom:-420px;background:#0B4F58;opacity:.9}
    #window{position:absolute;left:${x}px;top:${y}px;width:${width}px;height:${height + bar}px;border-radius:14px;overflow:hidden;
      background:#fff;box-shadow:0 0 0 1px rgba(255,255,255,.10),0 40px 90px -20px rgba(0,0,0,.55),0 12px 30px rgba(0,0,0,.25)}
    #bar{height:${bar}px;background:#EEF3F2;display:flex;align-items:center;gap:9px;padding:0 18px;position:relative}
    #bar i{width:13px;height:13px;border-radius:50%;background:#C6D3D2}
    #address{position:absolute;left:50%;transform:translateX(-50%);background:#fff;border-radius:8px;padding:5px 22px;font-size:16px;
      color:#4A6063;min-width:560px;max-width:900px;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .dark #bar{background:#13272A}.dark #bar i{background:#2C474B}.dark #address{background:none;color:#A9BFC0}
    #view{position:relative;width:${width}px;height:${height}px;overflow:hidden;background:#fff}
    .dark #view{background:#0A1416}
    #page{position:absolute;left:0;top:0;width:${width}px;height:${height}px;transform-origin:0 0}
    #page img{position:absolute;inset:0;width:100%;height:100%;display:block}
    #pointer,#ring{position:absolute;left:0;top:0;pointer-events:none}
    #ring{width:90px;height:90px;margin:-45px;border-radius:50%;border:4px solid #14808C;background:rgba(20,128,140,.18)}
    #caption{position:absolute;left:${x}px;right:${x}px;top:${y + height + bar + 26}px}
    #title{font-weight:600;font-size:26px;color:#7FD0D6;letter-spacing:-.005em;margin-bottom:7px}
    #text{font-weight:500;font-size:37px;line-height:1.2;letter-spacing:-.018em}
    #progress{position:absolute;left:0;bottom:0;height:5px;background:#3FA7B0}
    #card{position:absolute;inset:0;display:flex;flex-direction:column;justify-content:center;padding:0 208px}
    #card svg{height:62px;width:auto;align-self:flex-start;margin-bottom:64px}
    #card h1{margin:0;font-weight:600;font-size:96px;line-height:1.08;letter-spacing:-.035em;max-width:1420px;text-wrap:balance}
    #card p{margin:34px 0 0;font-size:36px;color:#B9D3D5;letter-spacing:-.01em}#card p+p{margin-top:12px;font-size:30px;color:#8FB1B4}
    </style><div class="glow" id="a"></div><div class="glow" id="b"></div>
    <div id="window"><div id="bar"><i></i><i></i><i></i><div id="address"></div></div>
      <div id="view"><div id="page"><img id="under"><img id="shot"></div><div id="ring"></div>
      <svg id="pointer" width="38" height="46" viewBox="0 0 19 23"><path d="M2 1.5v16.6l4.1-3.9 2.7 6.5 3-1.2-2.7-6.4h5.7z" fill="#0E2225" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg></div></div>
    <div id="caption"><div id="title"></div><div id="text"></div></div>
    <div id="card"><span id="logo">${logo}</span><h1></h1><p></p><p></p></div><div id="progress"></div>`;
}

/** Runs in the page. */
async function draw({ stage, scale }: { stage: Stage; scale: number }): Promise<void> {
  const byId = (id: string) => document.getElementById(id) as HTMLElement;
  const ease = (t: number) => 1 - (1 - t) ** 3;
  const load = async (id: string, file: string) => {
    const image = byId(id) as HTMLImageElement;
    const url = file === "" ? "" : `file://${encodeURI(file)}`;
    image.style.display = file === "" ? "none" : "block";
    if (file !== "" && image.dataset["file"] !== url) {
      image.dataset["file"] = url;
      image.src = url;
      await image.decode();
    }
  };
  const box = byId("window");
  const shown = stage.window;
  box.style.opacity = String(Math.min(1, shown * 1.4));
  box.style.visibility = shown === 0 ? "hidden" : "visible";
  box.style.transform = stage.rising
    ? `translateY(${(1 - shown) * 90}px) scale(${0.95 + 0.05 * shown})`
    : `scale(${0.96 + 0.04 * shown})`;
  if (shown > 0) {
    await Promise.all([load("under", stage.under), load("shot", stage.shot)]);
    byId("shot").style.opacity = String(stage.fade);
  }
  document.body.classList.toggle("dark", stage.terminal);
  byId("address").textContent = stage.address;
  const { zoom, x, y } = stage.view;
  const left = -(x - 640 / zoom) * zoom * scale;
  const top = -(y - 360 / zoom) * zoom * scale;
  byId("page").style.transform = `translate(${left}px,${top}px) scale(${zoom})`;
  const place = (point: { x: number; y: number }) =>
    `translate(${left + point.x * zoom * scale}px,${top + point.y * zoom * scale}px)`;
  const pointer = byId("pointer");
  pointer.style.display = stage.pointer === null ? "none" : "block";
  if (stage.pointer !== null) {
    const pressed = stage.click !== null && stage.click.t < 0.3 ? 0.86 : 1;
    pointer.style.transform = `${place(stage.pointer)} translate(-4px,-3px) scale(${pressed})`;
    pointer.style.transformOrigin = "4px 3px";
  }
  const ring = byId("ring");
  ring.style.display = stage.click === null || stage.pointer === null ? "none" : "block";
  if (stage.click !== null) {
    ring.style.transform = `${place(stage.click)} scale(${0.25 + 0.75 * ease(stage.click.t)})`;
    ring.style.opacity = String((1 - stage.click.t) ** 1.3);
  }
  byId("caption").style.opacity = String(shown);
  byId("title").textContent = stage.caption?.title ?? "";
  byId("title").style.opacity = String(ease(stage.titleIn));
  const text = byId("text");
  text.textContent = stage.caption?.text ?? "";
  text.style.opacity = String(ease(stage.captionIn));
  text.style.transform = `translateY(${(1 - ease(stage.captionIn)) * 14}px)`;
  const card = byId("card");
  card.style.visibility = stage.card === null ? "hidden" : "visible";
  if (stage.card !== null) {
    card.style.opacity = String(stage.card.out);
    byId("logo").style.display = stage.card.kind === "chapter" ? "none" : "contents";
    const parts = [...card.querySelectorAll<HTMLElement>("svg,h1,p")];
    const texts = ["", stage.card.title, stage.card.lines[0] ?? "", stage.card.lines[1] ?? ""];
    for (const [n, part] of parts.entries()) {
      if (n > 0) part.textContent = texts[n] ?? "";
      const t = ease(Math.min(1, Math.max(0, stage.card.in * 1.6 - n * 0.2)));
      part.style.opacity = String(t);
      if (n > 0) part.style.transform = `translateY(${(1 - t) * 30}px)`;
    }
  }
  byId("progress").style.width = `${stage.progress * 100}%`;
  byId("a").style.transform = `translate(${Math.sin(stage.drift / 9) * 70}px,${Math.cos(stage.drift / 11) * 50}px)`;
  byId("b").style.transform = `translate(${Math.cos(stage.drift / 10) * 70}px,${Math.sin(stage.drift / 8) * 50}px)`;
}

/** As loud as videos on the web are. */
const LOUDNESS = "loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000";

/** The narrator, and a soft tick under each click and key, as a WAV file. */
async function mix(file: string): Promise<void> {
  const RATE = 48_000;
  const track = new Float32Array(Math.ceil((reel.totalMs / 1000) * RATE));
  const at = (ms: number) => Math.max(0, Math.round((ms / 1000) * RATE));
  for (const [n, recording] of recordings.entries()) {
    const { stdout } = await run(
      "ffmpeg",
      ["-v", "error", "-i", recording, "-f", "f32le", "-ac", "1", "-ar", String(RATE), "-"],
      { encoding: "buffer", maxBuffer: 256 * 1024 * 1024 },
    );
    const words = new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.byteLength));
    const start = at(spoken[n]?.from ?? 0);
    for (let k = 0; k < words.length && start + k < track.length; k++)
      track[start + k] = (track[start + k] ?? 0) + (words[k] ?? 0);
  }
  /** A short knock: a low tone that dies away at once. */
  const tick = (ms: number, volume: number, hertz: number) => {
    const start = at(ms);
    for (let k = 0; k < RATE * 0.03 && start + k < track.length; k++) {
      const seconds = k / RATE;
      const sound = Math.sin(2 * Math.PI * hertz * seconds) * Math.exp(-seconds * 260) * Math.min(1, k / 40);
      track[start + k] = (track[start + k] ?? 0) + sound * volume;
    }
  };
  for (const click of reel.clicks) tick(click.at, 0.14, 1_150);
  for (const { from, to } of reel.keys)
    for (let ms = from, n = 0; ms < to; ms += 88 + ((n * 37) % 41), n++) tick(ms, 0.02 + ((n * 7) % 5) * 0.003, 1_900);
  const wav = Buffer.alloc(44 + track.length * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + track.length * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(track.length * 2, 40);
  for (let n = 0; n < track.length; n++) wav.writeInt16LE(Math.round(clamp(track[n] ?? 0, -1, 1) * 32_767), 44 + n * 2);
  await writeFile(file, wav);
}

/** Subtitles of what the narrator says, for the places the film is uploaded to: at most two short rows at a time. */
function subtitles(): string {
  const time = (ms: number) => new Date(Math.round(ms)).toISOString().slice(11, 23).replace(".", ",");
  const parts = spoken.flatMap(({ text, from, to }) => {
    const pieces: string[] = [];
    for (const word of text.split(" ")) {
      const last = pieces.at(-1);
      const full = last === undefined || last.length + word.length > 78 || (/[.!?]$/.test(last) && last.length > 30);
      if (full) pieces.push(word);
      else pieces[pieces.length - 1] = `${last} ${word}`;
    }
    let done = 0;
    return pieces.map((piece) => {
      const start = from + ((to - from) * done) / text.length;
      done += piece.length + 1;
      return { piece, start, end: Math.min(to, from + ((to - from) * done) / text.length) };
    });
  });
  return parts.map(({ piece, start, end }, n) => `${n + 1}\n${time(start)} --> ${time(end)}\n${piece}\n`).join("\n");
}

const browser = await chromium.launch();
const html = join(folder, "stage.html");
await writeFile(html, await stageHtml());
const newStage = async () => {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await page.goto(`file://${encodeURI(html)}`);
  await page.evaluate(() => Promise.all([...document.fonts].map((font) => font.load())));
  return page;
};
const scale = WINDOW.width / VIEW.width;

const stills = process.argv.indexOf("--still");
if (stills !== -1) {
  const page = await newStage();
  await mkdir(join(output, "stills"), { recursive: true });
  for (const seconds of process.argv.slice(stills + 1)) {
    await page.evaluate(draw, { stage: stageAt(Math.round(Number(seconds) * FPS)), scale });
    await page.screenshot({ path: join(output, "stills", `${seconds.padStart(6, "0")}.png`) });
  }
  await browser.close();
} else {
  const workers = 5;
  const each = Math.ceil(totalFrames / workers);
  const parts = await Promise.all(
    Array.from({ length: workers }, async (_, worker) => {
      const page = await newStage();
      const file = join(folder, `part-${worker}.mp4`);
      const encoder = spawn(
        "ffmpeg",
        [
          ...["-y", "-v", "error", "-f", "image2pipe", "-c:v", "mjpeg", "-framerate", String(FPS), "-i", "-"],
          ...["-vf", "scale=in_range=full:out_range=tv,format=yuv420p", "-c:v", "libx264", "-preset", "veryfast"],
          ...["-crf", "12", "-threads", "2", file],
        ],
        { stdio: ["pipe", "inherit", "inherit"] },
      );
      for (let frame = worker * each; frame < Math.min(totalFrames, (worker + 1) * each); frame++) {
        await page.evaluate(draw, { stage: stageAt(frame), scale });
        const image = await page.screenshot({ type: "jpeg", quality: 96 });
        if (!encoder.stdin.write(image)) await once(encoder.stdin, "drain");
      }
      encoder.stdin.end();
      const [code] = (await once(encoder, "exit")) as [number];
      if (code !== 0) throw new Error(`ffmpeg ended with ${code}`);
      return file;
    }),
  );
  await browser.close();
  const list = join(folder, "parts.txt");
  await writeFile(list, parts.map((file) => `file '${file}'\n`).join(""));
  const chapters = reel.captions
    .filter((caption, n) => caption.title !== reel.captions[n - 1]?.title)
    .map(({ at, title }, n, all) =>
      [
        "[CHAPTER]\nTIMEBASE=1/1000",
        `START=${Math.round(n === 0 ? 0 : at)}\nEND=${Math.round(all[n + 1]?.at ?? reel.totalMs)}`,
        `title=${title.replace(/[=;#\\]/g, "\\$&")}`,
      ].join("\n"),
    );
  const metadata = join(folder, "chapters.txt");
  await writeFile(metadata, [";FFMETADATA1", ...chapters, ""].join("\n"));
  const picture = join(folder, "picture.mp4");
  await run("ffmpeg", [
    ...["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", list, "-c:v", "libx264", "-preset", "slow"],
    ...["-tune", "animation", "-crf", "24", "-pix_fmt", "yuv420p", picture],
  ]);
  const sound = join(folder, "sound.wav");
  if (recordings.length > 0) {
    await mix(sound);
    await writeFile(join(output, "centrava-film.srt"), subtitles());
  }
  await run("ffmpeg", [
    ...["-y", "-v", "error", "-i", picture, "-i", metadata, ...(recordings.length > 0 ? ["-i", sound] : [])],
    ...["-map", "0:v"],
    ...(recordings.length > 0 ? ["-map", "2:a", "-af", LOUDNESS, "-ac", "2", "-c:a", "aac", "-b:a", "160k"] : []),
    ...["-map_metadata", "1", "-map_chapters", "1", "-c:v", "copy", "-movflags", "+faststart"],
    join(output, "centrava-film.mp4"),
  ]);
  await rm(sound, { force: true });
  process.stdout.write(`demo-output/centrava-film.mp4: ${(reel.totalMs / 1000).toFixed(1)} s\n`);
}
