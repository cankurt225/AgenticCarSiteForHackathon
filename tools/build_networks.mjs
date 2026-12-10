// Compiles each site's .hocon (the source of truth) into its .network.json and copies
// the sample queries into agent-manifest.json, so the three files never drift apart.
//
// Usage: node tools/build_networks.mjs
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITES = [
  { dir: "site-concierge", network: "carproof_concierge" },
  { dir: "site-audit-node", network: "carproof_audit_node" },
];

const { parseHocon } = await import(pathToFileURL(path.join(ROOT, "site-concierge", "runtime", "hocon.js")).href);

for (const site of SITES) {
  const base = path.join(ROOT, site.dir);
  const hocon = (await readFile(path.join(base, `${site.network}.hocon`), "utf8")).replace(/\r\n/g, "\n");
  const config = parseHocon(hocon);
  await writeFile(path.join(base, `${site.network}.network.json`), `${JSON.stringify(config, null, 2)}\n`, "utf8");

  const manifestPath = path.join(base, "agent-manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const entry = manifest.networks?.find((n) => n.name === site.network);
  if (entry) {
    entry.sample_queries = config.metadata.sample_queries;
    entry.description = config.metadata.description;
  }
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(`Built ${site.dir}/${site.network}.network.json`);
}
