// Registers CarProof Research operations with the browser agent runtime.
// VIN decoding and seller-claim checks are intentionally NOT local agent tools here:
// the agent delegates them cross-origin to the CarProof NHTSA Audit Node via links.json.
import { App } from "./script.js";
import { VehicleResearch } from "./lib/vehicle-research.js";

let receiptRecorder = null;

export function setReceiptRecorder(fn) {
  receiptRecorder = fn;
}

function wrapAction(name, fn) {
  return async (args) => {
    const result = await fn(args);
    try {
      receiptRecorder?.(name, args, result);
    } catch {
      // Recorder errors must not break action execution.
    }
    return result;
  };
}

const MODEL_YEAR = {
  make: { type: "string", minLength: 1, maxLength: 40, description: "Brand, e.g. Toyota." },
  model: { type: "string", minLength: 1, maxLength: 60, description: "Model name as listed by website_list_models, e.g. RAV4." },
  year: { type: "integer", minimum: 1981, maximum: 2030, description: "Model year." },
};

class ResearchActions {
  static registerActions(actions) {
    actions.register({
      name: "get_site_state",
      description:
        "Read what the page shows now: selected model year, compare list with version, saved reports, partner node link, data sources and what this site cannot do.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: wrapAction("website_get_site_state", () => App.page.getState()),
    });

    actions.register({
      name: "list_models",
      description: "List a brand's cars, SUVs and trucks with the model years NHTSA has for each.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["make"],
        properties: { make: MODEL_YEAR.make },
      },
      execute: wrapAction("website_list_models", (args) => App.page.listModelsCompact(args)),
    });

    actions.register({
      name: "search_models",
      description:
        "Search the models of every brand at once by name, body type and model year, e.g. all 2022 pickups or models named like \"CX\".",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          query: { type: "string", maxLength: 40, description: "Part of a brand or model name." },
          make: MODEL_YEAR.make,
          type: { type: "string", enum: ["car", "mpv", "truck"], description: "car, mpv (SUV or van) or truck (U.S. light-truck class: pickups and some SUVs)." },
          year: MODEL_YEAR.year,
          current: { type: "boolean", description: "true: still sold; false: discontinued." },
        },
      },
      execute: wrapAction("website_search_models", (args) => App.page.searchModelsCompact(args)),
    });

    actions.register({
      name: "research_model",
      description:
        "Research one model year and show it on the page: recalls, owner complaints, crash-test ratings, EPA MPG and fuel cost, a concern level, and vehicle specifications (specs): engine, horsepower, transmission, drive, fuel, EPA class, electric range, length, width, height, wheelbase, curb weight and safety equipment. Use it for any question about a model year's specs or horsepower.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["make", "model", "year"],
        properties: MODEL_YEAR,
      },
      execute: wrapAction("website_research_model", async (args) =>
        VehicleResearch.compactReport(await App.page.researchModel(args, true))
      ),
    });

    actions.register({
      name: "get_model_photos",
      description:
        "Freely licensed photos of a model from its Wikipedia article (Wikimedia Commons), each with author, license and Commons page; the photos closest to the given model year come first. Also returns the link to the model page.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["make", "model"],
        properties: {
          make: MODEL_YEAR.make,
          model: MODEL_YEAR.model,
          year: { ...MODEL_YEAR.year, description: "Optional model year: photos closest to it come first." },
          limit: { type: "integer", minimum: 1, maximum: 12, description: "How many photos, default 6." },
        },
      },
      execute: wrapAction("website_get_model_photos", (args) => App.page.modelPhotosCompact(args)),
    });

    actions.register({
      name: "open_model_page",
      description:
        "Show a model's own page: photo gallery, every model year and the full report with specifications. On that model's page it switches to the given year; elsewhere it puts a link to the page at the top of the report and returns the URL to give the visitor.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["make", "model"],
        properties: {
          make: MODEL_YEAR.make,
          model: MODEL_YEAR.model,
          year: { ...MODEL_YEAR.year, description: "Optional model year to open." },
        },
      },
      execute: wrapAction("website_open_model_page", (args) => App.page.openModelPage(args)),
    });

    actions.register({
      name: "compare_models",
      description: "Compare 2 to 4 model years side by side on recalls, complaints, crash ratings, MPG and fuel cost.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["items"],
        properties: {
          items: {
            type: "array",
            minItems: 2,
            maxItems: 4,
            items: { type: "object", additionalProperties: false, required: ["make", "model", "year"], properties: MODEL_YEAR },
          },
        },
      },
      execute: wrapAction("website_compare_models", (args) => App.page.compareModels(args, true)),
    });

    actions.register({
      name: "manage_compare",
      description: "Call only when the visitor asks to add, remove or clear model years in the page's compare list.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["action"],
        properties: {
          action: { type: "string", enum: ["add", "remove", "clear"] },
          ...MODEL_YEAR,
        },
      },
      execute: wrapAction("website_manage_compare", (args) => App.page.manageCompare(args)),
    });

    actions.register({
      name: "inspect_peer_agent",
      description:
        "Inspect an external Open Agentic Web site's agent-manifest.json, .network.json, links.json, CORS headers and bridge readiness.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["url"],
        properties: {
          url: { type: "string", minLength: 8, maxLength: 300, description: "Public http(s) URL of the peer site." },
        },
      },
      execute: wrapAction("website_inspect_peer_agent", (args) => App.page.inspectPeerAgent(args.url, false)),
    });
  }
}

export const registerActions = ResearchActions.registerActions;
