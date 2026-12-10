/**
 * Model-level vehicle research (no VIN, no listings). Zero DOM access.
 *
 * Catalog: Make → Model → Year comes from NHTSA vPIC, limited to passenger cars,
 * multipurpose vehicles (SUVs, vans) and trucks, so motorcycles never appear.
 *
 * Research: NHTSA's recall and complaint databases file one model under several
 * names (2020 "F-150" recalls, but most complaints under "F-150 SUPER CREW";
 * "MODEL Y  5-SEAT" with two spaces). A model is therefore researched as a family:
 * every NHTSA name for that model year that starts with the model's name is queried,
 * and results are merged without duplicates. A more specific sibling model keeps its
 * own names ("COROLLA CROSS" is not part of "Corolla").
 *
 * Every request has a timeout so a slow government API cannot stall the page.
 */

import { ClaimDiffEngine } from "./claim-diff.js";

const asArray = (val) => (Array.isArray(val) ? val : val ? [val] : []);
const NHTSA = "https://api.nhtsa.gov";
const VPIC = "https://vpic.nhtsa.dot.gov/api/vehicles";
const EPA = "https://www.fueleconomy.gov/ws/rest";
const EPA_HEADERS = { Accept: "application/json" };
const LIGHT_VEHICLE_TYPES = ["car", "mpv", "truck"];

/** vPIC matches makes by substring ("RAM" also returns "PYRAMID"), so keep exact make rows only. */
function sameMake(row, makeName) {
  return !row?.Make_Name || String(row.Make_Name).trim().toUpperCase() === makeName;
}

/** "2000-2005,2010" ⇄ [2010, 2005, 2004, …, 2000] (newest first), used by the bundled catalog. */
function expandYears(text) {
  const years = [];
  for (const part of String(text || "").split(",")) {
    const [a, b] = part.split("-").map(Number);
    if (!Number.isInteger(a)) continue;
    for (let y = a; y <= (Number.isInteger(b) ? b : a); y += 1) years.push(y);
  }
  return years.sort((x, y) => y - x);
}

function compressYears(years) {
  const asc = [...new Set(years)].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < asc.length; i += 1) {
    let j = i;
    while (j + 1 < asc.length && asc[j + 1] === asc[j] + 1) j += 1;
    parts.push(i === j ? String(asc[i]) : `${asc[i]}-${asc[j]}`);
    i = j;
  }
  return parts.join(",");
}

const MAKE_ALIASES = {
  MERCEDES: "MERCEDES-BENZ",
  "MERCEDES BENZ": "MERCEDES-BENZ",
  BENZ: "MERCEDES-BENZ",
  VW: "VOLKSWAGEN",
  CHEVY: "CHEVROLET",
  LANDROVER: "LAND ROVER",
  "RANGE ROVER": "LAND ROVER",
  "ALFA-ROMEO": "ALFA ROMEO",
};

export class VehicleResearch {
  static DEFAULT_TIMEOUT_MS = 15000;
  static COMPLAINTS_TIMEOUT_MS = 25000;
  static FIRST_YEAR = 2000;
  static CONCURRENCY = 8;
  static MAX_COMPARE = 4;
  static MAX_FAMILY_NAMES = 6;

  /** In-memory catalog cache: MAKE → catalog result. */
  static catalogCache = new Map();

  static lastYear() {
    return new Date().getFullYear() + 1;
  }

  // ---------------------------------------------------------------------------
  // HTTP helpers
  // ---------------------------------------------------------------------------

  /**
   * Wrap fetch so headers AND body must arrive within timeoutMs.
   * Returns a Response-like object: { ok, status, json() }. The body is parsed for
   * every status because NHTSA answers "no results" with HTTP 400 and a valid JSON body.
   */
  static timedFetch(fetchImpl = globalThis.fetch, timeoutMs = VehicleResearch.DEFAULT_TIMEOUT_MS) {
    return async (url, init = {}) => {
      const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          ctl?.abort();
          let host = String(url);
          try {
            host = new URL(url).host;
          } catch {
            // keep raw url
          }
          reject(new Error(`${host} did not answer within ${Math.round(timeoutMs / 1000)}s`));
        }, timeoutMs);
      });
      const work = (async () => {
        const resp = await fetchImpl(url, ctl ? { ...init, signal: ctl.signal } : init);
        let data = null;
        try {
          data = await resp.json();
        } catch {
          data = null;
        }
        return { ok: resp.ok, status: resp.status, json: async () => data };
      })();
      work.catch(() => {});
      try {
        return await Promise.race([work, timeout]);
      } finally {
        clearTimeout(timer);
      }
    };
  }

  /** Fetch JSON and never throw: { ok, status, data, error }. NHTSA's "HTTP 400 + empty results" counts as ok. */
  static async getJson(url, fetcher, init = {}) {
    try {
      const resp = await fetcher(url, init);
      const data = await resp.json();
      if (resp.ok) return { ok: true, status: resp.status, data, error: null };
      const emptyResults = data && (Array.isArray(data.results) || Array.isArray(data.Results));
      if (resp.status === 400 && emptyResults) return { ok: true, status: resp.status, data, error: null };
      return { ok: false, status: resp.status, data: null, error: `HTTP ${resp.status}` };
    } catch (err) {
      return { ok: false, status: null, data: null, error: err?.message || String(err) };
    }
  }

  /** Run fn over items with at most `limit` in flight. */
  static async mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const worker = async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
  }

  // ---------------------------------------------------------------------------
  // Names
  // ---------------------------------------------------------------------------

  static normalizeMake(make) {
    const up = String(make || "").trim().toUpperCase().replace(/\s+/g, " ");
    return MAKE_ALIASES[up] || up;
  }

  /** Display name for a vPIC model: drops "(PHEV)"-style suffixes and extra spaces. */
  static cleanModelName(model) {
    return String(model || "").replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim();
  }

  static modelKey(value) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  }

  /** Keys a model may appear under: "Mazda3" also matches EPA "3 4-Door". */
  static modelKeys(model, make) {
    const key = VehicleResearch.modelKey(model);
    const keys = new Set([key]);
    const mk = VehicleResearch.modelKey(make);
    if (mk && key.startsWith(mk) && key.length > mk.length) keys.add(key.slice(mk.length));
    // Mercedes-style "GLC-Class" also matches "GLC".
    if (key.endsWith("class") && key.length > 5) keys.add(key.slice(0, -5));
    return keys;
  }

  /** Length of the longest leading-token prefix of `name` equal to one of `keys` (0 = none). */
  static prefixMatchLength(name, keys) {
    const tokens = String(name || "").toLowerCase().split(/[\s/]+/).filter(Boolean);
    let acc = "";
    let best = 0;
    const maxLen = Math.max(0, ...Array.from(keys, (k) => k.length));
    for (const t of tokens) {
      acc += VehicleResearch.modelKey(t);
      if (keys.has(acc)) best = acc.length;
      if (acc.length >= maxLen) break;
    }
    return best;
  }

  /**
   * Names (from another source) that belong to `target`, letting the more specific
   * sibling win: EPA "Corolla Cross AWD" goes to "Corolla Cross", not "Corolla".
   * Fallbacks, used only when nothing matched exactly:
   *   same first word   (NHTSA "SILVERADO 1500" ↔ EPA "Silverado 4WD")
   *   name + digits     (vPIC "GLC" ↔ EPA "GLC300 4matic")
   */
  static assignNames(names, target, siblings, make) {
    const keyed = Array.from(new Set([target, ...siblings])).map((m) => ({
      model: m,
      keys: VehicleResearch.modelKeys(m, make),
    }));
    const owner = (name) => {
      let best = null;
      let bestLen = 0;
      for (const k of keyed) {
        const len = VehicleResearch.prefixMatchLength(name, k.keys);
        if (len > bestLen) {
          best = k.model;
          bestLen = len;
        }
      }
      return best;
    };
    const exact = names.filter((n) => owner(n) === target);
    if (exact.length) return exact;

    const firstKey = (s) => VehicleResearch.modelKey(String(s).trim().split(/\s+/)[0]);
    const targetFirst = firstKey(target);
    if (targetFirst.length >= 3) {
      const sameFirst = names.filter((n) => owner(n) === null && firstKey(n) === targetFirst);
      if (sameFirst.length) return sameFirst;
    }
    const targetKeys = Array.from(VehicleResearch.modelKeys(target, make)).filter((k) => k.length >= 2);
    return names.filter((n) => {
      const f = firstKey(n);
      return owner(n) === null && targetKeys.some((k) => f.startsWith(k) && /^\d+[a-z]*$/.test(f.slice(k.length)));
    });
  }

  static validateYear(year) {
    const y = Number(year);
    if (!Number.isInteger(y) || y < 1981 || y > VehicleResearch.lastYear()) {
      return { ok: false, reason: `year must be a whole number between 1981 and ${VehicleResearch.lastYear()}.`, field: "year" };
    }
    return { ok: true, year: y };
  }

  // ---------------------------------------------------------------------------
  // Catalog: Make → Model → Years (vPIC)
  // ---------------------------------------------------------------------------

  /** All-time light-vehicle model keys for a make (cars, MPVs/SUVs, trucks). */
  static async lightVehicleKeys(make, fetcher) {
    const m = encodeURIComponent(make);
    const lists = await Promise.all(
      LIGHT_VEHICLE_TYPES.map((t) => VehicleResearch.getJson(`${VPIC}/GetModelsForMakeYear/make/${m}/vehicletype/${t}?format=json`, fetcher))
    );
    const keys = new Set();
    const types = new Map(); // model key → ["car" | "mpv" | "truck", …]
    lists.forEach((list, i) => {
      for (const row of asArray(list.data?.Results)) {
        if (!sameMake(row, make)) continue;
        const key = VehicleResearch.modelKey(VehicleResearch.cleanModelName(row.Model_Name));
        if (!key) continue;
        keys.add(key);
        if (!types.has(key)) types.set(key, []);
        if (!types.get(key).includes(LIGHT_VEHICLE_TYPES[i])) types.get(key).push(LIGHT_VEHICLE_TYPES[i]);
      }
    });
    return { ok: lists.some((l) => l.ok), keys, types };
  }

  /** vPIC model display names for one make and year (all vehicle types). */
  static async vpicModelsForYear(make, year, fetcher) {
    const url = `${VPIC}/GetModelsForMakeYear/make/${encodeURIComponent(make)}/modelyear/${year}?format=json`;
    const res = await VehicleResearch.getJson(url, fetcher);
    const byKey = new Map();
    for (const row of asArray(res.data?.Results)) {
      if (!sameMake(row, make)) continue;
      const name = VehicleResearch.cleanModelName(row.Model_Name);
      const key = VehicleResearch.modelKey(name);
      if (key && !byKey.has(key)) byKey.set(key, name);
    }
    return { ok: res.ok, names: Array.from(byKey.values()), url };
  }

  /**
   * Every light-vehicle model of a make from FIRST_YEAR to next year, with its years.
   * Cached in memory per make; pass opts.refresh to rebuild.
   */
  static async listModelsForMake(make, opts = {}) {
    const makeName = VehicleResearch.normalizeMake(make);
    if (!makeName || makeName.length > 40) {
      return { ok: false, reason: "Provide a vehicle make such as Toyota or Ford.", field: "make" };
    }
    const cached = VehicleResearch.catalogCache.get(makeName);
    if (cached && !opts.refresh) return cached;

    const fetcher = VehicleResearch.timedFetch(opts.fetchImpl, opts.timeoutMs);
    const from = opts.firstYear || VehicleResearch.FIRST_YEAR;
    const to = opts.lastYear || VehicleResearch.lastYear();
    const years = [];
    for (let y = to; y >= from; y -= 1) years.push(y);

    opts.onTrace?.("NHTSA vPIC Catalog", `${VPIC}/GetModelsForMakeYear/make/${makeName}/modelyear/{year}`, `Building ${makeName} model catalog ${from}–${to}`);
    const [allowed, perYear] = await Promise.all([
      VehicleResearch.lightVehicleKeys(makeName, fetcher),
      VehicleResearch.mapLimit(years, VehicleResearch.CONCURRENCY, (y) => VehicleResearch.vpicModelsForYear(makeName, y, fetcher)),
    ]);

    const reached = perYear.filter((r) => r.ok).length;
    if (reached === 0) {
      return { ok: false, reason: "Could not reach NHTSA vPIC to list models. Check the connection and try again.", field: "make" };
    }

    const byKey = new Map();
    perYear.forEach((res, i) => {
      for (const name of res.names) {
        const key = VehicleResearch.modelKey(name);
        if (allowed.ok && !allowed.keys.has(key)) continue;
        if (!byKey.has(key)) byKey.set(key, { model: name, years: new Set() });
        byKey.get(key).years.add(years[i]);
      }
    });
    if (byKey.size === 0) {
      return { ok: false, reason: `NHTSA has no ${from}–${to} cars, SUVs or trucks for make "${makeName}".`, field: "make" };
    }

    const models = Array.from(byKey.values())
      .map(({ model, years: set }) => {
        const ys = Array.from(set).sort((a, b) => b - a);
        const types = allowed.types?.get(VehicleResearch.modelKey(model)) || [];
        return { model, types, years: ys, firstYear: ys[ys.length - 1], lastYear: ys[0] };
      })
      .sort((a, b) => b.lastYear - a.lastYear || a.model.localeCompare(b.model));

    const result = {
      ok: true,
      make: makeName,
      yearRange: { from, to },
      modelCount: models.length,
      partial: reached < years.length,
      source: "live",
      models,
    };
    VehicleResearch.catalogCache.set(makeName, result);
    return result;
  }

  // ---------------------------------------------------------------------------
  // Bundled catalog (data/catalog.js, built by `npm run build:catalog`)
  // ---------------------------------------------------------------------------

  /** Readable names for vPIC vehicle types. */
  // vPIC's "truck" class is the U.S. light-truck class: pickups, but also some SUVs and vans.
  static BODY_TYPES = { car: "Car", mpv: "SUV / van", truck: "Truck class (pickups, some SUVs)" };

  /** Catalog result → compact rows [model, "car/mpv", "2000-2005,2010"] for the bundle. */
  static compactCatalog(catalog) {
    return catalog.models.map((m) => [m.model, (m.types || []).join("/"), compressYears(m.years)]);
  }

  /** One make's compact rows → the same shape listModelsForMake returns. */
  static expandCatalog(make, rows, bundle = {}) {
    const models = rows.map(([model, types, years]) => {
      const ys = expandYears(years);
      return { model, types: types ? types.split("/") : [], years: ys, firstYear: ys[ys.length - 1], lastYear: ys[0] };
    });
    return {
      ok: true,
      make,
      yearRange: bundle.yearRange || { from: VehicleResearch.FIRST_YEAR, to: VehicleResearch.lastYear() },
      modelCount: models.length,
      partial: false,
      source: "bundled",
      generatedAt: bundle.generatedAt || null,
      models,
    };
  }

  /**
   * Load a bundled catalog { generatedAt, yearRange, makes: { MAKE: rows } } into the
   * in-memory cache. Makes already cached (for example from a fresher live lookup) are kept.
   */
  static seedCatalog(bundle, opts = {}) {
    let seeded = 0;
    for (const [make, rows] of Object.entries(bundle?.makes || {})) {
      if (!opts.overwrite && VehicleResearch.catalogCache.has(make)) continue;
      VehicleResearch.catalogCache.set(make, VehicleResearch.expandCatalog(make, rows, bundle));
      seeded += 1;
    }
    return seeded;
  }

  /**
   * Search every cached catalog at once.
   * filters: { query, make, type: "car" | "mpv" | "truck", year, current, limit, offset }
   * current: true = has the newest model year in the catalog, false = discontinued.
   */
  static searchCatalog(filters = {}) {
    const query = VehicleResearch.modelKey(filters.query || "");
    const make = filters.make ? VehicleResearch.normalizeMake(filters.make) : "";
    const type = filters.type ? String(filters.type).toLowerCase() : "";
    if (type && !VehicleResearch.BODY_TYPES[type]) {
      return { ok: false, reason: 'type must be "car", "mpv" or "truck".', field: "type" };
    }
    const year = filters.year ? Number(filters.year) : null;
    const limit = Math.min(Math.max(Number(filters.limit) || 50, 1), 2000);
    const offset = Math.max(Number(filters.offset) || 0, 0);

    const rows = [];
    let newest = 0;
    for (const catalog of VehicleResearch.catalogCache.values()) {
      if (!catalog?.ok) continue;
      for (const m of catalog.models) newest = Math.max(newest, m.lastYear);
    }
    for (const catalog of VehicleResearch.catalogCache.values()) {
      if (!catalog?.ok || (make && catalog.make !== make)) continue;
      for (const m of catalog.models) {
        if (type && !m.types?.includes(type)) continue;
        if (year && !m.years.includes(year)) continue;
        const isCurrent = m.lastYear >= newest - 1;
        if (filters.current === true && !isCurrent) continue;
        if (filters.current === false && isCurrent) continue;
        if (query) {
          const key = VehicleResearch.modelKey(m.model);
          const full = VehicleResearch.modelKey(`${catalog.make} ${m.model}`);
          if (!key.includes(query) && !full.startsWith(query)) continue;
        }
        rows.push({ make: catalog.make, ...m, current: isCurrent });
      }
    }
    rows.sort((a, b) => a.make.localeCompare(b.make) || a.model.localeCompare(b.model));
    return {
      ok: true,
      totalMatches: rows.length,
      count: Math.min(limit, Math.max(rows.length - offset, 0)),
      offset,
      makes: new Set(rows.map((r) => r.make)).size,
      models: rows.slice(offset, offset + limit),
    };
  }

  /** Years NHTSA has for one make + model (uses the make catalog). */
  static async listYears(make, model, opts = {}) {
    const catalog = await VehicleResearch.listModelsForMake(make, opts);
    if (!catalog.ok) return catalog;
    const hit = VehicleResearch.findModel(catalog, model);
    if (!hit.ok) return hit;
    return { ok: true, make: catalog.make, model: hit.model.model, years: hit.model.years };
  }

  /** Find a model in a catalog by its normalized key; suggest close names otherwise. */
  static findModel(catalog, model) {
    const key = VehicleResearch.modelKey(model);
    const hit = catalog.models.find((m) => VehicleResearch.modelKey(m.model) === key);
    if (hit) return { ok: true, model: hit };
    const suggestions = catalog.models
      .filter((m) => key && (VehicleResearch.modelKey(m.model).includes(key) || key.includes(VehicleResearch.modelKey(m.model))))
      .slice(0, 8)
      .map((m) => m.model);
    return {
      ok: false,
      reason: `No model "${model}" for ${catalog.make}.${suggestions.length ? ` Did you mean: ${suggestions.join(", ")}?` : ""}`,
      field: "model",
      suggestions,
    };
  }

  // ---------------------------------------------------------------------------
  // NHTSA names for one model year (recall / complaint / safety databases)
  // ---------------------------------------------------------------------------

  /** Raw NHTSA names (spacing kept, it matters to the API) from the complaint and safety lists. */
  static async nhtsaNamesForYear(make, year, fetcher) {
    const m = encodeURIComponent(make);
    const [products, safety] = await Promise.all([
      VehicleResearch.getJson(`${NHTSA}/products/vehicle/models?modelYear=${year}&make=${m}&issueType=c`, fetcher),
      VehicleResearch.getJson(`${NHTSA}/SafetyRatings/modelyear/${year}/make/${m}?format=json`, fetcher),
    ]);
    const complaintNames = Array.from(new Set(asArray(products.data?.results).map((r) => String(r.model || "")).filter(Boolean)));
    const safetyNames = Array.from(new Set(asArray(safety.data?.Results).map((r) => String(r.Model || "")).filter(Boolean)));
    return { complaintNames, safetyNames };
  }

  /** Merge NHTSA result rows from several family names without duplicates. */
  static mergeRows(lists, idField) {
    const seen = new Set();
    const out = [];
    for (const rows of lists) {
      for (const row of rows) {
        const id = row?.[idField];
        if (id && seen.has(id)) continue;
        if (id) seen.add(id);
        out.push(row);
      }
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Per-source fetchers
  // ---------------------------------------------------------------------------

  static async fetchSafetyVariants(make, safetyModelNames, year, fetcher, onTrace = null, maxVariants = 4) {
    if (!safetyModelNames.length) return null;
    const lists = await Promise.all(
      safetyModelNames.map(async (name) => {
        const url = `${NHTSA}/SafetyRatings/modelyear/${year}/make/${encodeURIComponent(make)}/model/${encodeURIComponent(name)}?format=json`;
        onTrace?.("NHTSA SafetyRatings", url, `Querying 5-star ratings for ${year} ${make} ${name}`);
        const res = await VehicleResearch.getJson(url, fetcher);
        return asArray(res.data?.Results);
      })
    );
    const variants = lists.flat().slice(0, maxVariants);
    if (!variants.length) return null;
    const details = await Promise.all(
      variants.map(async (v) => {
        const url = `${NHTSA}/SafetyRatings/VehicleId/${encodeURIComponent(v.VehicleId)}?format=json`;
        const res = await VehicleResearch.getJson(url, fetcher);
        const row = res.data?.Results?.[0];
        if (!row) return null;
        return {
          vehicleId: v.VehicleId,
          description: row.VehicleDescription || v.VehicleDescription || "",
          overallRating: row.OverallRating || "Not Rated",
          frontCrashRating: row.OverallFrontCrashRating || "Not Rated",
          sideCrashRating: row.OverallSideCrashRating || "Not Rated",
          rolloverRating: row.RolloverRating || "Not Rated",
          electronicStabilityControl: row.NHTSAElectronicStabilityControl || "",
          forwardCollisionWarning: row.NHTSAForwardCollisionWarning || "",
          laneDepartureWarning: row.NHTSALaneDepartureWarning || "",
          rolloverRisk: row.RolloverPossibility ? Number(row.RolloverPossibility) : null,
          sourceUrl: url,
        };
      })
    );
    const rated = details.filter(Boolean);
    return rated.length ? { variants: rated, modelNames: safetyModelNames } : null;
  }

  static async fetchFuelVariants(make, model, year, siblings, fetcher, onTrace = null, maxVehicles = 8) {
    const makesUrl = `${EPA}/vehicle/menu/make?year=${year}`;
    onTrace?.("FuelEconomy.gov", makesUrl, `Querying EPA MPG for ${year} ${make} ${model}`);
    const makes = await VehicleResearch.getJson(makesUrl, fetcher, { headers: EPA_HEADERS });
    const epaMake = asArray(makes.data?.menuItem)
      .map((m) => String(m.value || ""))
      .find((v) => VehicleResearch.normalizeMake(v) === make) || (makes.ok ? null : make);
    if (!epaMake) return null;

    const modelsUrl = `${EPA}/vehicle/menu/model?year=${year}&make=${encodeURIComponent(epaMake)}`;
    const models = await VehicleResearch.getJson(modelsUrl, fetcher, { headers: EPA_HEADERS });
    const epaNames = asArray(models.data?.menuItem).map((m) => String(m.value || "")).filter(Boolean);
    // Shorter names first: "F150 Pickup 2WD" before "F150 2WD FFV BASE PAYLOAD LT".
    let matched = VehicleResearch.assignNames(epaNames, model, siblings, make);
    if (!matched.length) matched = VehicleResearch.classEpaNames(epaNames, model);
    matched.sort((a, b) => a.length - b.length);
    if (!matched.length) return null;

    const optionLists = await Promise.all(
      matched.slice(0, 4).map(async (epaModel) => {
        const url = `${EPA}/vehicle/menu/options?year=${year}&make=${encodeURIComponent(epaMake)}&model=${encodeURIComponent(epaModel)}`;
        const res = await VehicleResearch.getJson(url, fetcher, { headers: EPA_HEADERS });
        return asArray(res.data?.menuItem).slice(0, 3).map((o) => ({ epaModel, option: String(o.text || ""), id: String(o.value || "") }));
      })
    );
    const picks = optionLists.flat().filter((o) => o.id).slice(0, maxVehicles);
    const vehicles = await Promise.all(
      picks.map(async (pick) => {
        const url = `${EPA}/vehicle/${encodeURIComponent(pick.id)}`;
        const res = await VehicleResearch.getJson(url, fetcher, { headers: EPA_HEADERS });
        const veh = res.data;
        if (!veh || !veh.id) return null;
        return {
          epaVehicleId: String(veh.id),
          epaModel: veh.model || pick.epaModel,
          option: pick.option,
          drive: veh.drive || "",
          engineDisplacementL: veh.displ ? Number(veh.displ) : null,
          cylinders: veh.cylinders ? Number(veh.cylinders) : null,
          transmission: veh.trany || "",
          powertrain: veh.atvType || "Gasoline",
          fuelType: veh.fuelType1 || veh.fuelType || "",
          cityMpg: Number(veh.city08 || 0),
          highwayMpg: Number(veh.highway08 || 0),
          combinedMpg: Number(veh.comb08 || 0),
          annualFuelCostUsd: Number(veh.fuelCost08 || 0),
          co2GramsPerMile: Number(veh.co2TailpipeGpm || 0),
          vehicleClass: veh.VClass || "",
          engineDescription: veh.eng_dscr || "",
          turbocharged: veh.tCharger === "T" || veh.tCharger === true,
          supercharged: veh.sCharger === "S",
          startStop: veh.startStop === "Y" ? true : veh.startStop === "N" ? false : null,
          electricRangeMiles: Number(veh.range || 0) || null,
          electricMotor: veh.evMotor || "",
          chargeHours240V: Number(veh.charge240 || 0) || null,
          fuelEconomyScore: Number(veh.feScore) > 0 ? Number(veh.feScore) : null,
          greenhouseGasScore: Number(veh.ghgScore) > 0 ? Number(veh.ghgScore) : null,
          sourceUrl: url,
        };
      })
    );
    const variants = vehicles.filter(Boolean);
    return variants.length ? { epaMake, matchedEpaModels: matched, variants } : null;
  }

  // ---------------------------------------------------------------------------
  // Specifications
  // ---------------------------------------------------------------------------

  /** "CX-5 AWD 4DR SUV" → ["cx", "5", "awd", "4dr", "suv"] */
  static nameTokens(name) {
    return String(name || "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
  }

  /** Does a spec-sheet name start with the model's words? ("CX-50 …" is not a "CX-5".) */
  static startsWithModel(rowName, model) {
    let row = VehicleResearch.nameTokens(rowName);
    const target = VehicleResearch.nameTokens(VehicleResearch.cleanModelName(model));
    // Transport Canada files performance and luxury versions as "AMG C CLASS …", "MAYBACH GLS CLASS …".
    // Classes are filed as "C CLASS C 300 …" or just "GLE 350 4MATIC …": match on the class letters.
    const letters = VehicleResearch.classLetters(model);
    if (letters) {
      if (["amg", "maybach"].includes(row[0])) row = row.slice(1);
      return row[0] === letters.toLowerCase();
    }
    return target.length > 0 && target.every((t, i) => row[i] === t);
  }

  /** "C-Class" → "C", "GLE-Class" → "GLE"; null for any other model name. */
  static classLetters(model) {
    const m = /^([a-z]{1,3})[\s-]?class$/i.exec(VehicleResearch.cleanModelName(model));
    return m ? m[1].toUpperCase() : null;
  }

  /**
   * EPA lists a Mercedes-Benz class by version ("C300", "C300 4matic", "AMG C43 4matic"),
   * never as "C-Class": pick the versions of that class.
   */
  static classEpaNames(epaNames, model) {
    const letters = VehicleResearch.classLetters(model);
    if (!letters) return [];
    const pattern = new RegExp(`^${letters}\\s?\\d`, "i");
    return epaNames.filter((n) => pattern.test(String(n).replace(/^(amg|maybach)\s+/i, "")));
  }

  // ---------------------------------------------------------------------------
  // EPA Test Car List (rated horsepower), bundled per model year by tools/build_tcl.mjs
  // ---------------------------------------------------------------------------

  static testCarLoader = null;

  /**
   * Give the library a way to load data/tcl/<year>.js: (year) => Promise<{ year, source, makes }>.
   * Without a loader (partner sites, agent-only use) specifications simply have no horsepower.
   */
  static setTestCarLoader(loader) {
    VehicleResearch.testCarLoader = typeof loader === "function" ? loader : null;
  }

  /**
   * Tested configurations of one model in one model year:
   * [{ model, hp, displacementL, cylinders, transmission, gears, drive }].
   * Files before 2010 list manufacturer groups (Lexus under TOYOTA), so when the make has
   * no match the whole year is searched by model name.
   */
  static async testCarRows(make, model, year, siblings = []) {
    if (!VehicleResearch.testCarLoader) return { rows: [], source: null };
    let data = null;
    try {
      data = await VehicleResearch.testCarLoader(year);
    } catch {
      return { rows: [], source: null };
    }
    if (!data?.makes) return { rows: [], source: null };
    const toRow = (r) => ({ model: r[0], hp: r[1], displacementL: r[2], cylinders: r[3], transmission: r[4], gears: r[5], drive: r[6] });
    const pick = (list) => {
      const names = [...new Set(list.map((r) => r[0]))];
      let matched = VehicleResearch.assignNames(names, model, siblings, make);
      if (!matched.length) matched = VehicleResearch.classEpaNames(names, model);
      const set = new Set(matched);
      return list.filter((r) => set.has(r[0])).map(toRow);
    };
    const own = Object.entries(data.makes)
      .filter(([k]) => VehicleResearch.normalizeMake(k) === make)
      .flatMap(([, list]) => list);
    let rows = own.length ? pick(own) : [];
    if (!rows.length) rows = pick(Object.values(data.makes).flat());
    return { rows, source: data.source || null };
  }

  /** "203" or "176–203" for the tested configurations that fit one EPA powertrain. */
  static horsepowerFor(variant, testRows) {
    const hybrid = /hybrid/i.test(variant.powertrain || "") || /hybrid/i.test(variant.epaModel || "");
    const fits = testRows.filter(
      (r) =>
        (!variant.engineDisplacementL || Math.abs(r.displacementL - variant.engineDisplacementL) <= 0.1) &&
        (!variant.cylinders || !r.cylinders || r.cylinders === variant.cylinders) &&
        /hybrid/i.test(r.model) === hybrid
    );
    const sameName = fits.filter((r) => r.model.toLowerCase() === String(variant.epaModel || "").toLowerCase());
    // A tested "CIVIC TYPE R" or "F150 RAPTOR" belongs only to the EPA entry that names that version too.
    const GENERIC = new Set(["2wd", "4wd", "awd", "fwd", "rwd", "4x4", "4x2", "ffv", "2dr", "4dr", "5dr", "hatchback", "sedan", "coupe", "wagon", "convertible", "pickup", "van", "cab", "hybrid", "phev", "plug", "in"]);
    const own = new Set(VehicleResearch.nameTokens(variant.epaModel));
    const base = VehicleResearch.nameTokens(variant.epaModel)[0];
    const plain = fits.filter((r) =>
      VehicleResearch.nameTokens(r.model.replace(/\b\d+(\.\d+)?\s*l\b/gi, " ")) // "CIVIC 2.0L": the displacement is not a version
        .every((t) => t === base || GENERIC.has(t) || own.has(t) || /^\d+$/.test(t))
    );
    const chosen = sameName.length ? sameName : plain.length ? plain : fits;
    const values = [...new Set(chosen.map((r) => r.hp))].sort((a, b) => a - b);
    if (!values.length) return null;
    return values.length === 1 ? String(values[0]) : `${values[0]}–${values[values.length - 1]}`;
  }

  /** Powertrain rows straight from the Test Car List, for a year EPA's fuel-economy data does not cover yet. */
  static powertrainsFromTestCars(testRows) {
    const DRIVE = { F: "Front-Wheel Drive", R: "Rear-Wheel Drive", 4: "4-Wheel or All-Wheel Drive" };
    const groups = new Map();
    for (const r of testRows) {
      const hybrid = /hybrid/i.test(r.model);
      const electric = !r.displacementL;
      const awd = /\b(awd|4wd|4x4|4matic|xdrive|quattro|all4)\b/i.test(r.model);
      const engine = electric
        ? "electric"
        : [`${r.displacementL.toFixed(1)} L`, r.cylinders ? `${r.cylinders}-cylinder` : "", hybrid ? "hybrid" : ""].filter(Boolean).join(" ");
      const transmission = r.gears > 1 ? `${r.transmission} (${r.gears}-speed)` : r.transmission;
      const drive = awd ? DRIVE[4] : DRIVE[r.drive] || "";
      const key = JSON.stringify([engine, transmission, drive]);
      const g = groups.get(key) || { epaModel: r.model, engine, transmission, drive, hp: new Set() };
      g.hp.add(r.hp);
      groups.set(key, g);
    }
    return [...groups.values()].map((g) => {
      const hp = [...g.hp].sort((a, b) => a - b);
      return {
        epaModel: g.epaModel,
        vehicleClass: "",
        powertrain: /hybrid/i.test(g.engine) ? "Hybrid" : g.engine === "electric" ? "EV" : "Gasoline",
        engine: g.engine,
        horsepower: hp.length === 1 ? String(hp[0]) : `${hp[0]}–${hp[hp.length - 1]}`,
        transmission: g.transmission,
        drive: g.drive,
        fuelType: "",
        startStop: null,
        electricRangeMiles: null,
        chargeHours240V: null,
        co2GramsPerMile: null,
        fuelEconomyScore: null,
        greenhouseGasScore: null,
      };
    });
  }

  /**
   * Exterior dimensions and curb weight from the NHTSA Canadian Vehicle Specifications
   * (Transport Canada data, metric). U.S. and Canadian versions are usually the same car.
   */
  static async fetchDimensions(make, model, year, fetcher, onTrace = null, maxVariants = 8) {
    const url =
      `${VPIC}/GetCanadianVehicleSpecifications/?Year=${year}&Make=${encodeURIComponent(make)}` +
      `&Model=${encodeURIComponent(VehicleResearch.classLetters(model) || VehicleResearch.cleanModelName(model))}&units=Metric&format=json`;
    onTrace?.("NHTSA Canadian Specifications", url, `Querying dimensions and weight for ${year} ${make} ${model}`);
    const res = await VehicleResearch.getJson(url, fetcher);
    const num = (v) => (v !== undefined && v !== null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
    const rows = asArray(res.data?.Results)
      .map((r) => Object.fromEntries(asArray(r.Specs).map((x) => [x.Name, x.Value])))
      .filter((spec) => VehicleResearch.startsWithModel(spec.Model, model))
      // Mainstream versions before AMG / Maybach / performance ones.
      .sort((a, b) => /\b(amg|maybach)\b/i.test(a.Model) - /\b(amg|maybach)\b/i.test(b.Model))
      .slice(0, maxVariants)
      .map((spec) => ({
        description: String(spec.Model || "").trim(),
        lengthCm: num(spec.OL),
        widthCm: num(spec.OW),
        heightCm: num(spec.OH),
        wheelbaseCm: num(spec.WB),
        curbWeightKg: num(spec.CW),
        trackFrontCm: num(spec.TWF),
        trackRearCm: num(spec.TWR),
        weightDistribution: spec.WD ? String(spec.WD) : null,
      }));
    return { ok: res.ok, url, variants: rows };
  }

  /** One "Vehicle specifications" block built from the EPA, Canadian and NCAP data of a report. */
  static buildSpecs(fuelEconomy, dimensions, safetyRatings, borrowed = {}, testCars = null) {
    const seen = new Set();
    const powertrains = [];
    const testRows = testCars?.rows || [];
    for (const v of fuelEconomy?.variants || []) {
      const engine = [
        v.engineDisplacementL ? `${v.engineDisplacementL.toFixed(1)} L` : "",
        v.cylinders ? `${v.cylinders}-cylinder` : "",
        v.turbocharged ? "turbo" : "",
        v.supercharged ? "supercharged" : "",
        // EPA's evMotor is the battery for hybrids and the motor(s) for EVs.
        /hybrid/i.test(v.powertrain || "")
          ? `${String(v.powertrain).toLowerCase()}${v.electricMotor ? ` (${v.electricMotor} battery)` : ""}`
          : v.electricMotor
            ? `electric, ${v.electricMotor}`
            : "",
      ]
        .filter(Boolean)
        .join(" ");
      const row = {
        epaModel: v.epaModel,
        vehicleClass: v.vehicleClass || "",
        powertrain: v.powertrain || "",
        engine: engine || (v.powertrain === "EV" ? "Electric" : ""),
        horsepower: VehicleResearch.horsepowerFor(v, testRows),
        displacementL: v.engineDisplacementL || null, // used below, then removed
        transmission: v.transmission || "",
        drive: v.drive || "",
        fuelType: v.fuelType || "",
        startStop: v.startStop,
        electricRangeMiles: v.electricRangeMiles,
        chargeHours240V: v.chargeHours240V,
        co2GramsPerMile: v.co2GramsPerMile || null,
        fuelEconomyScore: v.fuelEconomyScore,
        greenhouseGasScore: v.greenhouseGasScore,
      };
      const key = JSON.stringify([row.engine, row.transmission, row.drive, row.fuelType, row.powertrain]);
      if (seen.has(key)) continue;
      seen.add(key);
      powertrains.push(row);
    }
    // The Test Car List does not say "turbo": when one displacement comes both with and without
    // a turbo (2.5 L CX-5), the lowest rating goes to the plain engine and the highest to the turbo.
    for (const p of powertrains) {
      if (!p.horsepower || !p.horsepower.includes("–")) continue;
      const twins = powertrains.filter((q) => q !== p && q.horsepower === p.horsepower && q.displacementL === p.displacementL);
      const turbo = (x) => /turbo|supercharged/.test(x.engine);
      if (twins.some((q) => turbo(q) !== turbo(p))) {
        const [low, high] = p.horsepower.split("–");
        p.horsepowerSplit = turbo(p) ? high : low;
      }
    }
    for (const p of powertrains) {
      if (p.horsepowerSplit) p.horsepower = p.horsepowerSplit;
      delete p.horsepowerSplit;
      delete p.displacementL;
    }
    // No EPA fuel-economy entries yet (a new model year): use the tested configurations instead.
    const fromTestCars = !powertrains.length && testRows.length > 0;
    if (fromTestCars) powertrains.push(...VehicleResearch.powertrainsFromTestCars(testRows));
    const withHp = powertrains.some((p) => p.horsepower);
    const ratings = safetyRatings?.variants || [];
    const pick = (field) => {
      const values = [...new Set(ratings.map((r) => r[field]).filter(Boolean))];
      return values.length ? values.join(" / ") : null;
    };
    const risks = ratings.map((r) => r.rolloverRisk).filter((n) => Number.isFinite(n));
    const safetyEquipment = ratings.length
      ? {
          electronicStabilityControl: pick("electronicStabilityControl"),
          forwardCollisionWarning: pick("forwardCollisionWarning"),
          laneDepartureWarning: pick("laneDepartureWarning"),
          rolloverRiskPercent: risks.length ? Math.round(Math.min(...risks) * 1000) / 10 : null,
        }
      : null;
    const dims = dimensions?.variants || [];
    if (!powertrains.length && !dims.length && !safetyEquipment) return null;
    return {
      powertrains,
      dimensions: dims,
      safetyEquipment,
      sources: [
        ...(fuelEconomy?.variants || []).map((v) => v.sourceUrl),
        ...((withHp || fromTestCars) && testCars?.source ? [testCars.source] : []),
        ...(dimensions?.variants?.length ? [dimensions.url] : []),
      ],
      powertrainYear: borrowed.powertrainYear || null,
      dimensionsYear: borrowed.dimensionsYear || null,
      notes: [
        ...(borrowed.powertrainYear
          ? [`Powertrains are from the ${borrowed.powertrainYear} model year: EPA has not published ${borrowed.year} figures yet.`]
          : []),
        ...(borrowed.dimensionsYear
          ? [`Dimensions and weight are from the ${borrowed.dimensionsYear} model year: Transport Canada has not published ${borrowed.year} figures yet.`]
          : []),
        fromTestCars
          ? "Powertrains and horsepower: EPA Test Car List (the configurations tested for this model year; EPA fuel-economy figures are not out yet). Dimensions and weight: NHTSA Canadian Vehicle Specifications (metric). Safety equipment: NHTSA NCAP."
          : `Powertrains: EPA FuelEconomy.gov${withHp ? "; horsepower: EPA Test Car List" : ""}. Dimensions and weight: NHTSA Canadian Vehicle Specifications (metric). Safety equipment: NHTSA NCAP.`,
        ...(withHp || fromTestCars
          ? ["Horsepower is the rated engine power of the vehicles EPA tested. For hybrids it is the gasoline engine alone, not the combined system output."]
          : []),
        "Torque, seating and cargo volume are not published in these public datasets.",
      ],
    };
  }

  // ---------------------------------------------------------------------------
  // Scoring
  // ---------------------------------------------------------------------------

  /**
   * Deterministic concern level from model-year telemetry.
   * Counts cover every vehicle of this model year, not one car; complaint volume grows with sales.
   */
  static assessConcern(recallSummary, complaintSummary) {
    const high = [];
    const moderate = [];
    if (recallSummary) {
      if (recallSummary.parkItCount > 0) high.push(`${recallSummary.parkItCount} "Do Not Drive / Park It" recall(s).`);
      if (recallSummary.parkOutsideCount > 0) high.push(`${recallSummary.parkOutsideCount} "Park Outside" (fire risk) recall(s).`);
      if (recallSummary.hardwareRecallCount >= 5) moderate.push(`${recallSummary.hardwareRecallCount} hardware (non-OTA) recall campaigns.`);
    }
    if (complaintSummary) {
      if (complaintSummary.deaths > 0) high.push(`${complaintSummary.deaths} fatality report(s) in owner complaints.`);
      if (complaintSummary.fires > 0) moderate.push(`${complaintSummary.fires} fire report(s) in owner complaints.`);
      if (complaintSummary.totalComplaints >= 1000) {
        moderate.push(`High complaint volume (${complaintSummary.totalComplaints}); top area: ${complaintSummary.topComponents[0]?.component || "N/A"}.`);
      }
    }
    const level = high.length ? "HIGH_CONCERN" : moderate.length ? "MODERATE_CONCERN" : "LOW_CONCERN";
    return {
      level,
      flags: [...high, ...moderate],
      note: "Recall and complaint counts cover every vehicle of this model year, not one specific car. Popular models collect more complaints simply because more were sold.",
    };
  }

  // ---------------------------------------------------------------------------
  // Research
  // ---------------------------------------------------------------------------

  /**
   * Full model-year report: recalls, complaints, safety ratings, EPA fuel economy, concern level.
   * opts: { fetchImpl, onTrace }
   */
  static async researchModel(params = {}, opts = {}) {
    const make = VehicleResearch.normalizeMake(params.make);
    const requested = VehicleResearch.cleanModelName(params.model);
    if (!make) return { ok: false, reason: "Provide a make.", field: "make" };
    if (!requested) return { ok: false, reason: "Provide a model.", field: "model" };
    const yearCheck = VehicleResearch.validateYear(params.year);
    if (!yearCheck.ok) return yearCheck;
    const year = yearCheck.year;

    const onTrace = opts.onTrace || null;
    const fetcher = VehicleResearch.timedFetch(opts.fetchImpl);
    const slowFetcher = VehicleResearch.timedFetch(opts.fetchImpl, VehicleResearch.COMPLAINTS_TIMEOUT_MS);

    // 1. Resolve the model against vPIC's names for that year ("cx5" → "CX-5").
    const [vpic, nhtsaNames] = await Promise.all([
      VehicleResearch.vpicModelsForYear(make, year, fetcher),
      VehicleResearch.nhtsaNamesForYear(make, year, fetcher),
    ]);
    onTrace?.("NHTSA vPIC", vpic.url, `Resolving ${year} ${make} ${requested}`);
    const key = VehicleResearch.modelKey(requested);
    const resolved = vpic.names.find((n) => VehicleResearch.modelKey(n) === key);
    if (vpic.ok && vpic.names.length && !resolved) {
      const suggestions = vpic.names.filter((n) => {
        const k = VehicleResearch.modelKey(n);
        return key && (k.includes(key) || key.includes(k));
      });
      if (suggestions.length) {
        return {
          ok: false,
          reason: `NHTSA lists no "${requested}" for ${year} ${make}. Closest: ${suggestions.slice(0, 8).join(", ")}.`,
          field: "model",
          suggestions: suggestions.slice(0, 8),
        };
      }
    }
    const model = resolved || requested;
    const siblings = vpic.names;

    // 2. Family names in the recall/complaint and safety databases.
    const { queryNames, safetyNames } = VehicleResearch.familyQueryNames(make, model, siblings, nhtsaNames);

    const urlFor = (kind, name) =>
      `${NHTSA}/${kind}?make=${encodeURIComponent(make)}&model=${encodeURIComponent(name)}&modelYear=${year}`;
    onTrace?.("NHTSA Recalls", urlFor("recalls/recallsByVehicle", model), `Querying recalls for ${year} ${make} ${queryNames.join(" + ")}`);
    onTrace?.("NHTSA Complaints", urlFor("complaints/complaintsByVehicle", model), `Querying owner complaints for ${year} ${make} ${queryNames.join(" + ")}`);

    const [recallRes, complaintRes, safetyRatings, fuelEconomy, dimensions] = await Promise.all([
      Promise.all(queryNames.map((n) => VehicleResearch.recordJson(urlFor("recalls/recallsByVehicle", n), fetcher))),
      Promise.all(queryNames.map((n) => VehicleResearch.recordJson(urlFor("complaints/complaintsByVehicle", n), slowFetcher))),
      VehicleResearch.fetchSafetyVariants(
        make,
        [model.toUpperCase(), ...safetyNames].filter((n, i, arr) => arr.indexOf(n) === i).slice(0, VehicleResearch.MAX_FAMILY_NAMES),
        year,
        fetcher,
        onTrace
      ).catch(() => null),
      VehicleResearch.fetchFuelVariants(make, model, year, siblings, fetcher, onTrace).catch(() => null),
      VehicleResearch.fetchDimensions(make, model, year, fetcher, onTrace).catch(() => null),
    ]);

    // A new model year (this year or next) often has no EPA or Transport Canada figures yet.
    // Borrow the previous model year's for the specifications block only, and say so.
    // The bundled EPA Test Car List gives horsepower, and covers a new model year
    // before EPA's fuel-economy site does, so it is tried before borrowing.
    const borrowed = { year };
    let specFuel = fuelEconomy;
    let specDims = dimensions;
    let testCars = await VehicleResearch.testCarRows(make, model, year, siblings);
    const notPublishedYet = year >= new Date().getFullYear();
    const needPowertrain = !fuelEconomy && !testCars.rows.length;
    if (notPublishedYet && (needPowertrain || !dimensions?.variants?.length)) {
      const [prevFuel, prevDims] = await Promise.all([
        needPowertrain ? VehicleResearch.fetchFuelVariants(make, model, year - 1, siblings, fetcher, onTrace).catch(() => null) : null,
        dimensions?.variants?.length ? null : VehicleResearch.fetchDimensions(make, model, year - 1, fetcher, onTrace).catch(() => null),
      ]);
      if (prevFuel) {
        specFuel = prevFuel;
        borrowed.powertrainYear = year - 1;
        testCars = await VehicleResearch.testCarRows(make, model, year - 1, siblings);
      }
      if (prevDims?.variants?.length) {
        specDims = prevDims;
        borrowed.dimensionsYear = year - 1;
      }
    }

    const recallsOk = recallRes.some((r) => r.ok);
    const complaintsOk = complaintRes.some((r) => r.ok);
    if (!recallsOk && !complaintsOk && !safetyRatings && !fuelEconomy) {
      const err = recallRes.find((r) => r.error)?.error || complaintRes.find((r) => r.error)?.error || "no answer";
      return { ok: false, reason: `Could not reach NHTSA or EPA for ${year} ${make} ${model} (${err}).`, field: "model" };
    }

    const warnings = [];
    if (!recallsOk) warnings.push(`Recalls unavailable: ${recallRes[0]?.error}.`);
    if (!complaintsOk) warnings.push(`Complaints unavailable: ${complaintRes[0]?.error}.`);
    if (!resolved && vpic.ok) warnings.push(`NHTSA vPIC does not list "${requested}" for ${year} ${make}; results may be incomplete.`);

    const recallRows = VehicleResearch.mergeRows(recallRes.map((r) => asArray(r.data?.results)), "NHTSACampaignNumber");
    const complaintRows = VehicleResearch.mergeRows(complaintRes.map((r) => asArray(r.data?.results)), "odiNumber");
    const recallSummary = ClaimDiffEngine.summarizeRecalls(recallRows);
    const complaintSummary = ClaimDiffEngine.aggregateComplaints(complaintRows);
    const concern = VehicleResearch.assessConcern(recallsOk ? recallSummary : null, complaintsOk ? complaintSummary : null);

    return {
      ok: true,
      vehicle: { make, model, year },
      concern,
      recallSummary,
      complaintSummary,
      safetyRatings,
      fuelEconomy,
      specs: VehicleResearch.buildSpecs(specFuel, specDims, safetyRatings, borrowed, testCars),
      warnings,
      provenance: {
        researchedAt: new Date().toISOString(),
        nhtsaNamesQueried: queryNames,
        sources: [
          ...queryNames.map((n) => urlFor("recalls/recallsByVehicle", n)),
          ...queryNames.map((n) => urlFor("complaints/complaintsByVehicle", n)),
          ...(safetyRatings?.variants || []).map((v) => v.sourceUrl),
          ...(fuelEconomy?.variants || []).map((v) => v.sourceUrl),
          ...(dimensions?.variants?.length ? [dimensions.url] : []),
        ],
        recallsDegraded: !recallsOk,
        complaintsDegraded: !complaintsOk,
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Records (model page evidence) and per-year complaint counts
  // ---------------------------------------------------------------------------

  /** Raw NHTSA recall / complaint answers by URL, kept in memory for 15 minutes. */
  static recordCache = new Map();
  static RECORD_TTL_MS = 15 * 60 * 1000;

  static async recordJson(url, fetcher) {
    const hit = VehicleResearch.recordCache.get(url);
    if (hit && Date.now() - hit.at < VehicleResearch.RECORD_TTL_MS) return hit.res;
    const res = await VehicleResearch.getJson(url, fetcher);
    if (res.ok) {
      VehicleResearch.recordCache.set(url, { at: Date.now(), res });
      while (VehicleResearch.recordCache.size > 40) VehicleResearch.recordCache.delete(VehicleResearch.recordCache.keys().next().value);
    }
    return res;
  }

  /**
   * Full recall and complaint records behind a report (never truncated), from the
   * same NHTSA URLs the report used. Served from memory right after researchModel.
   */
  static async fetchRecords(report, opts = {}) {
    const sources = report?.provenance?.sources || [];
    const fetcher = VehicleResearch.timedFetch(opts.fetchImpl, VehicleResearch.COMPLAINTS_TIMEOUT_MS);
    const pick = (kind) => sources.filter((u) => u.includes("/" + kind + "?"));
    const load = async (urls, key) => {
      const res = await Promise.all(urls.map((u) => VehicleResearch.recordJson(u, fetcher)));
      return {
        ok: res.some((r) => r.ok),
        rows: VehicleResearch.mergeRows(res.map((r) => asArray(r.data?.results)), key),
      };
    };
    const [recalls, complaints] = await Promise.all([
      load(pick("recalls/recallsByVehicle"), "NHTSACampaignNumber"),
      load(pick("complaints/complaintsByVehicle"), "odiNumber"),
    ]);
    return { ok: recalls.ok || complaints.ok, recalls: recalls.rows, complaints: complaints.rows, recallsOk: recalls.ok, complaintsOk: complaints.ok };
  }

  /** NHTSA component names that contain a comma themselves. */
  static COMMA_SYSTEMS = ["SERVICE BRAKES, HYDRAULIC", "SERVICE BRAKES, AIR", "SERVICE BRAKES, ELECTRIC", "FUEL SYSTEM, GASOLINE", "FUEL SYSTEM, DIESEL", "FUEL SYSTEM, OTHER"];

  /** One system name for a component path ("AIR BAGS:FRONTAL:…" → "AIR BAGS", "SERVICE BRAKES, HYDRAULIC" → "SERVICE BRAKES"). */
  static systemName(component) {
    let s = String(component || "").split(":")[0].trim().toUpperCase();
    if (!s) return "UNKNOWN OR OTHER";
    s = s.replace(/^SERVICE BRAKES.*$/, "SERVICE BRAKES")
      .replace(/^FUEL SYSTEM.*$/, "FUEL SYSTEM")
      .replace(/^ENGINE AND ENGINE COOLING$/, "ENGINE")
      .replace(/^VISIBILITY\/WIPER$/, "VISIBILITY")
      .replace(/^ELECTRONIC STABILITY CONTROL.*$/, "ELECTRONIC STABILITY CONTROL")
      .replace(/^OTHER\/I AM NOT SURE$/, "UNKNOWN OR OTHER");
    return s;
  }

  /** Systems named in one complaint row, without the comma split mistake. Child-seat parts become CHILD SEAT. */
  static complaintSystems(row) {
    let raw = String(row?.components || "");
    const found = [];
    for (const name of VehicleResearch.COMMA_SYSTEMS) {
      let at = raw.toUpperCase().indexOf(name);
      if (at >= 0) found.push(name);
      while (at >= 0) {
        raw = raw.slice(0, at) + raw.slice(at + name.length);
        at = raw.toUpperCase().indexOf(name);
      }
    }
    for (const part of raw.split(/[,;]/).map((x) => x.trim()).filter(Boolean)) {
      found.push(part === part.toUpperCase() ? part : "CHILD SEAT");
    }
    const systems = [...new Set((found.length ? found : ["UNKNOWN OR OTHER"]).map((x) => VehicleResearch.systemName(x)))];
    return systems;
  }

  /** Recall/complaint query names for one model year (same rule as researchModel). */
  static familyQueryNames(make, model, siblings, nhtsaNames) {
    // Complaints are often filed under the safety list's body-style names
    // (2020 "F-150 SUPER CREW"), so both lists feed the recall/complaint queries.
    const familyComplaintNames = VehicleResearch.assignNames(nhtsaNames.complaintNames, model, siblings, make);
    const safetyNames = VehicleResearch.assignNames(nhtsaNames.safetyNames, model, siblings, make).slice(0, VehicleResearch.MAX_FAMILY_NAMES);
    const queryNames = [model.toUpperCase(), ...familyComplaintNames, ...safetyNames]
      .filter((n, i, arr) => arr.indexOf(n) === i)
      .slice(0, VehicleResearch.MAX_FAMILY_NAMES + 2);
    return { queryNames, safetyNames };
  }

  /**
   * Complaint counts for one model year, by system, with the same names the full report queries.
   * Returns { ok, year, total, systems: {SYSTEM: n}, crashes, fires, injuries, deaths }.
   */
  static async complaintCounts(make, model, year, opts = {}) {
    make = VehicleResearch.normalizeMake(make);
    const fetcher = VehicleResearch.timedFetch(opts.fetchImpl);
    const slowFetcher = VehicleResearch.timedFetch(opts.fetchImpl, VehicleResearch.COMPLAINTS_TIMEOUT_MS);
    const [vpic, nhtsaNames] = await Promise.all([
      VehicleResearch.vpicModelsForYear(make, year, fetcher),
      VehicleResearch.nhtsaNamesForYear(make, year, fetcher),
    ]);
    const key = VehicleResearch.modelKey(model);
    const resolved = vpic.names.find((n) => VehicleResearch.modelKey(n) === key) || VehicleResearch.cleanModelName(model);
    const { queryNames } = VehicleResearch.familyQueryNames(make, resolved, vpic.names, nhtsaNames);
    const res = await Promise.all(
      queryNames.map((n) =>
        VehicleResearch.getJson(`${NHTSA}/complaints/complaintsByVehicle?make=${encodeURIComponent(make)}&model=${encodeURIComponent(n)}&modelYear=${year}`, slowFetcher)
      )
    );
    if (!res.some((r) => r.ok)) return { ok: false, year, reason: res[0]?.error || "NHTSA unreachable" };
    const rows = VehicleResearch.mergeRows(res.map((r) => asArray(r.data?.results)), "odiNumber");
    const out = { ok: true, year, total: rows.length, systems: {}, crashes: 0, fires: 0, injuries: 0, deaths: 0 };
    for (const row of rows) {
      for (const s of VehicleResearch.complaintSystems(row)) out.systems[s] = (out.systems[s] || 0) + 1;
      if (row.crash === true || row.crash === "Y") out.crashes += 1;
      if (row.fire === true || row.fire === "Y") out.fires += 1;
      out.injuries += Number(row.numberOfInjuries || 0);
      out.deaths += Number(row.numberOfDeaths || 0);
    }
    return out;
  }

  /** Other vehicles named in a recall campaign: [{ make, model, years: [..] }]. */
  static async recallCampaignVehicles(campaignNumber, opts = {}) {
    const fetcher = VehicleResearch.timedFetch(opts.fetchImpl);
    const url = `${NHTSA}/recalls/campaignNumber?campaignNumber=${encodeURIComponent(campaignNumber)}`;
    const res = await VehicleResearch.recordJson(url, fetcher);
    if (!res.ok) return { ok: false, url, vehicles: [] };
    const byModel = new Map();
    for (const r of asArray(res.data?.results)) {
      const make = String(r.Make || "").toUpperCase();
      const model = String(r.Model || "").trim();
      const year = Number(r.ModelYear);
      if (!make || !model) continue;
      const k = make + "|" + model.toUpperCase();
      if (!byModel.has(k)) byModel.set(k, { make, model, years: [] });
      if (year && !byModel.get(k).years.includes(year)) byModel.get(k).years.push(year);
    }
    for (const v of byModel.values()) v.years.sort((a, b) => a - b);
    return { ok: true, url, vehicles: [...byModel.values()] };
  }

  /** Compact report for agent tools and partner sites (well under the 64 KB action cap). */
  static compactReport(report) {
    if (!report?.ok) return report;
    return {
      ok: true,
      vehicle: report.vehicle,
      concern: report.concern,
      recalls: {
        total: report.recallSummary.totalRecalls,
        overTheAir: report.recallSummary.otaCount,
        hardware: report.recallSummary.hardwareRecallCount,
        parkIt: report.recallSummary.parkItCount,
        parkOutside: report.recallSummary.parkOutsideCount,
        campaigns: report.recallSummary.campaigns.slice(0, 5).map((c) => ({
          campaignNumber: c.campaignNumber,
          component: c.component,
          summary: c.summary.slice(0, 160),
          overTheAirUpdate: c.overTheAirUpdate,
        })),
      },
      complaints: {
        total: report.complaintSummary.totalComplaints,
        crashes: report.complaintSummary.crashes,
        fires: report.complaintSummary.fires,
        injuries: report.complaintSummary.injuries,
        deaths: report.complaintSummary.deaths,
        topComponents: report.complaintSummary.topComponents.slice(0, 5),
      },
      safetyRatings: report.safetyRatings
        ? report.safetyRatings.variants.map((v) => ({
            description: v.description,
            overall: v.overallRating,
            front: v.frontCrashRating,
            side: v.sideCrashRating,
            rollover: v.rolloverRating,
          }))
        : null,
      fuelEconomy: report.fuelEconomy
        ? report.fuelEconomy.variants.slice(0, 6).map((v) => ({
            epaModel: v.epaModel,
            option: v.option,
            drive: v.drive,
            powertrain: v.powertrain,
            combinedMpg: v.combinedMpg,
            cityMpg: v.cityMpg,
            highwayMpg: v.highwayMpg,
            annualFuelCostUsd: v.annualFuelCostUsd,
          }))
        : null,
      specs: report.specs
        ? {
            powertrains: report.specs.powertrains.slice(0, 6).map((p) => ({
              engine: p.engine,
              ...(p.horsepower ? { horsepower: p.horsepower } : {}),
              transmission: p.transmission,
              drive: p.drive,
              fuelType: p.fuelType,
              vehicleClass: p.vehicleClass,
              ...(p.electricRangeMiles ? { electricRangeMiles: p.electricRangeMiles } : {}),
            })),
            dimensions: report.specs.dimensions.slice(0, 4).map((d) => ({
              version: d.description,
              lengthCm: d.lengthCm,
              widthCm: d.widthCm,
              heightCm: d.heightCm,
              wheelbaseCm: d.wheelbaseCm,
              curbWeightKg: d.curbWeightKg,
            })),
            safetyEquipment: report.specs.safetyEquipment,
          }
        : null,
      warnings: report.warnings,
    };
  }

  /** One comparison row per model year. */
  static comparisonRow(report) {
    if (!report?.ok) return { ok: false, reason: report?.reason || "Research failed." };
    const overall = (report.safetyRatings?.variants || [])
      .map((v) => Number(v.overallRating))
      .filter((n) => Number.isFinite(n));
    const mpg = (report.fuelEconomy?.variants || []).map((v) => v.combinedMpg).filter((n) => n > 0);
    const cost = (report.fuelEconomy?.variants || []).map((v) => v.annualFuelCostUsd).filter((n) => n > 0);
    const range = (arr) => (arr.length ? { min: Math.min(...arr), max: Math.max(...arr) } : null);
    return {
      ok: true,
      vehicle: report.vehicle,
      concernLevel: report.concern.level,
      totalRecalls: report.recallSummary.totalRecalls,
      hardwareRecalls: report.recallSummary.hardwareRecallCount,
      parkItRecalls: report.recallSummary.parkItCount,
      totalComplaints: report.complaintSummary.totalComplaints,
      crashes: report.complaintSummary.crashes,
      fires: report.complaintSummary.fires,
      topComplaintArea: report.complaintSummary.topComponents[0]?.component || null,
      bestOverallSafety: overall.length ? Math.max(...overall) : null,
      combinedMpg: range(mpg),
      annualFuelCostUsd: range(cost),
    };
  }

  /**
   * Compare 2–4 model years. opts.research lets a caller reuse its own cached researchModel.
   */
  static async compareModels(items, opts = {}) {
    if (!Array.isArray(items) || items.length < 2) {
      return { ok: false, reason: "Compare needs at least 2 model years.", field: "items" };
    }
    if (items.length > VehicleResearch.MAX_COMPARE) {
      return { ok: false, reason: `Compare supports at most ${VehicleResearch.MAX_COMPARE} model years.`, field: "items" };
    }
    const research = opts.research || ((item) => VehicleResearch.researchModel(item, opts));
    const reports = await Promise.all(items.map((item) => research(item)));
    return {
      ok: true,
      count: reports.length,
      rows: reports.map((r, i) => (r?.ok ? VehicleResearch.comparisonRow(r) : { ok: false, vehicle: items[i], reason: r?.reason })),
      note: "Counts cover each whole model year, not one specific car.",
    };
  }
}
