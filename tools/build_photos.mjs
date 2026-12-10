#!/usr/bin/env node
/**
 * Builds site-concierge/data/photos.js: one representative photo per catalog model, taken
 * from the model's English Wikipedia article, with the photographer and license from
 * Wikimedia Commons (needed for attribution: most car photos are CC BY-SA).
 *
 *   npm run build:photos            # all models in data/catalog.js (20–60 minutes: Wikimedia throttles)
 *   npm run build:photos -- --write-only  # write photos.js now from the lookups saved so far
 *
 * Only freely licensed files hosted on Wikimedia Commons are kept. A model with no
 * matching article or photo shows its brand logo instead. Run after build:catalog.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { VehicleResearch } from "../packages/agentic-claim-audit/src/vehicle-research.js";

const OUT = process.env.PHOTOS_OUT ? new URL(`file:///${process.env.PHOTOS_OUT}`) : new URL("../site-concierge/data/photos.js", import.meta.url);
const LIMIT = Number(process.env.PHOTOS_LIMIT || 0); // for a quick trial run
const { CATALOG } = await import(new URL("../site-concierge/data/catalog.js", import.meta.url));
const { BRANDS } = await import(new URL("../site-concierge/data/brands.js", import.meta.url));

// Wikimedia asks automated clients to send a descriptive User-Agent.
const HEADERS = { "User-Agent": "CarProofResearch-photo-builder/0.1 (static site build script)", Accept: "application/json" };
const GAP_MS = Number(process.env.PHOTOS_GAP_MS || 300);
// Lookups are saved as they go, so an interrupted run continues where it stopped.
const CACHE = new URL("../.cache/photo-lookups.json", import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const VEHICLE = /\b(car|cars|vehicle|automobile|suv|crossover|truck|pickup|van|minivan|sedan|saloon|coupe|coupé|hatchback|roadster|wagon|estate|convertible|supercar|sports car|minibus)\b/i;
const NOT_A_MODEL = /\b(brand|marque|manufacturer|company|division|subsidiary|automaker|disambiguation|list of)\b/i;
const FREE_LICENSE = /^(CC|Public domain|PD|CC0|GFDL|Attribution|FAL)/i;

async function getJson(url) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    let res;
    try {
      res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(15000) });
    } catch {
      await sleep(2000 * (attempt + 1));
      continue;
    }
    await sleep(GAP_MS);
    if (res.status === 404) return null;
    if (res.status === 429 || res.status >= 500) {
      const retryAfter = Number(res.headers.get("retry-after"));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 120) * 1000 : 10000 * (attempt + 1);
      console.log(`  Wikimedia returned ${res.status}; waiting ${wait / 1000}s…`);
      await sleep(wait);
      continue;
    }
    if (!res.ok) return null;
    try {
      return await res.json();
    } catch {
      return null; // body cut off or timed out
    }
  }
  return null;
}

/** File name from a Commons thumbnail or original URL. */
function commonsFile(url) {
  const m = String(url || "").match(/\/wikipedia\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

function candidates(brandName, model) {
  const titles = [];
  const brandKey = VehicleResearch.modelKey(brandName);
  if (VehicleResearch.modelKey(model).startsWith(brandKey)) titles.push(model);
  else titles.push(`${brandName} ${model}`);
  if (/\s/.test(model) && !titles.includes(model)) titles.push(model); // "Scion FR-S"
  return titles;
}

async function findArticle(brand, model) {
  for (const title of candidates(brand.name, model)) {
    const s = await getJson(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}?redirect=true`
    );
    if (!s || s.type !== "standard") continue;
    const description = String(s.description || "");
    if (!VEHICLE.test(description) || NOT_A_MODEL.test(description)) continue;
    // Article must be about this brand (redirects can land on another make's page).
    const titleKey = VehicleResearch.modelKey(s.title);
    if (title === model) {
      if (!titleKey.includes(VehicleResearch.modelKey(model))) continue; // "Scion FR-S" must stay Scion FR-S
    } else if (!titleKey.includes(VehicleResearch.modelKey(brand.name).slice(0, 4))) continue;
    const thumb = s.thumbnail?.source || "";
    const file = commonsFile(thumb);
    if (!file) continue; // not on Commons (non-free local files are skipped)
    return {
      thumb: thumb.replace(/\?.*$/, "").replace("://thumb.wikimedia.org/", "://upload.wikimedia.org/"),
      file,
      article: s.title,
    };
  }
  return null;
}

function plain(html) {
  return String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

const brandByMake = new Map(BRANDS.map((b) => [b.make, b]));
const jobs = [];
for (const [make, rows] of Object.entries(CATALOG.makes)) {
  const brand = brandByMake.get(make) || { name: make, make };
  for (const [model] of rows) jobs.push({ make, brand, model });
}

if (LIMIT) jobs.splice(0, jobs.length, ...jobs.filter((_, i) => i % Math.ceil(jobs.length / LIMIT) === 0));
let cache = {};
try {
  cache = JSON.parse(await readFile(CACHE, "utf8"));
} catch {
  // no earlier run
}
const keyOf = (job) => `${job.make}|${VehicleResearch.modelKey(job.model)}`;
// --write-only: skip lookups and write photos.js from what is saved so far.
const todo = process.argv.includes("--write-only") ? [] : jobs.filter((job) => !(keyOf(job) in cache));
console.log(`${jobs.length} models: ${jobs.length - todo.length} already looked up, ${todo.length} to go.`);
await mkdir(new URL("../.cache/", import.meta.url), { recursive: true });
const started = Date.now();
let done = 0;
for (const job of todo) {
  cache[keyOf(job)] = (await findArticle(job.brand, job.model)) || null;
  done += 1;
  if (done % 25 === 0 || done === todo.length) {
    await writeFile(CACHE, JSON.stringify(cache), "utf8");
    const perModel = (Date.now() - started) / done;
    const left = Math.round(((todo.length - done) * perModel) / 60000);
    const photos = Object.values(cache).filter(Boolean).length;
    console.log(`  ${done}/${todo.length} looked up, ${photos} photos so far, about ${left} min left`);
  }
}
const found = new Map(jobs.map((job) => [keyOf(job), cache[keyOf(job)]]).filter(([, hit]) => hit));

// Photographer and license for each Commons file, 50 files per request.
const files = [...new Set([...found.values()].map((h) => h.file))];
const meta = new Map();
for (let i = 0; i < files.length; i += 50) {
  const titles = files.slice(i, i + 50).map((f) => `File:${f}`).join("|");
  const res = await getJson(
    `https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2&prop=imageinfo&iiprop=extmetadata` +
      `&iiextmetadatafilter=Artist|LicenseShortName&titles=${encodeURIComponent(titles)}`
  );
  const normalized = new Map((res?.query?.normalized || []).map((n) => [n.to, n.from]));
  for (const page of res?.query?.pages || []) {
    const md = page.imageinfo?.[0]?.extmetadata || {};
    const from = normalized.get(page.title) || page.title;
    meta.set(from.replace(/^File:/, ""), {
      artist: plain(md.Artist?.value) || "Unknown author",
      license: plain(md.LicenseShortName?.value),
    });
  }
}

const photos = {};
let skipped = 0;
for (const [key, hit] of [...found.entries()].sort()) {
  const m = meta.get(hit.file);
  if (!m || !FREE_LICENSE.test(m.license)) {
    skipped += 1;
    continue;
  }
  photos[key] = [hit.thumb, hit.file, m.artist, m.license, hit.article];
}

const bundle = {
  generatedAt: new Date().toISOString().slice(0, 10),
  source: "English Wikipedia article image, hosted on Wikimedia Commons",
  photos,
};
const count = Object.keys(photos).length;
const body =
  `/**\n * Generated by tools/build_photos.mjs on ${bundle.generatedAt}. Do not edit by hand.\n` +
  ` * ${count} of ${jobs.length} models. Rows: [image URL, Commons file, author, license, Wikipedia article].\n` +
  ` * One photo per model name, usually a recent generation: it may not match every model year.\n */\n` +
  `export const PHOTOS = ${JSON.stringify(bundle).replace(/\],"/g, '],\n"')};\n`;
await writeFile(OUT, body, "utf8");
console.log(
  `\nWrote data/photos.js: ${count} of ${jobs.length} models have a photo (${skipped} skipped for license), ${(Buffer.byteLength(body) / 1024).toFixed(0)} KB.`
);
