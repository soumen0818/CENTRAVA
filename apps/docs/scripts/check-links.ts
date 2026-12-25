// Finds broken links in the built site: `pnpm build`, then `pnpm docs:links`. It reads the finished HTML,
// so it also covers the generated pages and the menus:
//   - links to this site must lead to a page, and `#section` to an element on it;
//   - links to our repository on GitHub must name a file or folder that exists, and its heading.
// Other sites are listed but not requested, so a build never fails because of someone else's server.
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Slugger from "github-slugger";

const site = fileURLToPath(new URL("../.next/server/app/", import.meta.url));
const repository = fileURLToPath(new URL("../../../", import.meta.url));
const REPOSITORY_URL = /^https:\/\/github\.com\/soumen0818\/CENTRAVA\/(?:blob|tree)\/main\/([^#?]*)(?:#(.*))?$/;

// The site is served below this path; "/" is the website, which is another app.
const BASE = "/docs";

const decode = (text: string) =>
  text.replace(/&(amp|quot|lt|gt|#x27|#39);/g, (_, name: string) => {
    const characters: Record<string, string> = { amp: "&", quot: '"', lt: "<", gt: ">", "#x27": "'", "#39": "'" };
    return characters[name] ?? "";
  });

const pages = new Map<string, { ids: Set<string>; links: Set<string> }>();
for (const file of await readdir(site, { recursive: true })) {
  if (!file.endsWith(".html") || file.startsWith("_")) continue;
  const html = (await readFile(join(site, file), "utf8")).replace(/<script\b[\s\S]*?<\/script>/g, "");
  const values = (pattern: RegExp) => new Set([...html.matchAll(pattern)].map(([, value]) => decode(value ?? "")));
  const path = `/${file.slice(0, -".html".length)}`;
  pages.set(path === "/index" ? BASE : `${BASE}${path}`, {
    ids: values(/\sid="([^"]*)"/g),
    links: values(/<a\b[^>]*?\shref="([^"]*)"/g),
  });
}
if (pages.size < 20) throw new Error(`only ${pages.size} pages found: run \`pnpm build\` first`);

/** The headings of a Markdown file, as GitHub names them. */
async function headings(file: string): Promise<Set<string>> {
  const slugger = new Slugger();
  const text = (await readFile(file, "utf8")).replace(/^```[\s\S]*?^```/gm, "");
  return new Set([...text.matchAll(/^#{1,6} +(.+)$/gm)].map(([, title]) => slugger.slug((title ?? "").trim())));
}

async function problem(from: string, link: string): Promise<string | undefined> {
  const ours = REPOSITORY_URL.exec(link);
  if (ours) {
    const [, path = "", section] = ours;
    const file = join(repository, decodeURIComponent(path));
    if (!(await stat(file).catch(() => undefined))) return "no such file in the repository";
    return section && !(await headings(file)).has(decodeURIComponent(section)) ? "no such heading" : undefined;
  }
  if (!link.startsWith("/") && !link.startsWith("#")) {
    if (/^(https:\/\/|http:\/\/localhost[:/])/.test(link)) external.add(link);
    else return "a relative or unsafe address";
    return undefined;
  }
  if (link === "/") return undefined;
  const url = new URL(link, `http://site${from}`);
  const target = pages.get(url.pathname.replace(/\/$/, ""));
  if (!target) return "no such page";
  return url.hash && !target.ids.has(decodeURIComponent(url.hash.slice(1))) ? "no such section" : undefined;
}

const external = new Set<string>();
let checked = 0;
const broken: string[] = [];
for (const [path, { links }] of pages) {
  for (const link of links) {
    checked++;
    const reason = await problem(path, link);
    if (reason) broken.push(`${path}: ${link} (${reason})`);
  }
}
process.stdout.write(`${pages.size} pages, ${checked} links, ${external.size} external addresses not requested\n`);
if (broken.length > 0) {
  process.stderr.write(`${broken.length} broken:\n${broken.join("\n")}\n`);
  process.exitCode = 1;
}
