/**
 * Research Brief data for the model page: pure functions over one model year's NHTSA
 * records (no DOM), so they run in tests and the agent can later fill the same slots.
 *
 *   analyzeYear(report, records)      → systems, incidents, recall groups, coverage
 *   ruleBrief(analysis, ctx)          → { voice: "rules", state, headline, findings }
 *   buildChecklist(analysis, ctx)     → [{ id, role, action, why, source, link }]
 *   yearMarks(counts)                 → highest / lowest complaint years
 *
 * Roles (the only colours on the page): "safety" (risk red), "costly" (copper),
 * "info" (green), everything else neutral.
 */
import { VehicleResearch } from "./lib/vehicle-research.js";

export const NHTSA_RECALL_LOOKUP = "https://www.nhtsa.gov/recalls";

/** NHTSA system → role. Systems that can hurt someone are "safety", expensive ones "costly". */
const SAFETY = new Set([
  "AIR BAGS", "SEAT BELTS", "SERVICE BRAKES", "PARKING BRAKE", "STEERING", "STRUCTURE", "TIRES", "WHEELS",
  "FUEL SYSTEM", "CHILD SEAT", "ELECTRONIC STABILITY CONTROL", "FORWARD COLLISION AVOIDANCE", "BACK OVER PREVENTION",
  "LANE DEPARTURE", "VEHICLE SPEED CONTROL", "LATCHES/LOCKS/LINKAGES", "VISIBILITY", "EXTERIOR LIGHTING", "TRAILER HITCHES",
]);
const COSTLY = new Set(["POWER TRAIN", "ENGINE", "ELECTRICAL SYSTEM", "HYBRID PROPULSION SYSTEM", "FUEL/PROPULSION SYSTEM", "SUSPENSION"]);
const SMALL_WORDS = new Set(["and", "or", "of", "the"]);
const ACRONYMS = /^(esc|abs|ac|hvac|ev|evap|tpms)$/i;

export function systemRole(system) {
  if (SAFETY.has(system)) return "safety";
  if (COSTLY.has(system)) return "costly";
  return "info";
}

/** "POWER TRAIN" → "Power train", "FUEL/PROPULSION SYSTEM" → "Fuel/propulsion system". */
export function systemLabel(system) {
  if (system === "UNKNOWN OR OTHER") return "Other / unspecified";
  return String(system || "")
    .toLowerCase()
    .split(" ")
    .map((w, i) => (ACRONYMS.test(w) ? w.toUpperCase() : i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : SMALL_WORDS.has(w) ? w : w))
    .join(" ");
}

/** Last part of a recall component path, readable: "AIR BAGS:FRONTAL:DRIVER SIDE:INFLATOR MODULE" → "inflator module". */
export function componentLeaf(component) {
  const parts = String(component || "").split(":").map((p) => p.trim()).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1].toLowerCase() : "";
}

/** NHTSA complaint dates are MM/DD/YYYY. */
export function parseComplaintDate(s) {
  const m = String(s || "").match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? new Date(Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2]))) : null;
}

/** NHTSA recall report dates are DD/MM/YYYY. */
export function parseRecallDate(s) {
  const m = String(s || "").match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]))) : null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function formatDate(d) {
  return d && !Number.isNaN(d.getTime()) ? `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}` : "";
}

const fmt = new Intl.NumberFormat("en-US");
export const n = (x) => fmt.format(x);
const plural = (count, one, many = `${one}s`) => `${n(count)} ${count === 1 ? one : many}`;
const share = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);

/** "13 crashes, 2 fires, 8 injuries and 1 death" (only the non-zero ones). */
export function incidentPhrase(inc) {
  const parts = [
    inc.crashes && plural(inc.crashes, "crash", "crashes"),
    inc.fires && plural(inc.fires, "fire"),
    inc.injuries && plural(inc.injuries, "injury", "injuries"),
    inc.deaths && plural(inc.deaths, "death"),
  ].filter(Boolean);
  if (!parts.length) return "";
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

const isSerious = (row) =>
  row.crash === true || row.crash === "Y" || row.fire === true || row.fire === "Y" || Number(row.numberOfInjuries) > 0 || Number(row.numberOfDeaths) > 0;

/** Deep-link target into the Evidence section. */
export function evidenceHash(filter = {}) {
  const q = new URLSearchParams();
  q.set("ev", filter.tab || "complaints");
  if (filter.system) q.set("system", filter.system);
  if (filter.serious) q.set("serious", "1");
  if (filter.id) q.set("id", String(filter.id));
  return `#${q.toString()}`;
}

export function parseEvidenceHash(hash) {
  const q = new URLSearchParams(String(hash || "").replace(/^#/, ""));
  const tab = q.get("ev");
  if (tab !== "recalls" && tab !== "complaints") return null;
  return { tab, system: q.get("system") || "", serious: q.get("serious") === "1", id: q.get("id") || "" };
}

/**
 * Systems, incidents and recall groups for one model year.
 * records: { recalls: [NHTSA recall rows], complaints: [NHTSA complaint rows] }
 */
export function analyzeYear(report, records = {}) {
  const recalls = (records.recalls || []).map((r) => ({
    id: r.NHTSACampaignNumber || "",
    date: parseRecallDate(r.ReportReceivedDate),
    component: r.Component || "",
    system: VehicleResearch.systemName(r.Component),
    leaf: componentLeaf(r.Component),
    summary: String(r.Summary || ""),
    consequence: String(r.Consequence || r.Conequence || ""),
    remedy: String(r.Remedy || ""),
    parkIt: Boolean(r.parkIt),
    parkOutside: Boolean(r.parkOutSide),
    overTheAir: Boolean(r.overTheAirUpdate),
  }));
  recalls.sort((a, b) => (b.date?.getTime() || 0) - (a.date?.getTime() || 0));

  const complaints = (records.complaints || []).map((c) => ({
    id: String(c.odiNumber || ""),
    filed: parseComplaintDate(c.dateComplaintFiled),
    incident: parseComplaintDate(c.dateOfIncident),
    systems: VehicleResearch.complaintSystems(c),
    summary: String(c.summary || ""),
    crash: c.crash === true || c.crash === "Y",
    fire: c.fire === true || c.fire === "Y",
    injuries: Number(c.numberOfInjuries || 0),
    deaths: Number(c.numberOfDeaths || 0),
    serious: isSerious(c),
  }));
  complaints.sort((a, b) => (b.filed?.getTime() || 0) - (a.filed?.getTime() || 0));

  const total = complaints.length;
  const incidents = { crashes: 0, fires: 0, injuries: 0, deaths: 0 };
  const bySystem = new Map();
  const sys = (name) => {
    if (!bySystem.has(name)) {
      bySystem.set(name, {
        system: name,
        label: systemLabel(name),
        role: systemRole(name),
        complaints: 0,
        serious: 0,
        incidents: { crashes: 0, fires: 0, injuries: 0, deaths: 0 },
        recalls: [],
        complaintRows: [],
      });
    }
    return bySystem.get(name);
  };
  for (const c of complaints) {
    if (c.crash) incidents.crashes += 1;
    if (c.fire) incidents.fires += 1;
    incidents.injuries += c.injuries;
    incidents.deaths += c.deaths;
    for (const name of c.systems) {
      const s = sys(name);
      s.complaints += 1;
      s.complaintRows.push(c);
      if (c.serious) s.serious += 1;
      if (c.crash) s.incidents.crashes += 1;
      if (c.fire) s.incidents.fires += 1;
      s.incidents.injuries += c.injuries;
      s.incidents.deaths += c.deaths;
    }
  }
  for (const r of recalls) sys(r.system).recalls.push(r);

  const severity = (s) => s.incidents.deaths * 1000 + s.incidents.fires * 100 + s.incidents.injuries * 10 + s.incidents.crashes;
  const systems = [...bySystem.values()]
    .map((s) => ({
      ...s,
      share: share(s.complaints, total),
      hasIncidents: severity(s) > 0,
      excerpts: pickExcerpts(s.complaintRows),
    }))
    .sort((a, b) => Number(b.hasIncidents) - Number(a.hasIncidents) || b.complaints + b.recalls.length * 5 - (a.complaints + a.recalls.length * 5) || severity(b) - severity(a));
  // "Other / unspecified" says nothing about the car; keep it last.
  systems.sort((a, b) => Number(a.system === "UNKNOWN OR OTHER") - Number(b.system === "UNKNOWN OR OTHER"));

  const bySize = [...systems].filter((s) => s.system !== "UNKNOWN OR OTHER").sort((a, b) => b.complaints - a.complaints);
  const serious = complaints.filter((c) => c.serious).length;

  return {
    vehicle: report?.vehicle || null,
    researchedAt: report?.provenance?.researchedAt || null,
    recalls,
    complaints,
    total,
    serious,
    incidents,
    systems,
    topSystem: bySize[0] || null,
    recallGroups: groupRecalls(recalls),
    coverage: coverage(report, records, recalls.length, total),
    recordCount: recalls.length + total,
  };
}

/** 2–3 complaints that show the system: serious ones first, then the longest recent ones. */
function pickExcerpts(rows) {
  const scored = rows
    .filter((r) => r.summary.length > 40)
    .map((r, i) => ({ r, score: (r.deaths ? 4 : 0) + (r.fire ? 3 : 0) + (r.injuries ? 2 : 0) + (r.crash ? 2 : 0) + Math.min(r.summary.length, 900) / 900 - i * 0.002 }));
  return scored.sort((a, b) => b.score - a.score).slice(0, 3).map((x) => x.r);
}

/** Recalls grouped by system + component leaf ("2 recalls cover the air bags (inflator module)"). */
function groupRecalls(recalls) {
  const groups = new Map();
  for (const r of recalls) {
    const key = `${r.system}|${r.leaf}`;
    if (!groups.has(key)) groups.set(key, { system: r.system, label: systemLabel(r.system), leaf: r.leaf, recalls: [] });
    groups.get(key).recalls.push(r);
  }
  return [...groups.values()].sort((a, b) => b.recalls.length - a.recalls.length);
}

export function recallTopic(group) {
  return `${group.label.toLowerCase()}${group.leaf && group.leaf !== group.label.toLowerCase() ? ` (${group.leaf})` : ""}`;
}

/** Which sources have data for this model year. Missing data is stated here once, nowhere else. */
function coverage(report, records, recallCount, complaintCount) {
  const crash = report?.safetyRatings?.variants?.length || 0;
  const fuel = report?.fuelEconomy?.variants?.length || 0;
  const specs = report?.specs && ((report.specs.powertrains || []).length || (report.specs.dimensions || []).length);
  const degraded = report?.provenance || {};
  return [
    { key: "recalls", label: "Recalls", present: recallCount > 0, value: recallCount ? n(recallCount) : degraded.recallsDegraded ? "unavailable" : "none", target: recallCount ? evidenceHash({ tab: "recalls" }) : null },
    { key: "complaints", label: "Complaints", present: complaintCount > 0, value: complaintCount ? n(complaintCount) : degraded.complaintsDegraded ? "unavailable" : "none", target: complaintCount ? evidenceHash({ tab: "complaints" }) : null },
    { key: "crash", label: "Crash tests", present: crash > 0, value: crash ? `${crash} rated` : "not tested", target: crash ? "#profile" : null },
    { key: "fuel", label: "Fuel economy", present: fuel > 0, value: fuel ? "EPA" : "no EPA record", target: fuel ? "#profile" : null },
    { key: "specs", label: "Specs", present: Boolean(specs), value: specs ? "yes" : "none", target: specs ? "#profile" : null },
  ];
}

/** Brief state: "sparse" when there is too little to say more than one sentence. */
export function briefState(a) {
  return a.total < 5 && a.recalls.length === 0 ? "sparse" : "full";
}

/**
 * Rule-based Research Brief (shown until the agent writes one).
 * ctx: { name: "2001 Acura CL", segment: "car", yearInfo: { rank, of, most, fewest } }
 */
export function ruleBrief(a, ctx = {}) {
  const name = ctx.name || "this model year";
  const state = briefState(a);
  if (state === "sparse") {
    const parts = [a.total ? plural(a.total, "owner complaint") : "no owner complaints", a.recalls.length ? plural(a.recalls.length, "recall") : "no recalls"];
    return {
      voice: "rules",
      state,
      headline: `Few records exist for the ${name}: ${parts.join(" and ")} in NHTSA's data.`,
      findings: [],
    };
  }

  const top = a.topSystem;
  const group = a.recallGroups[0];
  let headline;
  if (top && a.total >= 10 && top.share >= 40) {
    headline = `Owner complaints about the ${name} center on the ${top.label.toLowerCase()} (${n(top.complaints)} of ${n(a.total)})`;
  } else if (top && a.total) {
    headline = `Owner complaints about the ${name} are spread across systems; the ${top.label.toLowerCase()} is named most (${n(top.complaints)} of ${n(a.total)})`;
  } else {
    headline = `NHTSA has no owner complaints for the ${name}`;
  }
  if (group) {
    headline += `${a.total ? ", and" : ";"} ${group.recalls.length === a.recalls.length ? (a.recalls.length === 1 ? "its recall covers" : `all ${n(a.recalls.length)} recalls cover`) : `${n(group.recalls.length)} of its ${n(a.recalls.length)} recalls cover`} the ${recallTopic(group)}`;
  }
  headline += ".";

  const findings = [];
  if (top && a.total) {
    const inc = incidentPhrase(top.incidents);
    findings.push({
      role: top.role,
      text: `${top.label} draws ${top.share}% of complaints${inc ? `, including reports of ${inc}` : ""}.`,
      evidence: { label: `${n(top.complaints)} complaints`, href: evidenceHash({ tab: "complaints", system: top.system }) },
    });
  }
  if (group) {
    const remedy = group.recalls.some((r) => r.overTheAir) ? "an over-the-air update" : "free dealer repairs";
    findings.push({
      role: "safety",
      text: `${group.recalls.length === 1 ? "A recall covers" : `${n(group.recalls.length)} recalls cover`} the ${recallTopic(group)}; the remedy is ${remedy}, so check by VIN that it was done.`,
      evidence: { label: plural(group.recalls.length, "recall"), href: evidenceHash({ tab: "recalls", system: group.system }) },
    });
  }
  const inc = incidentPhrase(a.incidents);
  if (inc) {
    const where = a.systems.filter((s) => s.hasIncidents && s.system !== "UNKNOWN OR OTHER").sort((x, y) => y.serious - x.serious)[0];
    findings.push({
      role: "safety",
      text: `Owners report ${inc}${where ? `; ${where.serious === a.serious ? "all" : where.serious * 2 > a.serious ? "most" : "the largest share"} of these reports name the ${where.label.toLowerCase()}` : ""}.`,
      evidence: { label: plural(a.serious, "serious report"), href: evidenceHash({ tab: "complaints", serious: true }) },
    });
  }
  const yi = ctx.yearInfo;
  if (findings.length < 3 && yi && yi.of > 2 && a.total) {
    const text =
      yi.most ? `The ${ctx.year} has the most complaints of the model's ${yi.of} years on record.`
      : yi.fewest ? `The ${ctx.year} has the fewest complaints of the model's ${yi.of} years on record.`
      : `The ${ctx.year} ranks ${ordinal(yi.rank)} of ${yi.of} model years by complaint count.`;
    findings.push({ role: "info", text, evidence: { label: "by year", href: "#compare" } });
  }
  return { voice: "rules", state, headline, findings: findings.slice(0, 3) };
}

export function ordinal(k) {
  const s = ["th", "st", "nd", "rd"];
  const v = k % 100;
  return `${k}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

/**
 * "What to check": recall and incident rows (Safety), expensive systems (Costly),
 * other common complaints (Ask). At most 4 + 3 + 3 rows.
 */
export function buildChecklist(a) {
  const rows = [];
  for (const g of a.recallGroups) {
    const ids = g.recalls.map((r) => r.id);
    rows.push({
      id: `recall-${ids.join("-")}`,
      role: "safety",
      action: `Check by VIN that the ${recallTopic(g)} recall${g.recalls.length > 1 ? "s were" : " was"} repaired`,
      why: [g.recalls[0].consequence || g.recalls[0].summary, incidentLine(a, g.system)].filter(Boolean).join(" "),
      source: { label: `${g.recalls.length > 1 ? "Recalls" : "Recall"} ${ids.join(", ")}`, href: evidenceHash({ tab: "recalls", system: g.system, id: ids[0] }) },
      link: { label: "NHTSA recall lookup", href: NHTSA_RECALL_LOOKUP },
    });
  }
  const recallSystems = new Set(a.recallGroups.map((g) => g.system));
  for (const s of a.systems.filter((x) => x.hasIncidents && x.system !== "UNKNOWN OR OTHER" && !recallSystems.has(x.system) && (x.incidents.deaths || x.incidents.fires || x.incidents.injuries || x.serious >= 3))) {
    rows.push({
      id: `inspect-${s.system}`,
      role: "safety",
      action: `Have the ${s.label.toLowerCase()} inspected before you buy`,
      why: `Owners report ${incidentPhrase(s.incidents)} in ${plural(s.serious, "complaint")} about the ${s.label.toLowerCase()}.`,
      source: { label: plural(s.serious, "serious report"), href: evidenceHash({ tab: "complaints", system: s.system, serious: true }) },
      link: null,
    });
  }
  const minCount = Math.max(3, Math.ceil(a.total * 0.04));
  const common = a.systems.filter((s) => s.system !== "UNKNOWN OR OTHER" && s.complaints >= minCount);
  for (const s of common.filter((x) => x.role === "costly").slice(0, 3)) {
    const hint = s.recalls[0]?.leaf ? ` (${s.recalls[0].leaf})` : "";
    rows.push({
      id: `records-${s.system}`,
      role: "costly",
      action: `Ask for service records that cover the ${s.label.toLowerCase()}${hint}`,
      why: `${s.label} is named in ${n(s.complaints)} of ${n(a.total)} owner complaints (${s.share}%).`,
      source: { label: `${n(s.complaints)} complaints`, href: evidenceHash({ tab: "complaints", system: s.system }) },
      link: null,
    });
  }
  for (const s of common.filter((x) => x.role !== "costly" && !recallSystems.has(x.system)).slice(0, 3)) {
    rows.push({
      id: `ask-${s.system}`,
      role: "ask",
      action: `Ask the seller about problems with the ${s.label.toLowerCase()}`,
      why: `${s.label} is named in ${n(s.complaints)} owner complaints (${s.share}%).`,
      source: { label: `${n(s.complaints)} complaints`, href: evidenceHash({ tab: "complaints", system: s.system }) },
      link: null,
    });
  }
  const order = { safety: 0, costly: 1, ask: 2 };
  const limit = { safety: 4, costly: 3, ask: 3 };
  const used = { safety: 0, costly: 0, ask: 0 };
  return rows
    .sort((x, y) => order[x.role] - order[y.role])
    .filter((r) => used[r.role]++ < limit[r.role]);
}

function incidentLine(a, system) {
  const s = a.systems.find((x) => x.system === system);
  const inc = s && incidentPhrase(s.incidents);
  return inc ? `Owner complaints about the ${s.label.toLowerCase()} also report ${inc}.` : "";
}

/** Plain-text checklist for "Copy checklist". */
export function checklistText(title, rows, checked = new Set(), url = "") {
  const heads = { safety: "Safety", costly: "Costly", ask: "Ask" };
  const lines = [`What to check: ${title}`, ""];
  for (const role of ["safety", "costly", "ask"]) {
    const group = rows.filter((r) => r.role === role);
    if (!group.length) continue;
    lines.push(heads[role]);
    for (const r of group) lines.push(`[${checked.has(r.id) ? "x" : " "}] ${r.action}${r.link ? ` — ${r.link.href}` : ""}`);
    lines.push("");
  }
  if (url) lines.push(`Source: NHTSA records via ${url}`);
  return lines.join("\n").trim();
}

/** Highest / lowest complaint years among loaded counts: { max, min, values: {year: total} }. */
export function yearMarks(counts) {
  const entries = Object.entries(counts || {}).filter(([, c]) => c && Number.isFinite(c.total));
  if (entries.length < 2) return { max: null, min: null, top: 0 };
  const sorted = [...entries].sort((a, b) => b[1].total - a[1].total);
  return { max: Number(sorted[0][0]), min: Number(sorted.at(-1)[0]), top: sorted[0][1].total };
}

/** Rank of a year among loaded counts (1 = most complaints). */
export function yearInfo(counts, year) {
  const entries = Object.entries(counts || {}).filter(([, c]) => c && Number.isFinite(c.total));
  if (!counts?.[year]) return null;
  const sorted = entries.sort((a, b) => b[1].total - a[1].total).map(([y]) => Number(y));
  const rank = sorted.indexOf(Number(year)) + 1;
  return { rank, of: sorted.length, most: rank === 1, fewest: rank === sorted.length };
}

/**
 * Models named together with this one in its recalls (same parts or platform):
 * campaigns: [{ id, system, vehicles: [{ make, model, years }] }] → top 3.
 */
export function relatedModels(campaigns, self) {
  const selfKey = `${self.make}|${VehicleResearch.modelKey(self.model)}`;
  const byModel = new Map();
  for (const c of campaigns) {
    for (const v of c.vehicles) {
      const key = `${v.make}|${VehicleResearch.modelKey(v.model)}`;
      if (key === selfKey) continue;
      if (!byModel.has(key)) byModel.set(key, { make: v.make, model: v.model, years: new Set(), campaigns: new Set(), systems: new Set() });
      const m = byModel.get(key);
      v.years.forEach((y) => m.years.add(y));
      m.campaigns.add(c.id);
      m.systems.add(c.system);
    }
  }
  return [...byModel.values()]
    .map((m) => ({ ...m, years: [...m.years].sort((x, y) => x - y), campaigns: [...m.campaigns], systems: [...m.systems] }))
    .sort((x, y) => y.campaigns.length - x.campaigns.length || Number(y.make === self.make) - Number(x.make === self.make) || Math.abs(nearest(x.years, self.year) - self.year) - Math.abs(nearest(y.years, self.year) - self.year))
    .slice(0, 3);
}

function nearest(years, year) {
  return years.reduce((best, y) => (Math.abs(y - year) < Math.abs(best - year) ? y : best), years[0] ?? 0);
}
