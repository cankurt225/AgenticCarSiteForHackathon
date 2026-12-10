// Copies canonical MIT-licensed modules from packages/agentic-claim-audit/src
// into both standalone static Vercel directories (site-concierge/lib and site-audit-node/lib).
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_DIR = path.join(ROOT, "packages", "agentic-claim-audit", "src");
const FILES = [
  "claim-diff.js",
  "dynamic-peer-resolver.js",
  "nhtsa-auditor.js",
  "provenance-guard.js",
  "vehicle-research.js",
];
const TARGETS = [
  path.join(ROOT, "site-concierge", "lib"),
  path.join(ROOT, "site-audit-node", "lib"),
];

for (const target of TARGETS) {
  await mkdir(target, { recursive: true });
  for (const file of FILES) {
    await copyFile(path.join(SRC_DIR, file), path.join(target, file));
  }
}

console.log(`Synced ${FILES.length} shared modules to site-concierge/lib and site-audit-node/lib.`);

