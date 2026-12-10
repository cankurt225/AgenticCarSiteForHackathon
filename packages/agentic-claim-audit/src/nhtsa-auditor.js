/**
 * VIN audit: decode one VIN with NHTSA vPIC, research its model year with
 * VehicleResearch (recalls, complaints, 5-star ratings, EPA MPG), pick the safety and
 * fuel variants that fit the decoded drivetrain and engine, and run deterministic
 * ClaimDiff against any claims a seller made. Zero DOM access.
 *
 * Note: recall and complaint counts are for the whole model year, not for this VIN.
 */

import { ClaimDiffEngine } from "./claim-diff.js";
import { VehicleResearch } from "./vehicle-research.js";

const EPA_DRIVE = {
  "AWD/4WD": /all-wheel|4-wheel|4wd|awd/i,
  "FWD/2WD": /front-wheel|2-wheel|2wd|fwd/i,
  RWD: /rear-wheel|rwd|2-wheel/i,
};

export class NhtsaAuditor {
  /**
   * Filter seller listings (kept from the listings version; the research site passes
   * an empty list unless listings are added to data/listings.js).
   */
  static searchListings(listings, criteria = {}, auditCache = null) {
    const maxPrice = criteria.maxPrice ? Number(criteria.maxPrice) : null;
    const maxMileage = criteria.maxMileage ? Number(criteria.maxMileage) : null;
    const minYear = criteria.minYear ? Number(criteria.minYear) : null;
    const driveFilter = criteria.drivetrain ? ClaimDiffEngine.normalizeDrivetrain(criteria.drivetrain) : "";
    const makeFilter = String(criteria.make || "").trim().toLowerCase();
    const bodyFilter = String(criteria.bodyStyle || "").trim().toLowerCase();
    const fuelFilter = criteria.fuelType ? ClaimDiffEngine.normalizeFuel(criteria.fuelType).toLowerCase() : "";
    const queryFilter = String(criteria.query || "").trim().toLowerCase();
    const limit = criteria.limit ? Math.max(1, Math.min(200, Number(criteria.limit))) : 12;

    if (maxPrice !== null && (!Number.isFinite(maxPrice) || maxPrice <= 0)) {
      return { ok: false, reason: "maxPrice must be a positive number.", field: "maxPrice" };
    }
    if (maxMileage !== null && (!Number.isFinite(maxMileage) || maxMileage <= 0)) {
      return { ok: false, reason: "maxMileage must be a positive number.", field: "maxMileage" };
    }
    if (minYear !== null && (!Number.isFinite(minYear) || minYear < 1980)) {
      return { ok: false, reason: "minYear must be >= 1980.", field: "minYear" };
    }

    const fmt = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0,
    });

    const allMatches = listings
      .filter((item) => {
        if (maxPrice !== null && item.askingPrice > maxPrice) return false;
        if (maxMileage !== null && item.mileage > maxMileage) return false;
        if (minYear !== null && Number(item.claimed.year) < minYear) return false;
        if (driveFilter && ClaimDiffEngine.normalizeDrivetrain(item.claimed.drivetrain) !== driveFilter) {
          return false;
        }
        if (makeFilter && item.claimed.make.toLowerCase() !== makeFilter) return false;
        if (bodyFilter && String(item.bodyStyle || "").toLowerCase() !== bodyFilter) return false;
        if (fuelFilter && ClaimDiffEngine.normalizeFuel(item.claimed.fuelType).toLowerCase() !== fuelFilter) {
          return false;
        }
        if (queryFilter) {
          const haystack = `${item.vin} ${item.bodyStyle || ""} ${item.sellerHeadline} ${item.sellerNotes} ${item.claimed.make} ${item.claimed.model} ${item.claimed.trim} ${item.city}`.toLowerCase();
          if (!haystack.includes(queryFilter)) return false;
        }
        return true;
      })
      .sort((a, b) => a.askingPrice - b.askingPrice);

    const results = allMatches.slice(0, limit).map((item) => ({
      id: item.id,
      vin: item.vin,
      bodyStyle: item.bodyStyle || "SUV",
      askingPrice: item.askingPrice,
      askingPriceFormatted: fmt.format(item.askingPrice),
      mileage: item.mileage,
      mileageKm: Math.round(item.mileage * 1.60934),
      city: item.city,
      imageUrl: item.imageUrl || "",
      sellerHeadline: item.sellerHeadline,
      claimed: { ...item.claimed },
      cachedAuditVerdict: auditCache?.get(item.vin)?.claimDiff?.verdict || null,
    }));

    return {
      ok: true,
      count: results.length,
      totalMatches: allMatches.length,
      truncated: allMatches.length > results.length,
      results,
    };
  }

  /** Safety variant whose description matches the decoded drivetrain, else the first. */
  static pickSafety(variants, drivetrain) {
    if (!variants?.length) return null;
    const norm = ClaimDiffEngine.normalizeDrivetrain(drivetrain);
    const re =
      norm === "AWD/4WD" ? /\b(AWD|4WD|4x4)\b/i : norm === "FWD/2WD" ? /\b(FWD|2WD|4x2)\b/i : norm === "RWD" ? /\bRWD\b/i : null;
    return (re && variants.find((v) => re.test(v.description))) || variants[0];
  }

  /** EPA variant matching the decoded drivetrain and engine size, else the closest. */
  static pickFuel(variants, decoded) {
    if (!variants?.length) return null;
    const driveRe = EPA_DRIVE[ClaimDiffEngine.normalizeDrivetrain(decoded.drivetrain)] || null;
    const byDrive = driveRe ? variants.filter((v) => driveRe.test(v.drive)) : [];
    const pool = byDrive.length ? byDrive : variants;
    const byEngine = decoded.displacementL
      ? pool.find((v) => v.engineDisplacementL && Math.abs(v.engineDisplacementL - decoded.displacementL) < 0.15)
      : null;
    const v = byEngine || pool[0];
    return {
      epaVehicleId: v.epaVehicleId,
      epaModel: v.epaModel,
      cityMpg: v.cityMpg,
      highwayMpg: v.highwayMpg,
      combinedMpg: v.combinedMpg,
      annualFuelCostUsd: v.annualFuelCostUsd,
      fuelType: v.fuelType,
      co2GramsPerMile: v.co2GramsPerMile,
      sourceUrl: v.sourceUrl,
    };
  }

  /**
   * @param {{ vin: string, claimed?: object }} params
   * @param {{ onTrace?: Function, fetchImpl?: Function }} [opts]
   */
  static async auditVinLive(params = {}, opts = {}) {
    const vinCheck = ClaimDiffEngine.validateVin(params.vin || "");
    if (!vinCheck.valid) {
      return { ok: false, reason: vinCheck.reason, field: "vin" };
    }
    const vin = vinCheck.normalized;
    const claimed = params.claimed || {};
    const onTrace = opts.onTrace || null;
    const fetcher = VehicleResearch.timedFetch(opts.fetchImpl);

    const vpicUrl = `https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${encodeURIComponent(vin)}?format=json`;
    onTrace?.("NHTSA vPIC", vpicUrl, "Fetching factory VIN decode");
    const vpic = await VehicleResearch.getJson(vpicUrl, fetcher);
    if (!vpic.ok) {
      const reason = vpic.status ? `NHTSA vPIC returned HTTP ${vpic.status}.` : `Could not reach NHTSA vPIC: ${vpic.error}`;
      return { ok: false, reason, field: "vin" };
    }

    const vpicRow = vpic.data?.Results?.[0];
    if (!vpicRow || !vpicRow.Make || !vpicRow.Model || !vpicRow.ModelYear) {
      return {
        ok: false,
        reason: `NHTSA vPIC could not decode Make/Model/Year for ${vin} (${vpicRow?.ErrorText || "no match"}).`,
        field: "vin",
      };
    }

    const decoded = ClaimDiffEngine.extractVpicSummary(vpicRow);
    const research = await VehicleResearch.researchModel(
      { make: decoded.make, model: decoded.model, year: decoded.year },
      { fetchImpl: opts.fetchImpl, onTrace }
    );
    const empty = { recalls: ClaimDiffEngine.summarizeRecalls([]), complaints: ClaimDiffEngine.aggregateComplaints([]) };
    const recallSummary = research.ok ? research.recallSummary : empty.recalls;
    const complaintSummary = research.ok ? research.complaintSummary : empty.complaints;
    const safetyRatings = research.ok ? NhtsaAuditor.pickSafety(research.safetyRatings?.variants, decoded.drivetrain) : null;
    const fuelEconomy = research.ok ? NhtsaAuditor.pickFuel(research.fuelEconomy?.variants, decoded) : null;
    const claimDiff = ClaimDiffEngine.diffVehicleClaims(
      claimed,
      decoded,
      research.ok && !research.provenance.recallsDegraded ? recallSummary : null,
      research.ok && !research.provenance.complaintsDegraded ? complaintSummary : null
    );

    return {
      ok: true,
      vin,
      decoded,
      concern: research.ok ? research.concern : null,
      recallSummary,
      complaintSummary,
      safetyRatings,
      fuelEconomy,
      specs: research.ok ? research.specs || null : null,
      claimDiff,
      warnings: research.ok ? research.warnings : [`Model-year research failed: ${research.reason}`],
      provenance: {
        auditedAt: new Date().toISOString(),
        scope: "Recalls and complaints cover the whole model year, not this specific VIN.",
        sources: [vpicUrl, ...(research.ok ? research.provenance.sources : [])],
        recallsDegraded: research.ok ? research.provenance.recallsDegraded : true,
        complaintsDegraded: research.ok ? research.provenance.complaintsDegraded : true,
      },
    };
  }

  /**
   * Compactly audit up to 5 VINs in a single call (under 64 KB action cap).
   * @param {Array<{ vin: string, claimed?: object }>} items
   * @param {{ onTrace?: Function, fetchImpl?: Function }} [opts]
   */
  static async batchAuditVins(items, opts = {}) {
    if (!Array.isArray(items) || items.length === 0) {
      return { ok: false, reason: "Provide at least 1 VIN item to audit.", field: "items" };
    }
    if (items.length > 5) {
      return { ok: false, reason: "Batch audit supports at most 5 VINs per request.", field: "items" };
    }

    const audits = await Promise.all(
      items.map(async (item) => {
        const full = await NhtsaAuditor.auditVinLive(item, opts);
        if (!full.ok) {
          return { ok: false, vin: item.vin || "", reason: full.reason };
        }
        return {
          ok: true,
          vin: full.vin,
          decoded: {
            year: full.decoded.year,
            make: full.decoded.make,
            model: full.decoded.model,
            trim: full.decoded.trim,
            drivetrain: full.decoded.drivetrain,
            displacementL: full.decoded.displacementL,
            fuelType: full.decoded.fuelType,
          },
          concernLevel: full.concern?.level || null,
          recallSummary: {
            totalRecalls: full.recallSummary.totalRecalls,
            otaCount: full.recallSummary.otaCount,
            hardwareRecallCount: full.recallSummary.hardwareRecallCount,
            parkItCount: full.recallSummary.parkItCount,
            topCampaigns: full.recallSummary.campaigns.slice(0, 3).map((c) => ({
              campaignNumber: c.campaignNumber,
              component: c.component,
              overTheAirUpdate: c.overTheAirUpdate,
            })),
          },
          complaintSummary: {
            totalComplaints: full.complaintSummary.totalComplaints,
            crashes: full.complaintSummary.crashes,
            fires: full.complaintSummary.fires,
            deaths: full.complaintSummary.deaths,
            topComponents: full.complaintSummary.topComponents.slice(0, 3),
          },
          safetyRatings: full.safetyRatings
            ? {
                overallRating: full.safetyRatings.overallRating,
                frontCrashRating: full.safetyRatings.frontCrashRating,
                sideCrashRating: full.safetyRatings.sideCrashRating,
                rolloverRating: full.safetyRatings.rolloverRating,
              }
            : null,
          fuelEconomy: full.fuelEconomy
            ? {
                epaModel: full.fuelEconomy.epaModel,
                cityMpg: full.fuelEconomy.cityMpg,
                highwayMpg: full.fuelEconomy.highwayMpg,
                combinedMpg: full.fuelEconomy.combinedMpg,
                annualFuelCostUsd: full.fuelEconomy.annualFuelCostUsd,
                co2GramsPerMile: full.fuelEconomy.co2GramsPerMile,
              }
            : null,
          claimDiff: full.claimDiff,
        };
      })
    );

    return {
      ok: true,
      count: audits.length,
      scope: "Recalls and complaints cover each whole model year, not the specific VIN.",
      audits,
    };
  }
}
