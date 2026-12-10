# Frontend Handoff Contract (`site-concierge/`)

CarProof Research is a model-year research site: Brand → Model → Year → report
(NHTSA recalls, owner complaints, 5-star crash ratings, EPA MPG and fuel cost).
There are no listings and no prices. A VIN box is optional.

- `site-concierge/`: the site you design. Redesign `index.html` and `styles.css` freely within the contract below.
- `site-audit-node/`: the partner site that decodes VINs and checks seller claims. Do not change it for UI work.
- `packages/agentic-claim-audit/src/`: the shared data library. Edit it there, then run `npm run sync`.

## Run

```sh
npm test                  # 23 offline tests (NHTSA/EPA are mocked)
npm run start:concierge   # http://127.0.0.1:8080/
npm run start:audit       # http://localhost:8081/
```

## 1. Required script tags
```html
<script type="module" src="./script.js"></script>
<script type="module" src="./site.js"></script>
```

## 2. Required assistant mounts
- `#assistant-status` and `#provenance-status` (both `role="status"`)
- `#agent-app` with four slots: `[data-ns-slot="header"]`, `[data-ns-slot="chat"]`, `[data-ns-slot="agents"]`, `[data-ns-slot="settings"]`

## 3. Required UI IDs (or change `script.js` with your layout)
| Area | IDs |
|---|---|
| Brand picker | `#brand-search`, `#brand-grid` |
| Model / year picker | `#selected-brand`, `#model-select`, `#year-select`, `#research-btn`, `#picker-feedback` |
| Examples | `#demo-chip-1`, `#demo-chip-2`, `#demo-chip-3` |
| Report | `#report-section`, `#report-heading`, `#report-body` |
| Compare | `#compare-panel`, `#compare-count`, `#compare-list`, `#compare-run`, `#compare-clear`, `#compare-feedback`, `#compare-results`, `#compare-table` |
| VIN / listing box | `#open-input-form`, `#open-input`, `#vin-photo-btn`, `#vin-photo-input`, `#open-input-feedback` |
| Partner, history, trace | `#peer-panel`, `#audit-node-link`, `#peer-panel-body`, `#history-list`, `#history-clear`, `#trace-log` |

`script.js` renders these into the containers, with these classes you can style:
`.brand-tile` (`aria-pressed="true"` when selected), `.brand-logo`, `.brand-initials`, `.brand-name`,
`.concern.concern-low|moderate|high`, `.data-table`, `.recall-item`, `.verdict-badge.verdict-*`,
`.diff-row.diff-verified|mismatch|unverified`, `.warnings`, `.sources`, `.panel-flash`.

## 4. Page API (`App.page`, from `./script.js`)
Never call NHTSA or EPA yourself; call these.

| Call | Returns |
|---|---|
| `listMakes()` | `{ ok, makes: [names] }` (brands with logos are in `data/brands.js` → `BRANDS`) |
| `await listModels({ make }, updateUi)` | `{ ok, make, modelCount, models: [{ model, years: [2027, …], firstYear, lastYear }] }` |
| `listAllModels({ query, make, type, year, current, limit, offset })` | Every brand at once, instant (bundled catalog): `{ ok, totalMatches, count, offset, makes, models: [{ make, model, types: ["car" \| "mpv" \| "truck"], years, firstYear, lastYear, current }] }`. `limit` defaults to 50, max 2000 |
| `catalogInfo()` | `{ generatedAt, yearRange, brandCount, modelCount, bodyTypes: { car: "Car", mpv: "SUV / van", truck: "Truck class (pickups, some SUVs)" } }` |
| `await listYears({ make, model })` | `{ ok, make, model, years }` |
| `await researchModel({ make, model, year }, updateUi)` | Full report: `{ ok, vehicle, concern: { level, flags, note }, recallSummary, complaintSummary, safetyRatings: { variants }, fuelEconomy: { variants }, warnings, provenance }` |
| `await compareModels({ items: [{ make, model, year }, …] }, updateUi)` | `{ ok, rows: [{ vehicle, concernLevel, totalRecalls, totalComplaints, bestOverallSafety, combinedMpg: { min, max }, … }] }` (2–4 items) |
| `manageCompare({ action: "add" \| "remove" \| "clear", make, model, year })` | `{ ok, compareItems, compareVersion }` |
| `await auditVinLive({ vin, claimed } \| { listingId }, updateUi)` | VIN decode + model-year data + `claimDiff`; cached per VIN |
| `await inspectPeerAgent(url, updateUi)` | Peer site manifest summary |
| `getState()` | What the page shows now |

Kept from the listings version, unused by the current page. They read
`data/listings.js`, which is empty, so they return no listings until it is filled:

| Call | Returns |
|---|---|
| `catalogIds()` | `[listingId, …]` |
| `searchListings({ bodyStyle, maxPrice, drivetrain, make, fuelType, minYear, maxMileage, query, limit })` | `{ ok, count, totalMatches, truncated, results: [{ id, vin, bodyStyle, askingPrice, askingPriceFormatted, mileage, mileageKm, city, imageUrl, sellerHeadline, claimed, cachedAuditVerdict }] }` |
| `manageShortlist({ action: "add" \| "remove" \| "clear", listingId })` | `{ ok, shortlistIds, shortlistVersion }` |
| `getCachedAudit(vinOrListingId)` | Saved VIN audit with `fromOfflineCache: true` |

Every failure has the same shape: `{ ok: false, reason, field }`. `concern.level` is
`LOW_CONCERN`, `MODERATE_CONCERN` or `HIGH_CONCERN`.

Data notes for the UI:
- Models come from `data/catalog.js` (built by `npm run build:catalog`), so brand pages and `listAllModels` are instant. A brand missing from that file is looked up live (1–3 s, about 30 NHTSA requests) and cached for 7 days.
- `types` comes from NHTSA and can hold more than one value (Camry: car + mpv; F-150: mpv + truck). `truck` is the U.S. light-truck class, so it also holds some SUVs and vans: do not label it "Pickups".
- `current: true` means the model has one of the two newest model years in the catalog; use it for "still sold" / "discontinued" filters. A report takes 1–8 s and is cached for 24 h.
- Years can have gaps (Honda Prelude: 2000–2001, 2026–2027). Use `years`, not `firstYear`–`lastYear`.
- Recall and complaint counts are for the whole model year, not one car. Keep that note visible.

## 5. Brand logos
Monochrome SVGs from Simple Icons 16.40.0 in `assets/logos/`. Brands without a Simple Icons
logo (Alfa Romeo, Buick, Dodge, Genesis, GMC, Jaguar, Land Rover, Lexus, Lincoln, Lucid, Mercedes-Benz, Rivian) show initials.
Keep the trademark notice in the footer.

## 6. Before merging
Run `npm test` from the repository root.

## 7. Model page (`model.html?make=TOYOTA&model=RAV4[&year=2019]`)
Opened from the All models cards, the hero brand panel and the photo on a report (`modelPageUrl(make, model, year)` from `script.js` builds the link).
`model-page.js` drives it; the report itself is rendered by `App.page` exactly as on the main page.

| Area | IDs |
|---|---|
| Gallery | `#gallery-main-frame`, `#gallery-main-caption`, `#gallery-thumbs`, `#gallery-status` |
| Model info | `#model-hero`, `#model-make`, `#model-title`, `#model-meta`, `#model-year`, `#model-research-btn`, `#model-years`, `#model-feedback` |
| Report | `#report-section`, `#report-heading`, `#report-body` |
| Assistant | same mounts as the main page |

Photos: the cover comes from `data/photos.js` at once; then the page loads more photos live from the model's English Wikipedia article
(REST `page/media-list`, then Commons `imageinfo` for author and license), keeps free licenses only and puts the photos closest to the chosen year first.
Every photo shows its author and license with a link to its Commons page: keep that credit visible.

## 8. Vehicle specifications
Every model report (and the VIN check) has `report.specs`:
`{ powertrains: [{ engine, transmission, drive, fuelType, vehicleClass, startStop, electricRangeMiles, … }], dimensions: [{ description, lengthCm, widthCm, heightCm, wheelbaseCm, curbWeightKg, … }], safetyEquipment: { electronicStabilityControl, forwardCollisionWarning, laneDepartureWarning, rolloverRiskPercent }, notes, sources }`.
Sources: EPA FuelEconomy.gov, NHTSA Canadian Vehicle Specifications (metric), NHTSA NCAP. Horsepower, torque, seating and cargo volume are not in these public datasets.
It is rendered as the "Vehicle specifications" section (`.specs-section`).

## 9. Design system (styles.css `:root`)
Two tones: the light research canvas and an obsidian block (top bar + `#agent-panel`, the sticky "AI Agent Command" column on the right).

| Token | Value | Use |
|---|---|---|
| `--canvas` / `--surface` / `--line` | #F4F3EF / #FFFFFF / #E5E3DC | page, cards, 1px hairlines (no shadows) |
| `--ink` / `--ink-2` | #141619 / #64686E | main text / meta text |
| `--obsidian` / `--slate` / `--slate-line` | #141619 / #1E2126 / #2A2E35 | dark panel, its cards, its borders |
| `--on-dark` / `--on-dark-2` | #F4F3EF / #9CA3AF | text on the dark panel |
| `--accent` / `--accent-hover` | #D95D39 / #BF4D2B | `.btn-primary` (main decision only) and `.agent-dot` |
| `--ok` / `--risk` | #2E7D5B / #B91C1C | icon, text or a thin border only, never a filled badge |

Buttons: `.btn-primary` copper (one per view), `.btn-dark` obsidian (secondary, e.g. "Research 2027" on cards), `.btn-secondary` hairline, `.btn-link`.
Fonts: `--font-display` (serif headings), `--font-sans`, `--font-mono` for numbers (`.num`; table cells that start with a number get it automatically).
The assistant runtime reads `--ns-*` from `#agent-app` and `theme.primary` (#d95d39) from `agent-manifest.json`.
Below 1000px the agent panel moves under the page.

**Update:** the agent panel is off both pages for now. Its markup is kept in `partials/agent-panel.html` with instructions for putting it back; `site.js` skips booting the assistant when `#agent-app` is missing.
The intro (hero + "Brands with …") uses the dark tones: `hero.css` `:root`. Car images: `assets/suv.webp`, `sedan.webp`, `spor.webp`, `kompakt.webp`, built from `CarModels/` by `npm run build:hero-cars` (Python + Pillow): cropped tight to the car, 1400px wide, transparent. The tight crop matters: the bottom edge of each image is its tyre line, and the podium stands every car on it.

Hero podium and intro (`hero.js`, `hero.css`):
- The cars stand on an ellipse. `hero.js` draws each car's place on it every animation frame while turning (`ORBIT` sets the orbit size and how cars look at the front, side and back; `--ground` in `hero.css` is the front car's tyre line and the podium rings follow it).
- Intro, about one second, nothing waits for it: the light, floor and headline come on with the first paint; the cars spin in a little along the orbit and the front car lands on the podium (one ring pulse), then a soft light sweeps over its body on landing and every 7 s (`.car-sheen`, masked by the car photo). The car itself does not float: a slow float of a few pixels made the sharp photo flicker between crisp and soft at every pixel, which looked like dropped frames. Visitors who ask for reduced motion (`prefers-reduced-motion`, e.g. Windows "Animation effects" off) see the final scene at once and turns without animation. To see the motion on such a machine, use Chrome DevTools → Rendering → "Emulate CSS media feature prefers-reduced-motion: no-preference".
- `hero.js` is loaded `async` right after the hero markup and does not import `script.js`, so the cars do not wait for the research app; `index.html` preloads the front car photo. The brand panel imports `script.js` when it opens.

## 10. Horsepower (EPA Test Car List)
`data/tcl/<year>.js` (2000–2027, ~30–60 KB each, only the researched year is loaded) holds every configuration EPA tested:
`[model, ratedHp, displacementL, cylinders, transmission, gears, drive]`, grouped by make.
`script.js` gives the library a loader (`VehicleResearch.setTestCarLoader`); each `specs.powertrains[]` row then has `horsepower` ("203" or "174–180"),
shown as the "Horsepower" column (hp · kW). For a model year EPA's fuel-economy site does not cover yet, powertrain rows are built from the tested cars.
Hybrids: the rating is the gasoline engine alone. Refresh with `npm run build:tcl` (or `npm run build:tcl -- 2027`) when EPA posts a new file.

## 11. Agent tools (9)
`get_site_state`, `list_models`, `search_models`, `research_model` (report + `specs` with horsepower), `get_model_photos`, `open_model_page`, `compare_models`, `manage_compare`, `inspect_peer_agent` (declared in `site-actions.js`, listed in `agent-manifest.json` → `actions.agentTools`, explained to the model in `carproof_concierge.hocon`; run `npm run build:networks` after editing the .hocon).

- `website_get_model_photos {make, model, year?, limit?}` → `App.page.modelPhotosCompact`: up to 12 freely licensed photos (`image`, `largeImage`, `credit`, `commonsPage`, `caption`, `yearInFileName`), the Wikipedia article and the model page URL. Uses `gallery.js`, the same code as the model page gallery.
- `website_open_model_page {make, model, year?}` → `App.page.openModelPage`: on that model's page it switches the year in place; elsewhere it shows `#model-page-cta` ("Open the … model page →") above the report and returns the URL. It never navigates by itself, because a page change would end the chat.
