# CarProof Research (Two-Origin Open Agentic Web Architecture)

A zero-backend, browser-executed Open Agentic Web site for researching vehicle model years, built for Vercel deployment and the **Cognizant Open Agentic Web Challenge**, with reusable MIT-licensed infrastructure (`packages/agentic-claim-audit/`). It has no listings and no prices: pick a brand, model and year and read public NHTSA and EPA data.

## Architecture (1 Repo → 2 Vercel Static Projects)

1. **`site-concierge/` (Main research site — Vercel Project #1)**
   - Brand → Model → Year picker. 39 brands with logos (Simple Icons) or initials. Models and years come from a bundled catalog (`site-concierge/data/catalog.js`, built from NHTSA vPIC: cars, SUVs/vans, pickups; 2000 to next year), with live vPIC lookup as a fallback. Rebuild it about monthly with `npm run build:catalog` (slow on purpose: NHTSA's CDN blocks bursts).
   - Model-year report: NHTSA recalls, owner complaints, 5-star crash ratings, EPA MPG and fuel cost, and a deterministic concern level. Compare 2–4 model years side by side.
   - Optional VIN box: decode a VIN or paste listing text with a VIN to check a seller's claims.
   - Assistant tools: `get_site_state`, `list_models`, `search_models`, `research_model`, `compare_models`, `manage_compare`, `inspect_peer_agent`. VIN checks are delegated to `site-audit-node/` via `links.json` + consent card.
   - Offline `localStorage` cache (catalogs 7 days, reports 24 h, compare list, assistant history) and `ProvenanceGuard`.
   - See `site-concierge/FRONTEND_HANDOFF.md` for the HTML/CSS contract and `App.page` API.
2. **`site-audit-node/` (Public NHTSA VIN Audit Node — Vercel Project #2)**
   - Stateless VIN decoder + model-year data + `ClaimDiffEngine` (`audit_vin_live`, `batch_audit_vins`), shared as read-only bridge actions (`callerOrigins: ["*"]`).
3. **`packages/agentic-claim-audit/` (MIT Reusable Library)**
   - `VehicleResearch` (catalog, model-family name matching across NHTSA/EPA, research, compare), `NhtsaAuditor`, `ClaimDiffEngine`, `DynamicPeerResolver`, `ProvenanceGuard`. Edit here, then `npm run sync`.

Agent prompts live in each site's `.hocon`; run `npm run build:networks` after editing one.

## Run Locally (Two Origins on One Machine)

Run in two terminals using separate hostnames (`127.0.0.1` vs `localhost`) so BYOK cookies stay isolated:

```sh
# Terminal 1 — Main Buyer Concierge (http://127.0.0.1:8080/)
npm run start:concierge

# Terminal 2 — Independent NHTSA Audit Node (http://localhost:8081/)
npm run start:audit
```

To verify cross-origin discovery, bridge, and CORS while both are running:

```sh
npm run check:partner
```

After testing with your own key on `127.0.0.1` / `localhost`, select **Delete setup** under **⚙ AI model settings → Advanced settings (optional)** and close the tab.

## Run Tests

```sh
npm test
```

## Deploy to Vercel (2 Projects, 1 Account)

1. Create **Project 1** on Vercel from this repo with Root Directory = `site-audit-node` → e.g. `https://carproof-audit.vercel.app`.
2. Update `site-concierge` to point to that live HTTPS URL and recompile:
   ```sh
   npm run link:prod -- https://carproof-audit.vercel.app
   ```
3. Commit and create **Project 2** on Vercel from the same repo with Root Directory = `site-concierge` → e.g. `https://carproof.vercel.app`.
4. Ensure Vercel Production **Deployment Protection** is disabled so external browsers can fetch `agent-manifest.json`, `.network.json`, `links.json`, and `bridge/action-bridge.html`.

## Privacy & Data Flow

Chat messages and tool results are sent directly from the visitor's browser to the LLM provider configured in **⚙ AI model settings**. Live lookups query public NHTSA (`vpic.nhtsa.dot.gov`, `api.nhtsa.gov`) and EPA (`fueleconomy.gov`) endpoints. Cached catalogs and reports, the compare list, and assistant history stay locally in browser `localStorage`.

## Trademarks

Brand names and logos are trademarks of their respective owners and are used only to identify vehicles. CarProof Research is not affiliated with or endorsed by any manufacturer. Logos: [Simple Icons](https://simpleicons.org) 16.40.0.

### Horsepower data
`npm run build:tcl` downloads the EPA Test Car List files (https://www.epa.gov/compliance-and-fuel-economy-data/data-cars-used-testing-fuel-economy, public domain)
into `.cache/epa-tcl/` and writes `site-concierge/data/tcl/<year>.js`. Run it again when EPA publishes a new model year.
