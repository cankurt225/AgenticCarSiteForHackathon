// Public read-only research actions shared with external Open Agentic Web sites.
// They use only public NHTSA / EPA data and never read this visitor's saved state.
import { VehicleResearch } from "../lib/vehicle-research.js";

const MODEL_YEAR = {
  make: { type: "string", minLength: 1, maxLength: 40 },
  model: { type: "string", minLength: 1, maxLength: 60 },
  year: { type: "integer", minimum: 1981, maximum: 2030 },
};

class ResearchBridgeActions {
  static EVERY_SITE = ["*"];

  static registerActions(actions) {
    actions.register({
      name: "list_models",
      description: "List a brand's cars, SUVs and trucks with the model years NHTSA has for each.",
      effect: "read",
      availability: "bridge",
      callerOrigins: ResearchBridgeActions.EVERY_SITE,
      inputSchema: { type: "object", additionalProperties: false, required: ["make"], properties: { make: MODEL_YEAR.make } },
      execute: async (args) => {
        const catalog = await VehicleResearch.listModelsForMake(args.make);
        if (!catalog.ok) return catalog;
        return {
          ok: true,
          make: catalog.make,
          modelCount: catalog.modelCount,
          models: catalog.models.map((m) => ({ model: m.model, firstYear: m.firstYear, lastYear: m.lastYear, years: m.years })),
        };
      },
    });

    actions.register({
      name: "research_model",
      description:
        "Recalls, owner complaints, NHTSA crash-test ratings, EPA MPG and fuel cost, and a concern level for one model year.",
      effect: "read",
      availability: "bridge",
      callerOrigins: ResearchBridgeActions.EVERY_SITE,
      inputSchema: { type: "object", additionalProperties: false, required: ["make", "model", "year"], properties: MODEL_YEAR },
      execute: async (args) => VehicleResearch.compactReport(await VehicleResearch.researchModel(args)),
    });
  }
}

export const registerActions = ResearchBridgeActions.registerActions;
