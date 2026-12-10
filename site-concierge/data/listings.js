/**
 * Optional seller listings. Empty on purpose: CarProof Research shows no cars for sale.
 *
 * Kept so the listing functions of App.page (searchListings, manageShortlist,
 * getCachedAudit, catalogIds, auditVinLive with listingId) keep working if a part of
 * the site uses listings later. Each item has this shape (see the git history of
 * data/showcase.js for the original 61 demo listings):
 *
 * {
 *   id: "car-cx5-2019",
 *   vin: "<17-character VIN>",
 *   bodyStyle: "SUV" | "Sedan" | "Coupe" | "Truck" | "Hatchback",
 *   askingPrice: 19800,              // USD
 *   mileage: 48200,                  // miles
 *   city: "Ann Arbor, MI",
 *   sellerType: "Independent Dealer",
 *   titleStatus: "Clean Title Claimed",
 *   imageUrl: "",
 *   claimed: { year, make, model, trim, drivetrain, engineDisplacementL, fuelType, claimsZeroRecalls },
 *   sellerHeadline: "…",
 *   sellerNotes: "…",
 * }
 */
export const LISTINGS = [];
