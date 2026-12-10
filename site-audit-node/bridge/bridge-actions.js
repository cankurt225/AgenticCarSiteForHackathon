// Public read-only NHTSA audit tools shared with any Open Agentic Web site
// (including site-concierge) via the hidden action-bridge iframe.
import { NhtsaAuditor } from "../lib/nhtsa-auditor.js";

const CLAIMED_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    year: { type: "integer", minimum: 1980, maximum: 2030 },
    make: { type: "string", maxLength: 40 },
    model: { type: "string", maxLength: 60 },
    trim: { type: "string", maxLength: 60 },
    drivetrain: { type: "string", maxLength: 30 },
    engineDisplacementL: { type: "number", minimum: 0.5, maximum: 12 },
    fuelType: { type: "string", maxLength: 30 },
    claimsZeroRecalls: { type: "boolean" },
  },
};

class BridgeActions {
  // Public NHTSA government data + deterministic ClaimDiff; zero private visitor state.
  static EVERY_SITE = ["*"];

  static registerActions(actions) {
    actions.register({
      name: "audit_vin_live",
      description:
        "Decode a 17-character VIN via NHTSA vPIC, check Recalls, Complaints, 5-Star SafetyRatings, and EPA FuelEconomy.gov MPG/fuel cost, and run deterministic ClaimDiff.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["vin"],
        properties: {
          vin: { type: "string", minLength: 1, maxLength: 32 },
          claimed: CLAIMED_SCHEMA,
        },
      },
      execute: (args) => NhtsaAuditor.auditVinLive(args),
    });

    actions.register({
      name: "batch_audit_vins",
      description:
        "Verify up to 5 VINs in parallel against NHTSA vPIC, Recalls, Complaints, 5-Star SafetyRatings, EPA FuelEconomy.gov, and ClaimDiff.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["items"],
        properties: {
          items: {
            type: "array",
            minItems: 1,
            maxItems: 5,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["vin"],
              properties: {
                vin: { type: "string", minLength: 1, maxLength: 32 },
                claimed: CLAIMED_SCHEMA,
              },
            },
          },
        },
      },
      execute: (args) => NhtsaAuditor.batchAuditVins(args.items || []),
    });
  }
}

export const registerActions = BridgeActions.registerActions;

