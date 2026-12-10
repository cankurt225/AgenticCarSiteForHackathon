/**
 * Model page (model.html?make=TOYOTA&model=RAV4[&year=2020]): a research page that answers
 * "What is this car really like to own, and what should I watch for?"
 *
 *   1. Identity strip     model, segment, years; year pills show complaint density
 *   2. Research Brief     headline + up to 3 findings + coverage line (agent or "Data summary")
 *   3. What to check      Safety / Costly / Ask checklist, checkable and copyable
 *   4. Known issues       one card per system, serious incidents first
 *   5. Comparison         complaints per model year by system, related models from shared recalls
 *   6. Model profile      photos tagged by generation, Wikipedia intro, specs when they exist
 *   7. Evidence           every recall and complaint record; every number on the page links here
 *
 * Data: NHTSA recalls and complaints (VehicleResearch.fetchRecords), EPA and NCAP when present.
 * The analysis is in research-brief.js (pure functions); this file only renders.
 */
import { BRANDS } from "./data/brands.js";
import { VehicleResearch } from "./lib/vehicle-research.js";
import { App, modelPageUrl, yearRanges } from "./script.js";
import {
  articleSummary,
  coverPhoto,
  fetchArticlePhotos,
  fetchGenerations,
  findModelArticle,
  generationForYear,
  rankGalleryFiles,
  yearInName,
} from "./gallery.js";
import * as RB from "./research-brief.js";

// Helpers live in gallery.js (shared with the agent tool); re-exported for tests.
export { yearInName, rankGalleryFiles };

const MAX_PHOTOS = 18;
const ISSUES_SHOWN = 4;
const RECORDS_PAGE = 25;
const COUNTS_KEY = "carproof-yearcounts-v1";
const COUNTS_TTL_MS = 7 * 24 * 3600 * 1000;
const CHECKED_KEY = "carproof-checklist-v1";
const ROLE_LABEL = { safety: "Safety", costly: "Costly", info: "Info", ask: "Ask" };
const SECTIONS = [
  ["brief", "Research Brief"],
  ["check", "What to check"],
  ["issues", "Known issues"],
  ["compare", "Comparison"],
  ["profile", "Model profile"],
  ["evidence", "Evidence and sources"],
];

/** Tiny DOM builder: h("a", { href, class: "x" }, "text", child). */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const SVG_NS = "http://www.w3.org/2000/svg";
function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) el.setAttribute(k, String(v));
  for (const c of children.flat()) if (c) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

/** Glyphs (currentColor, 14px): incidents, coverage marks, external link. */
const ICON_PATHS = {
  crash: "M7 1l1.4 3.6L12 3l-1.6 3.6L14 8l-3.6 1.4L12 13l-3.6-1.6L7 15l-1.4-3.6L2 13l1.6-3.6L0 8l3.6-1.4L2 3l3.6 1.6z",
  fire: "M7 0c1 3 5 4.5 5 9a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5 0 2 1 3 2 3C6 5 5 2.5 7 0z",
  injury: "M5 1h4v4h4v4H9v4H5V9H1V5h4z",
  death: "M7 1a5 5 0 0 1 5 5v8H2V6a5 5 0 0 1 5-5zM6 4v2H4v2h2v4h2V8h2V6H8V4z",
  check: "M2 7.5l3 3 7-7",
  dash: "M3 7h8",
  external: "M8 1h5v5M13 1L6.5 7.5M11 9v4H1V3h4",
};
function icon(name, label = "") {
  const line = name === "check" || name === "dash" || name === "external";
  return svg(
    "svg",
    { viewBox: "0 0 14 14", width: 14, height: 14, class: `mp-icon mp-icon-${name}`, "aria-hidden": label ? null : "true", role: label ? "img" : null, "aria-label": label || null },
    svg(
      "path",
      line
        ? { d: ICON_PATHS[name], fill: "none", stroke: "currentColor", "stroke-width": 1.6, "stroke-linecap": "round", "stroke-linejoin": "round" }
        : { d: ICON_PATHS[name], fill: "currentColor" }
    )
  );
}

function incidentIcons(inc, linkTo = null) {
  const items = [
    ["crash", inc.crashes, "crash", "crashes"],
    ["fire", inc.fires, "fire", "fires"],
    ["injury", inc.injuries, "injury", "injuries"],
    ["death", inc.deaths, "death", "deaths"],
  ].filter(([, count]) => count > 0);
  if (!items.length) return null;
  const wrap = h("span", { class: "mp-incidents" });
  for (const [kind, count, one, many] of items) {
    const label = `${count} ${count === 1 ? one : many}`;
    const inner = [icon(kind), h("span", { class: "mp-num" }, String(count))];
    const attrs = { class: `mp-incident mp-incident-${kind}`, title: label, "aria-label": label };
    wrap.append(linkTo ? h("a", { ...attrs, href: linkTo }, inner) : h("span", attrs, inner));
  }
  return wrap;
}

/** Catalog spelling of a model NHTSA writes in capitals ("ODYSSEY" → "Odyssey"). */
function catalogName(make, model) {
  const key = VehicleResearch.modelKey(model);
  const hit = VehicleResearch.catalogCache.get(make)?.models?.find((m) => VehicleResearch.modelKey(m.model) === key);
  if (hit) return hit.model;
  return model === model.toUpperCase() && model.length > 3 ? model.charAt(0) + model.slice(1).toLowerCase() : model;
}

/** Short quote for a card. Old NHTSA complaints are all capitals; they are shown in sentence case here (the record keeps the original). */
function excerpt(text, max = 280) {
  let t = String(text || "").trim();
  const letters = t.replace(/[^A-Za-z]/g, "");
  if (letters.length > 20 && letters.replace(/[^A-Z]/g, "").length / letters.length > 0.8) {
    t = t.toLowerCase().replace(/(^|[.!?]\s+)([a-z])/g, (m, p, c) => p + c.toUpperCase()).replace(/\bi\b/g, "I");
  }
  return t.length > max ? `${t.slice(0, max).replace(/\s+\S*$/, "")}…` : t;
}

function readJson(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || "{}") || {};
  } catch {
    return {};
  }
}
function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage full or blocked: the page still works
  }
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

class ModelPage {
  constructor() {
    const q = new URLSearchParams(window.location.search);
    this.make = VehicleResearch.normalizeMake(q.get("make") || "");
    this.modelParam = q.get("model") || "";
    this.yearParam = Number(q.get("year")) || null;
    this.briefPreview = q.get("brief") === "agent-preview";
    this.brand = BRANDS.find((b) => b.make === this.make) || null;
    this.entry = null;
    this.year = null;
    this.token = 0;
    this.report = null;
    this.analysis = null;
    this.agentBrief = null;
    this.checklist = [];
    this.counts = {}; // year → { total, systems, crashes, fires, injuries, deaths }
    this.related = null;
    this.photos = [];
    this.coverName = null;
    this.generations = new Map();
    this.summary = null;
    this.ev = { tab: "complaints", system: "", serious: false, year: "", id: "", shown: RECORDS_PAGE };
    this.issuesAll = false;
    App.page.modelPageView = this; // lets website_open_model_page switch the year here
  }

  $(id) {
    return document.getElementById(id);
  }

  get brandName() {
    return this.brand?.name || this.make;
  }

  get title() {
    return `${this.brandName} ${this.entry.model}`;
  }

  get yearTitle() {
    return `${this.year} ${this.title}`;
  }

  async init() {
    if (!this.make || !this.modelParam) {
      this.fail("No model was given. Open a model from the All models page.");
      return;
    }
    let catalog = VehicleResearch.catalogCache.get(this.make);
    if (!catalog?.ok) catalog = await App.page.listModels({ make: this.make }, false);
    const hit = catalog?.ok ? VehicleResearch.findModel(catalog, this.modelParam) : null;
    if (!hit?.ok) {
      this.fail(hit?.reason || catalog?.reason || `Unknown model "${this.modelParam}".`);
      return;
    }
    this.entry = hit.model;
    this.year = this.entry.years.includes(this.yearParam) ? this.yearParam : this.entry.lastYear;
    this.loadCachedCounts();
    this.renderIdentity();
    this.bind();
    void this.loadGallery();
    App.page.autoReveal = false;
    try {
      await this.research();
    } finally {
      App.page.autoReveal = true;
    }
  }

  fail(reason) {
    this.$("model-title").textContent = "Model not found";
    this.$("model-feedback").textContent = reason;
    for (const [id] of SECTIONS) this.$(id).hidden = true;
  }

  // -------------------------------------------------------------------------
  // 1. Identity strip
  // -------------------------------------------------------------------------

  renderIdentity() {
    const e = this.entry;
    document.title = `${this.yearTitle} — CarProof Research`;
    this.$("model-make").textContent = this.brandName;
    this.$("model-title").textContent = e.model;
    const newest = Math.max(...[...VehicleResearch.catalogCache.values()].filter((c) => c?.ok).flatMap((c) => c.models.map((m) => m.lastYear)));
    const types = (e.types || []).map((t) => VehicleResearch.BODY_TYPES[t]).filter(Boolean).join(" · ");
    const status = e.lastYear >= newest - 1 ? "Still sold" : `Discontinued after ${e.lastYear}`;
    this.$("model-meta").textContent = [types, `Model years ${yearRanges(e.years)}`, status].filter(Boolean).join(" · ");

    const select = this.$("model-year");
    select.replaceChildren(...[...e.years].reverse().map((y) => new Option(String(y), String(y))));
    select.value = String(this.year);
    select.disabled = false;
    this.renderThumb();
    this.renderYearPills();
  }

  renderThumb() {
    const box = this.$("mp-thumb");
    const cover = this.photos[0];
    if (cover) {
      box.replaceChildren(h("img", { src: cover.url, alt: "" }));
    } else if (this.brand?.logoUrl) {
      box.replaceChildren(h("img", { src: this.brand.logoUrl, alt: "", class: "mp-thumb-logo" }));
    } else {
      box.replaceChildren(h("span", {}, this.brand?.initials || this.make.slice(0, 2)));
    }
  }

  /** Pills newest first; the bar under each year is its complaint count against the model's busiest year. */
  renderYearPills() {
    const wrap = this.$("model-years");
    const years = [...this.entry.years].reverse();
    if (years.length === 1) {
      wrap.replaceChildren(h("span", { class: "mp-year-single" }, String(years[0])));
      this.$("mp-years-label").querySelector(".mp-years-hint").hidden = true;
      return;
    }
    const marks = RB.yearMarks(this.counts);
    wrap.replaceChildren(
      ...years.map((y) => {
        const c = this.counts[y];
        const pct = c && marks.top ? Math.max(4, Math.round((c.total / marks.top) * 100)) : 0;
        const mark = y === marks.max ? "most" : y === marks.min ? "fewest" : "";
        const label = `${y}${c ? `, ${RB.n(c.total)} complaints` : ""}${mark ? `, ${mark} of this model's years` : ""}`;
        return h(
          "button",
          {
            type: "button",
            class: `mp-year${mark ? ` is-${mark}` : ""}`,
            "aria-pressed": String(y === this.year),
            "aria-label": label,
            title: label,
            onclick: () => void this.chooseYear(y),
          },
          h("span", { class: "mp-year-num" }, String(y)),
          h("span", { class: "mp-year-meter" }, h("span", { style: `width:${pct}%` })),
          mark ? h("span", { class: "mp-year-mark" }, mark) : null
        );
      })
    );
  }

  bind() {
    this.$("model-year").addEventListener("change", () => void this.chooseYear(Number(this.$("model-year").value)));
    this.$("check-copy").addEventListener("click", () => void this.copyChecklist());
    this.$("rail-copy").addEventListener("click", () => void this.copyChecklist());
    for (const id of ["rail-compare", "compare-add", "bar-compare"]) this.$(id).addEventListener("click", () => this.toggleCompare());
    this.$("issues-more").addEventListener("click", () => {
      this.issuesAll = !this.issuesAll;
      this.renderIssues();
    });
    this.$("tab-complaints").addEventListener("click", () => this.setEvidence({ tab: "complaints", system: "", serious: false, year: "", id: "" }));
    this.$("tab-recalls").addEventListener("click", () => this.setEvidence({ tab: "recalls", system: "", serious: false, year: "", id: "" }));
    this.$("ev-system").addEventListener("change", (e) => this.setEvidence({ system: e.target.value, id: "" }));
    this.$("ev-year").addEventListener("change", (e) => this.setEvidence({ year: e.target.value, id: "" }));
    this.$("ev-serious").addEventListener("change", (e) => this.setEvidence({ serious: e.target.checked, id: "" }));
    this.$("ev-more").addEventListener("click", () => {
      this.ev.shown += RECORDS_PAGE * 2;
      this.renderEvidenceList();
    });
    this.$("vin-form").addEventListener("submit", (e) => {
      e.preventDefault();
      this.lookupVin();
    });
    window.addEventListener("hashchange", () => this.applyHash(true));
    // Condense the identity strip once the page scrolls past it (with some hysteresis).
    const strip = this.$("model-hero");
    let ticking = false;
    window.addEventListener(
      "scroll",
      () => {
        if (ticking) return;
        ticking = true;
        requestAnimationFrame(() => {
          ticking = false;
          const y = window.scrollY;
          if (y > 120) strip.classList.add("is-condensed");
          else if (y < 40) strip.classList.remove("is-condensed");
        });
      },
      { passive: true }
    );
  }

  async chooseYear(year) {
    if (!this.entry.years.includes(year) || year === this.year) return;
    this.year = year;
    this.$("model-year").value = String(year);
    const url = new URL(window.location.href);
    url.searchParams.set("year", String(year));
    url.hash = "";
    window.history.replaceState(null, "", url);
    document.title = `${this.yearTitle} — CarProof Research`;
    this.agentBrief = null;
    this.renderYearPills();
    this.sortPhotos();
    this.renderStrip();
    await this.research();
  }

  // -------------------------------------------------------------------------
  // Research
  // -------------------------------------------------------------------------

  async research() {
    const token = ++this.token;
    const feedback = this.$("model-feedback");
    feedback.textContent = `Reading NHTSA records for the ${this.yearTitle}…`;
    document.body.classList.add("is-loading");
    try {
      const report = await App.page.researchModel({ make: this.make, model: this.entry.model, year: this.year }, true);
      if (token !== this.token) return;
      if (!report.ok) {
        feedback.textContent = report.reason;
        return;
      }
      const records = await VehicleResearch.fetchRecords(report);
      if (token !== this.token) return;
      this.report = report;
      this.analysis = RB.analyzeYear(report, records);
      this.counts[this.year] = this.countsFromAnalysis(this.analysis);
      this.saveCount(this.year, this.counts[this.year]);
      this.checklist = RB.buildChecklist(this.analysis);
      this.ev = { tab: this.analysis.total ? "complaints" : "recalls", system: "", serious: false, year: "", id: "", shown: RECORDS_PAGE };
      this.issuesAll = false;
      this.related = null;
      feedback.textContent = report.warnings?.length ? report.warnings.join(" ") : "";
      this.renderAll();
      this.applyHash(false);
      void this.loadYearCounts(token);
      void this.loadRelated(token);
    } finally {
      if (token === this.token) document.body.classList.remove("is-loading");
    }
  }

  countsFromAnalysis(a) {
    const systems = {};
    for (const s of a.systems) if (s.complaints) systems[s.system] = s.complaints;
    return { total: a.total, systems, ...a.incidents };
  }

  renderAll() {
    this.renderYearPills();
    this.renderBrief();
    this.renderChecklist();
    this.renderIssues();
    this.renderCompare();
    this.renderProfile();
    this.renderEvidence();
    this.renderIndex();
  }

  // -------------------------------------------------------------------------
  // 2. Research Brief
  // -------------------------------------------------------------------------

  /** For the agent: replace the data summary with its own brief (serif voice). */
  showAgentBrief(brief = {}) {
    const findings = (brief.findings || []).slice(0, 3).map((f) => ({
      role: ["safety", "costly", "info"].includes(f.role) ? f.role : "info",
      text: String(f.text || ""),
      evidence: f.evidence?.href ? { label: String(f.evidence.label || "records"), href: String(f.evidence.href) } : null,
    }));
    this.agentBrief = { voice: "agent", state: findings.length ? "full" : "sparse", headline: String(brief.headline || ""), findings, preparedAt: new Date().toISOString() };
    this.renderBrief();
    return { ok: true };
  }

  renderBrief() {
    const a = this.analysis;
    const sec = this.$("brief");
    if (!a) return;
    const rules = RB.ruleBrief(a, { name: this.yearTitle, year: this.year, yearInfo: RB.yearInfo(this.counts, this.year) });
    let brief = this.agentBrief || rules;
    let preview = false;
    if (!this.agentBrief && this.briefPreview) {
      brief = { ...rules, voice: "agent" };
      preview = true;
    }
    sec.hidden = false;
    sec.dataset.voice = brief.voice;
    sec.dataset.state = brief.state;
    this.$("brief-voice").textContent = brief.voice === "agent" ? (preview ? "Agent layout preview" : "CarProof Agent") : "Data summary";
    const updated = RB.formatDate(new Date(brief.preparedAt || a.researchedAt || Date.now()));
    const based = `Based on ${RB.n(a.recordCount)} NHTSA record${a.recordCount === 1 ? "" : "s"}`;
    this.$("brief-meta").textContent =
      brief.voice === "agent"
        ? [preview ? "Layout preview · text is rule-based" : "Prepared by CarProof Agent", based, `Updated ${updated}`].join(" · ")
        : [based, `Updated ${updated}`].join(" · ");
    this.$("brief-headline").textContent = brief.headline;

    const list = this.$("brief-findings");
    list.hidden = brief.state === "sparse" || !brief.findings.length;
    list.replaceChildren(
      ...brief.findings.map((f) =>
        h(
          "li",
          { class: "mp-finding", "data-role": f.role },
          h("span", { class: "mp-role-tag" }, ROLE_LABEL[f.role] || "Info"),
          h("p", {}, f.text),
          f.evidence ? h("a", { class: "mp-evidence-link", href: f.evidence.href }, `→ ${f.evidence.label}`) : null
        )
      )
    );

    this.$("brief-coverage").replaceChildren(
      h("li", { class: "mp-coverage-label" }, "Coverage"),
      ...a.coverage.map((c) => {
        const body = [icon(c.present ? "check" : "dash"), h("span", { class: "mp-cov-name" }, c.label), h("span", { class: "mp-cov-value" }, c.value)];
        return h("li", { class: c.present ? "is-present" : "is-missing" }, c.target ? h("a", { href: c.target }, body) : body);
      })
    );
  }

  // -------------------------------------------------------------------------
  // 3. What to check
  // -------------------------------------------------------------------------

  get checkedKey() {
    return `${this.make}|${VehicleResearch.modelKey(this.entry.model)}|${this.year}`;
  }

  checkedSet() {
    return new Set(readJson(CHECKED_KEY)[this.checkedKey] || []);
  }

  renderChecklist() {
    const sec = this.$("check");
    const rows = this.checklist;
    sec.hidden = !rows.length;
    if (!rows.length) return;
    const checked = this.checkedSet();
    const groups = [];
    for (const role of ["safety", "costly", "ask"]) {
      const items = rows.filter((r) => r.role === role);
      if (!items.length) continue;
      groups.push(
        h(
          "div",
          { class: "mp-check-group", "data-role": role === "ask" ? "info" : role },
          h("h3", { class: "mp-group-head" }, h("span", { class: "mp-role-tag" }, ROLE_LABEL[role]), h("span", { class: "mp-group-count" }, String(items.length))),
          h("ul", {}, items.map((r) => this.checkRow(r, checked.has(r.id))))
        )
      );
    }
    this.$("check-list").replaceChildren(...groups);
  }

  checkRow(r, isChecked) {
    const whyId = `why-${r.id.replace(/[^a-z0-9-]/gi, "_")}`;
    const box = h("input", { type: "checkbox", checked: isChecked, "aria-label": `Done: ${r.action}` });
    const toggle = h("button", { type: "button", class: "mp-why-btn", "aria-expanded": "false", "aria-controls": whyId }, "Why");
    const why = h(
      "div",
      { class: "mp-why", id: whyId, hidden: true },
      h("p", {}, r.why),
      h("a", { href: r.source.href, class: "mp-evidence-link" }, `→ ${r.source.label}`)
    );
    const row = h(
      "li",
      { class: `mp-crow${isChecked ? " is-done" : ""}` },
      h("label", { class: "mp-crow-main" }, box, h("span", { class: "mp-crow-action" }, r.action)),
      h(
        "span",
        { class: "mp-crow-tools" },
        r.link ? h("a", { href: r.link.href, target: "_blank", rel: "noopener", class: "mp-crow-link" }, r.link.label, icon("external")) : null,
        toggle
      ),
      why
    );
    box.addEventListener("change", () => {
      const all = readJson(CHECKED_KEY);
      const set = new Set(all[this.checkedKey] || []);
      if (box.checked) set.add(r.id);
      else set.delete(r.id);
      all[this.checkedKey] = [...set];
      writeJson(CHECKED_KEY, all);
      row.classList.toggle("is-done", box.checked);
    });
    toggle.addEventListener("click", () => {
      const open = toggle.getAttribute("aria-expanded") !== "true";
      toggle.setAttribute("aria-expanded", String(open));
      why.hidden = !open;
    });
    return row;
  }

  async copyChecklist() {
    const text = RB.checklistText(this.yearTitle, this.checklist, this.checkedSet(), window.location.href.split("#")[0]);
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      const area = h("textarea", { class: "sr-only" }, text);
      document.body.append(area);
      area.select();
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      area.remove();
    }
    const btn = this.$("check-copy");
    this.$("rail-feedback").textContent = ok ? `Copied ${this.checklist.length} checks.` : "Could not copy. Select the list and copy it by hand.";
    btn.textContent = ok ? "Copied ✓" : "Copy checklist";
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => {
      this.$("rail-feedback").textContent = "";
      btn.textContent = "Copy checklist";
    }, 2600);
  }

  // -------------------------------------------------------------------------
  // 4. Known issues by system
  // -------------------------------------------------------------------------

  renderIssues() {
    const systems = this.analysis.systems.filter((s) => s.complaints || s.recalls.length);
    const sec = this.$("issues");
    sec.hidden = !systems.length;
    if (!systems.length) return;
    const shown = this.issuesAll ? systems : systems.slice(0, ISSUES_SHOWN);
    this.$("issues-grid").replaceChildren(...shown.map((s, i) => this.issueCard(s, i === 0)));
    const more = this.$("issues-more");
    const rest = systems.length - ISSUES_SHOWN;
    more.hidden = rest <= 0;
    more.textContent = this.issuesAll ? "Show fewer systems" : `${rest} more system${rest === 1 ? "" : "s"}`;
  }

  issueCard(s, openFirst) {
    const a = this.analysis;
    const id = `issue-${s.system.replace(/[^a-z0-9]/gi, "-").toLowerCase()}`;
    const head = h(
      "button",
      { type: "button", class: "mp-issue-toggle", "aria-expanded": String(openFirst), "aria-controls": `${id}-body` },
      h("span", { class: "mp-issue-name" }, s.label),
      h("span", { class: "mp-chevron", "aria-hidden": "true" })
    );
    const stats = h(
      "p",
      { class: "mp-issue-stats" },
      s.complaints
        ? h("a", { href: RB.evidenceHash({ tab: "complaints", system: s.system }) }, h("span", { class: "mp-num" }, RB.n(s.complaints)), ` complaint${s.complaints === 1 ? "" : "s"}`)
        : null,
      s.recalls.length
        ? h("a", { href: RB.evidenceHash({ tab: "recalls", system: s.system }) }, h("span", { class: "mp-num" }, String(s.recalls.length)), ` recall${s.recalls.length === 1 ? "" : "s"}`)
        : null,
      incidentIcons(s.incidents, RB.evidenceHash({ tab: "complaints", system: s.system, serious: true }))
    );
    const bar = h(
      "div",
      { class: "mp-share", title: `${s.share}% of all complaints` },
      h("span", { style: `width:${s.complaints ? Math.max(1.5, s.share) : 0}%` }),
      h("span", { class: "sr-only" }, `${s.share}% of all complaints`)
    );
    const inc = RB.incidentPhrase(s.incidents);
    const summary = [
      s.complaints ? `${s.label} is named in ${RB.n(s.complaints)} of ${RB.n(a.total)} owner complaints (${s.share}%).` : `No owner complaints name the ${s.label.toLowerCase()}.`,
      inc ? `Those complaints report ${inc}.` : "",
      s.recalls.length ? `${s.recalls.length === 1 ? "One recall covers" : `${s.recalls.length} recalls cover`} this system.` : "",
    ]
      .filter(Boolean)
      .join(" ");
    const body = h(
      "div",
      { class: "mp-issue-body", id: `${id}-body`, hidden: !openFirst },
      h("p", { class: "mp-issue-summary" }, h("span", { class: "mp-voice-mini" }, "Data summary"), summary),
      s.recalls.length
        ? h(
            "ul",
            { class: "mp-issue-recalls" },
            s.recalls.map((r) =>
              h(
                "li",
                {},
                h("a", { href: RB.evidenceHash({ tab: "recalls", id: r.id }), class: "mp-id" }, r.id),
                h("span", { class: "mp-date" }, RB.formatDate(r.date)),
                h("span", { class: "mp-recall-text" }, r.leaf ? `${r.leaf}: ` : "", r.consequence || r.summary)
              )
            )
          )
        : null,
      s.excerpts.length
        ? h(
            "div",
            { class: "mp-excerpts" },
            s.excerpts.map((c) =>
              h(
                "blockquote",
                {},
                h("p", {}, `“${excerpt(c.summary)}”`),
                h(
                  "footer",
                  {},
                  incidentIcons({ crashes: c.crash ? 1 : 0, fires: c.fire ? 1 : 0, injuries: c.injuries, deaths: c.deaths }),
                  h("a", { href: RB.evidenceHash({ tab: "complaints", id: c.id }) }, `Complaint ${c.id} →`),
                  h("span", { class: "mp-date" }, RB.formatDate(c.filed))
                )
              )
            )
          )
        : null
    );
    const card = h("article", { class: "mp-issue", id, "data-role": s.role, "data-open": String(openFirst) }, h("h3", {}, head), stats, bar, body);
    head.addEventListener("click", () => {
      const open = head.getAttribute("aria-expanded") !== "true";
      // Mobile: an accordion, one card open at a time.
      if (open && window.matchMedia?.("(max-width: 760px)").matches) {
        for (const other of this.$("issues-grid").querySelectorAll(".mp-issue[data-open='true']")) {
          if (other === card) continue;
          other.dataset.open = "false";
          other.querySelector(".mp-issue-toggle").setAttribute("aria-expanded", "false");
          other.querySelector(".mp-issue-body").hidden = true;
        }
      }
      head.setAttribute("aria-expanded", String(open));
      card.dataset.open = String(open);
      body.hidden = !open;
    });
    return card;
  }

  // -------------------------------------------------------------------------
  // 5. Comparison
  // -------------------------------------------------------------------------

  get countsPrefix() {
    return `${this.make}|${VehicleResearch.modelKey(this.entry.model)}|`;
  }

  loadCachedCounts() {
    const all = readJson(COUNTS_KEY);
    for (const [key, value] of Object.entries(all)) {
      if (!key.startsWith(this.countsPrefix) || Date.now() - (value.at || 0) > COUNTS_TTL_MS) continue;
      this.counts[Number(key.slice(this.countsPrefix.length))] = value;
    }
  }

  saveCount(year, value) {
    const all = readJson(COUNTS_KEY);
    all[`${this.countsPrefix}${year}`] = { ...value, at: Date.now() };
    // Keep the store small: the 400 newest entries.
    const keys = Object.keys(all).sort((x, y) => (all[y].at || 0) - (all[x].at || 0));
    for (const k of keys.slice(400)) delete all[k];
    writeJson(COUNTS_KEY, all);
  }

  /** Complaint counts for the model's other years, nearest years first, 3 at a time. */
  async loadYearCounts(token) {
    const todo = this.entry.years.filter((y) => !this.counts[y]).sort((x, y) => Math.abs(x - this.year) - Math.abs(y - this.year) || y - x);
    if (!todo.length || this.entry.years.length < 2) return;
    let pending = null;
    const refresh = () => {
      if (pending) return;
      pending = setTimeout(() => {
        pending = null;
        if (token !== this.token) return;
        this.renderYearPills();
        this.renderCompare();
      }, 250);
    };
    await VehicleResearch.mapLimit(todo, 3, async (y) => {
      if (token !== this.token) return;
      const c = await VehicleResearch.complaintCounts(this.make, this.entry.model, y);
      if (!c.ok) return;
      const value = { total: c.total, systems: c.systems, crashes: c.crashes, fires: c.fires, injuries: c.injuries, deaths: c.deaths };
      this.counts[y] = value;
      this.saveCount(y, value);
      refresh();
    });
    if (token !== this.token) return;
    clearTimeout(pending);
    this.renderYearPills();
    this.renderCompare();
    if (!this.agentBrief) this.renderBrief(); // the year rank can now be a finding
  }

  async loadRelated(token) {
    const ids = [...new Set(this.analysis.recalls.map((r) => r.id))].slice(0, 6);
    if (!ids.length) {
      this.related = [];
      this.renderCompare();
      return;
    }
    const campaigns = [];
    await VehicleResearch.mapLimit(ids, 3, async (id) => {
      const res = await VehicleResearch.recallCampaignVehicles(id);
      const r = this.analysis.recalls.find((x) => x.id === id);
      if (res.ok) campaigns.push({ id, system: r?.system || "", vehicles: res.vehicles });
    });
    if (token !== this.token) return;
    this.related = RB.relatedModels(campaigns, { make: this.make, model: this.entry.model, year: this.year });
    this.renderCompare();
    this.renderIndex();
  }

  renderCompare() {
    const sec = this.$("compare");
    const multiYear = this.entry.years.length > 1;
    const related = this.related || [];
    sec.hidden = !multiYear && !related.length;
    this.updateCompareButtons();
    if (sec.hidden) return;
    const chart = this.$("compare-years");
    chart.hidden = !multiYear;
    if (multiYear) chart.replaceChildren(...this.yearChart().filter(Boolean));
    const rel = this.$("compare-related");
    rel.hidden = !related.length;
    if (!related.length) return;
    rel.replaceChildren(
      h("h3", { class: "mp-sub" }, "Related models"),
      h("p", { class: "mp-sub-note" }, "Named together with this model in the same recalls, so they likely share parts or a platform."),
      h(
        "ul",
        {},
        related.map((m) => {
          const year = m.years.includes(this.year) ? this.year : m.years.at(-1);
          return h(
            "li",
            {},
            h("a", { href: modelPageUrl(m.make, m.model, year), class: "mp-related-name" }, `${App.page.displayMake(m.make)} ${catalogName(m.make, m.model)}`),
            h("span", { class: "mp-related-years" }, yearRanges(m.years)),
            h(
              "span",
              { class: "mp-related-why" },
              `Shares ${m.campaigns.length === 1 ? "1 recall" : `${m.campaigns.length} recalls`} (${m.systems.map((s) => RB.systemLabel(s).toLowerCase()).join(", ")}): `,
              ...m.campaigns.flatMap((id, i) => [i ? ", " : "", h("a", { href: RB.evidenceHash({ tab: "recalls", id }), class: "mp-id" }, id)])
            )
          );
        })
      )
    );
  }

  /** Stacked bars: complaints per model year, split into the model's 3 biggest systems + other. */
  yearChart() {
    const years = this.entry.years;
    const loaded = years.filter((y) => this.counts[y]);
    const totals = {};
    for (const y of loaded) for (const [s, c] of Object.entries(this.counts[y].systems || {})) if (s !== "UNKNOWN OR OTHER") totals[s] = (totals[s] || 0) + c;
    const top = Object.entries(totals).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([s]) => s);
    const roleSeen = {};
    const series = top.map((s) => {
      const role = RB.systemRole(s);
      roleSeen[role] = (roleSeen[role] || 0) + 1;
      return { system: s, label: RB.systemLabel(s), role, shade: roleSeen[role] };
    });
    const max = Math.max(1, ...loaded.map((y) => this.counts[y].total));
    const W = 760;
    const H = 200;
    const padL = 40;
    const padB = 26;
    const top0 = 12;
    const step = (W - padL) / years.length;
    const barW = Math.max(6, Math.min(34, step * 0.62));
    const scale = (H - padB - top0) / max;
    const g = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "mp-chart", role: "img", "aria-label": `Owner complaints per model year for the ${this.title}` });
    for (const t of [0, Math.round(max / 2), max]) {
      const y = H - padB - t * scale;
      g.append(svg("line", { x1: padL, x2: W, y1: y, y2: y, class: "mp-grid" }), svg("text", { x: padL - 8, y: y + 4, class: "mp-axis", "text-anchor": "end" }, RB.n(t)));
    }
    const labelEvery = years.length > 18 ? 3 : years.length > 10 ? 2 : 1;
    years.forEach((year, i) => {
      const x = padL + i * step + (step - barW) / 2;
      const c = this.counts[year];
      const isCurrent = year === this.year;
      const link = svg("a", { href: modelPageUrl(this.make, this.entry.model, year), class: `mp-bar${isCurrent ? " is-current" : ""}`, "aria-label": c ? `${year}: ${RB.n(c.total)} complaints` : `${year}: loading` });
      link.addEventListener("click", (e) => {
        e.preventDefault();
        void this.chooseYear(year);
      });
      if (!c) {
        link.append(svg("rect", { x, y: H - padB - 2, width: barW, height: 2, class: "mp-seg-pending" }));
      } else {
        let yTop = H - padB;
        const parts = series.map((s) => ({ ...s, count: c.systems?.[s.system] || 0 }));
        const counted = parts.reduce((sum, p) => sum + p.count, 0);
        // A complaint can name several systems, so "other" is what is left of the total.
        parts.push({ system: "OTHER", label: "Other systems", role: "other", shade: 1, count: Math.max(0, c.total - counted) });
        const hitTop = H - padB - Math.max(c.total * scale, 2);
        link.append(svg("rect", { x: x - 3, y: top0, width: barW + 6, height: H - padB - top0, class: "mp-bar-hit" }));
        for (const p of parts) {
          if (!p.count) continue;
          const hgt = Math.max(0, Math.min(p.count * scale, yTop - hitTop));
          yTop -= hgt;
          link.append(svg("rect", { x, y: yTop, width: barW, height: hgt, class: `mp-seg mp-seg-${p.role} mp-shade-${p.shade}` }));
        }
        link.append(svg("title", {}, `${year}: ${RB.n(c.total)} complaints\n${parts.filter((p) => p.count).map((p) => `${p.label}: ${RB.n(p.count)}`).join("\n")}`));
        if (isCurrent) link.append(svg("rect", { x: x - 3, y: hitTop - 3, width: barW + 6, height: H - padB - hitTop + 3, class: "mp-bar-outline" }));
      }
      if (i % labelEvery === 0 || isCurrent) g.append(svg("text", { x: x + barW / 2, y: H - 8, class: `mp-axis${isCurrent ? " is-current" : ""}`, "text-anchor": "middle" }, String(year)));
      g.append(link);
    });
    const legend = h(
      "ul",
      { class: "mp-legend" },
      [...series, { label: "Other systems", role: "other", shade: 1 }].map((s) => h("li", {}, h("span", { class: `mp-swatch mp-seg-${s.role} mp-shade-${s.shade}` }), s.label))
    );
    const status = loaded.length < years.length ? h("p", { class: "mp-footnote", role: "status" }, `Loading complaint counts: ${loaded.length} of ${years.length} model years…`) : null;
    return [h("h3", { class: "mp-sub" }, "Owner complaints by model year"), g, legend, status];
  }

  updateCompareButtons() {
    if (!this.entry) return false;
    const key = VehicleResearch.modelKey(this.entry.model);
    const inList = App.page.compareItems.some((i) => i.make === this.make && VehicleResearch.modelKey(i.model) === key && i.year === this.year);
    for (const id of ["rail-compare", "compare-add", "bar-compare"]) {
      const btn = this.$(id);
      btn.textContent = inList ? (id === "bar-compare" ? "In compare ✓" : "In compare list ✓") : id === "bar-compare" ? "Compare" : `Add ${this.year} to compare`;
      btn.setAttribute("aria-pressed", String(inList));
    }
    return inList;
  }

  toggleCompare() {
    const inList = this.updateCompareButtons();
    const res = App.page.manageCompare({ action: inList ? "remove" : "add", make: this.make, model: this.entry.model, year: this.year });
    const fb = this.$("rail-feedback");
    if (!res.ok) fb.textContent = res.reason;
    else {
      fb.replaceChildren(
        document.createTextNode(inList ? "Removed from the compare list. " : `Added (${res.compareItems.length} of 4). `),
        h("a", { href: "./index.html#compare" }, "Open compare")
      );
    }
    this.updateCompareButtons();
  }

  // -------------------------------------------------------------------------
  // 6. Model profile
  // -------------------------------------------------------------------------

  async loadGallery() {
    const status = this.$("gallery-status");
    await App.page.loadPhotos();
    const cover = App.page.photoFor(this.make, this.entry.model);
    if (cover) {
      const photo = coverPhoto(cover);
      this.coverName = photo.name;
      this.photos = [photo];
      this.renderThumb();
      this.renderStrip();
    }
    try {
      const article = cover?.article || (await findModelArticle(this.brandName, this.entry.model));
      if (article) {
        status.textContent = "Loading photos from Wikipedia…";
        const [more, generations, summary] = await Promise.all([
          fetchArticlePhotos(article, this.entry.model, this.year),
          fetchGenerations(article).catch(() => new Map()),
          articleSummary(article).catch(() => null),
        ]);
        this.generations = generations;
        this.summary = summary;
        const known = new Set(this.photos.map((p) => p.name));
        this.photos = [...this.photos, ...more.filter((p) => !known.has(p.name))].slice(0, MAX_PHOTOS);
        this.sortPhotos();
        this.renderThumb();
        this.renderStrip();
        status.textContent = this.photos.length ? `Photos from the Wikipedia article “${article}” (Wikimedia Commons), tagged by the generation they show.` : "";
      }
    } catch (err) {
      status.textContent = this.photos.length ? "" : `Could not load photos from Wikipedia (${err.message}).`;
    }
    this.renderProfile();
  }

  /** Generation of a photo: its article section, else the year in its file name. */
  photoGeneration(p) {
    const bySection = this.generations.get(p.section);
    if (bySection) return bySection;
    const y = yearInName(p.name);
    return y ? generationForYear(this.generations, y) : null;
  }

  /** This year's generation first, then other tagged photos, closest model year first. */
  sortPhotos() {
    const target = generationForYear(this.generations, this.year);
    const ranked = rankGalleryFiles(this.photos, this.entry.model, this.year);
    const score = (p) => {
      const g = this.photoGeneration(p);
      return target && g?.number === target.number ? 0 : g ? 1 : 2;
    };
    this.photos = ranked.map((p, i) => ({ p, i })).sort((a, b) => score(a.p) - score(b.p) || a.i - b.i).map((x) => x.p);
  }

  renderStrip() {
    const strip = this.$("gallery-thumbs");
    const target = generationForYear(this.generations, this.year);
    strip.replaceChildren(
      ...this.photos.map((p) => {
        const g = this.photoGeneration(p);
        const match = target && g?.number === target.number;
        const tag = g ? `${g.label}${g.start ? ` · from ${g.start}` : ""}` : "Generation not stated";
        const btn = h(
          "button",
          { type: "button", class: `mp-strip-item${match ? " is-match" : ""}`, "aria-label": `${tag}. Show larger${p.caption ? `: ${p.caption}` : ""}` },
          h("img", { src: p.url, alt: "", loading: "lazy", onerror: () => btn.remove() }),
          h("span", { class: "mp-gen-tag" }, tag)
        );
        btn.addEventListener("click", () => this.showPhoto(p, tag));
        return btn;
      })
    );
    const note = this.$("profile-text").querySelector(".mp-gen-note");
    if (note) note.textContent = this.generationNote();
  }

  generationNote() {
    const target = generationForYear(this.generations, this.year);
    return target ? `By Wikipedia's generation dates, the ${this.year} model year most likely belongs to the ${target.label} (from ${target.start}); those photos come first.` : "";
  }

  showPhoto(p, tag) {
    this.$("gallery-main").hidden = false;
    this.$("gallery-main-frame").replaceChildren(
      h("img", { src: p.large, alt: `${this.title}, ${tag}${p.caption ? `: ${p.caption}` : ""}`, onerror: (e) => (e.target.src = p.url) })
    );
    this.$("gallery-main-caption").replaceChildren(
      h("span", { class: "mp-gen-tag" }, tag),
      p.caption ? ` ${p.caption} · ` : " ",
      "Photo: ",
      h("a", { href: p.fileUrl, target: "_blank", rel: "noopener" }, p.credit)
    );
    for (const item of this.$("gallery-thumbs").children) item.setAttribute("aria-current", String(item.querySelector("img")?.getAttribute("src") === p.url));
  }

  renderProfile() {
    const sec = this.$("profile");
    const extract = this.summary?.extract || "";
    const note = this.generationNote();
    this.$("profile-text").replaceChildren(
      ...(extract
        ? [
            h(
              "p",
              {},
              extract.length > 520 ? `${extract.slice(0, 520).replace(/\s+\S*$/, "")}…` : extract,
              " ",
              h("a", { href: this.summary.url, target: "_blank", rel: "noopener", class: "mp-source-link" }, "From Wikipedia")
            ),
          ]
        : []),
      ...(note ? [h("p", { class: "mp-gen-note" }, note)] : [])
    );
    const r = this.report;
    const blocks = [];
    if (r?.specs && ((r.specs.powertrains || []).length || (r.specs.dimensions || []).length)) blocks.push(App.page.specsSection(r.specs, "Specifications"));
    if (r?.safetyRatings?.variants?.length) blocks.push(App.page.section("Crash-test ratings (NHTSA 5-Star)", App.page.safetyTable(r.safetyRatings.variants)));
    if (r?.fuelEconomy?.variants?.length) blocks.push(App.page.section("Fuel economy (EPA)", App.page.fuelTable(r.fuelEconomy.variants)));
    this.$("profile-data").replaceChildren(...blocks);
    sec.hidden = !this.photos.length && !extract && !blocks.length;
    this.renderIndex();
  }

  // -------------------------------------------------------------------------
  // 7. Evidence and sources
  // -------------------------------------------------------------------------

  renderEvidence() {
    const a = this.analysis;
    this.$("evidence").hidden = !a.recordCount;
    this.$("tab-complaints").textContent = `Complaints (${RB.n(a.total)})`;
    this.$("tab-recalls").textContent = `Recalls (${RB.n(a.recalls.length)})`;
    this.$("tab-complaints").disabled = !a.total;
    this.$("tab-recalls").disabled = !a.recalls.length;
    this.renderEvidenceFilters();
    this.renderEvidenceList();
    this.renderMethod();
  }

  renderEvidenceFilters() {
    const a = this.analysis;
    const isComplaints = this.ev.tab === "complaints";
    this.$("tab-complaints").setAttribute("aria-selected", String(isComplaints));
    this.$("tab-recalls").setAttribute("aria-selected", String(!isComplaints));
    const systems = a.systems.filter((s) => (isComplaints ? s.complaints : s.recalls.length));
    const sel = this.$("ev-system");
    sel.replaceChildren(new Option("All systems", ""), ...systems.map((s) => new Option(`${s.label} (${isComplaints ? s.complaints : s.recalls.length})`, s.system)));
    sel.value = systems.some((s) => s.system === this.ev.system) ? this.ev.system : "";
    const years = [...new Set(a.complaints.map((c) => c.filed?.getUTCFullYear()).filter(Boolean))].sort((x, y) => y - x);
    const ysel = this.$("ev-year");
    ysel.replaceChildren(new Option("Any year", ""), ...years.map((y) => new Option(String(y), String(y))));
    ysel.value = years.map(String).includes(String(this.ev.year)) ? String(this.ev.year) : "";
    this.$("ev-year-wrap").hidden = !isComplaints || years.length < 2;
    this.$("ev-serious-wrap").hidden = !isComplaints || !a.serious;
    this.$("ev-serious").checked = isComplaints && this.ev.serious;
  }

  filteredRecords() {
    const a = this.analysis;
    const { tab, system, serious, year } = this.ev;
    if (tab === "recalls") return a.recalls.filter((r) => !system || r.system === system);
    return a.complaints.filter((c) => (!system || c.systems.includes(system)) && (!serious || c.serious) && (!year || String(c.filed?.getUTCFullYear()) === String(year)));
  }

  renderEvidenceList() {
    const rows = this.filteredRecords();
    if (this.ev.id) {
      const at = rows.findIndex((r) => r.id === this.ev.id);
      if (at >= this.ev.shown) this.ev.shown = at + 1;
    }
    const shown = rows.slice(0, this.ev.shown);
    const list = this.$("evidence-list");
    list.replaceChildren(...shown.map((r) => (this.ev.tab === "recalls" ? this.recallRow(r) : this.complaintRow(r))));
    if (!rows.length) list.append(h("li", { class: "mp-rec-empty" }, "No records match these filters."));
    const total = this.ev.tab === "recalls" ? this.analysis.recalls.length : this.analysis.total;
    this.$("ev-count").textContent = `Showing ${RB.n(shown.length)} of ${RB.n(rows.length)}${rows.length !== total ? ` (${RB.n(total)} in all)` : ""}`;
    const more = this.$("ev-more");
    more.hidden = shown.length >= rows.length;
    more.textContent = `Show ${RB.n(Math.min(RECORDS_PAGE * 2, rows.length - shown.length))} more`;
  }

  /** Full text stays in the page; long records are collapsed, never cut. */
  recordText(paragraphs, open) {
    const body = h(
      "div",
      { class: `mp-rec-text${open ? " is-open" : ""}` },
      paragraphs.filter((p) => p[1]).map(([label, text]) => h("p", {}, label ? h("strong", {}, `${label}: `) : null, text))
    );
    const long = paragraphs.reduce((sum, p) => sum + String(p[1] || "").length, 0) > 320;
    if (!long) {
      body.classList.add("is-open");
      return [body];
    }
    const btn = h("button", { type: "button", class: "mp-rec-more", "aria-expanded": String(open) }, open ? "Collapse" : "Show full text");
    btn.addEventListener("click", () => {
      const now = !body.classList.contains("is-open");
      body.classList.toggle("is-open", now);
      btn.setAttribute("aria-expanded", String(now));
      btn.textContent = now ? "Collapse" : "Show full text";
    });
    return [body, btn];
  }

  complaintRow(c) {
    const open = c.id === this.ev.id;
    return h(
      "li",
      { class: `mp-rec${open ? " is-target" : ""}`, id: `rec-${c.id}` },
      h(
        "div",
        { class: "mp-rec-head" },
        h("span", { class: "mp-id" }, c.id),
        h("span", { class: "mp-date" }, RB.formatDate(c.filed)),
        h("span", { class: "mp-rec-sys" }, c.systems.map((s) => RB.systemLabel(s)).join(" · ")),
        incidentIcons({ crashes: c.crash ? 1 : 0, fires: c.fire ? 1 : 0, injuries: c.injuries, deaths: c.deaths })
      ),
      ...this.recordText([["", c.summary]], open)
    );
  }

  recallRow(r) {
    const open = r.id === this.ev.id;
    return h(
      "li",
      { class: `mp-rec${open ? " is-target" : ""}`, id: `rec-${r.id}`, "data-role": "safety" },
      h(
        "div",
        { class: "mp-rec-head" },
        h("span", { class: "mp-id" }, r.id),
        h("span", { class: "mp-date" }, RB.formatDate(r.date)),
        h("span", { class: "mp-rec-sys" }, `${RB.systemLabel(r.system)}${r.leaf ? ` · ${r.leaf}` : ""}`),
        r.parkIt ? h("span", { class: "mp-flag" }, "Do not drive") : null,
        r.parkOutside ? h("span", { class: "mp-flag" }, "Park outside") : null,
        h("a", { class: "mp-rec-src", href: `${RB.NHTSA_RECALL_LOOKUP}?nhtsaId=${encodeURIComponent(r.id)}`, target: "_blank", rel: "noopener" }, "NHTSA ", icon("external"))
      ),
      ...this.recordText(
        [
          ["Summary", r.summary],
          ["Consequence", r.consequence],
          ["Remedy", r.remedy],
        ],
        open
      )
    );
  }

  renderMethod() {
    const sources = this.report?.provenance?.sources || [];
    this.$("evidence-method").replaceChildren(
      h("h3", { class: "mp-sub" }, "Method and sources"),
      h(
        "p",
        {},
        "Recalls and owner complaints come from NHTSA and cover every vehicle of this model year, not one car. Complaints are owner reports that NHTSA has not verified. " +
          "A complaint can name several systems, so system counts can add up to more than the total. Systems are ranked with serious incidents (deaths, fires, injuries, crashes) first, then by volume. " +
          "Counts aren't adjusted for how many cars were sold. The data summary is written by fixed rules from these counts, not by an AI."
      ),
      h("ul", { class: "mp-sources" }, sources.map((u) => h("li", {}, h("a", { href: u, target: "_blank", rel: "noopener" }, u.replace(/^https:\/\//, "")))))
    );
  }

  setEvidence(change = {}) {
    Object.assign(this.ev, change);
    if (!("shown" in change)) this.ev.shown = RECORDS_PAGE;
    this.renderEvidenceFilters();
    this.renderEvidenceList();
  }

  /** "#ev=complaints&system=POWER+TRAIN&serious=1&id=123" → filtered, scrolled, highlighted. */
  applyHash(scroll) {
    const f = RB.parseEvidenceHash(window.location.hash);
    if (!f || !this.analysis) return;
    this.setEvidence({ tab: f.tab, system: f.system, serious: f.serious, year: "", id: f.id });
    const target = (f.id && this.$(`rec-${f.id}`)) || this.$("evidence");
    target.classList.remove("mp-flash");
    void target.offsetWidth;
    target.classList.add("mp-flash");
    if (scroll || f.id || f.system || f.serious) {
      const smooth = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: f.id ? "center" : "start" });
    }
  }

  // -------------------------------------------------------------------------
  // Rail
  // -------------------------------------------------------------------------

  renderIndex() {
    const list = this.$("mp-index");
    const visible = SECTIONS.filter(([id]) => !this.$(id).hidden);
    list.replaceChildren(...visible.map(([id, label]) => h("li", {}, h("a", { href: `#${id}`, "data-section": id }, label))));
    if (!this.indexObserver && "IntersectionObserver" in window) {
      this.indexObserver = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            for (const a of this.$("mp-index").querySelectorAll("a")) a.toggleAttribute("aria-current", a.dataset.section === e.target.id);
          }
        },
        { rootMargin: "-30% 0px -60% 0px" }
      );
      for (const [id] of SECTIONS) this.indexObserver.observe(this.$(id));
    }
  }

  lookupVin() {
    const vin = this.$("vin-input").value.trim().toUpperCase();
    const fb = this.$("vin-feedback");
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) {
      fb.textContent = "A VIN has 17 letters and digits, without I, O or Q.";
      return;
    }
    fb.textContent = "";
    window.open(`${RB.NHTSA_RECALL_LOOKUP}?vin=${encodeURIComponent(vin)}`, "_blank", "noopener");
  }
}

if (typeof window !== "undefined" && document.getElementById("model-hero")) {
  void new ModelPage().init();
}
