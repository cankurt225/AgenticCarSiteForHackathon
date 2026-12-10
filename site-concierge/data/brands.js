/**
 * Brands shown in the picker. `make` is NHTSA's spelling. Models and years are not
 * stored here: they are read live from NHTSA vPIC when a brand is chosen.
 *
 * Logos: monochrome SVGs from Simple Icons 16.40.0 (https://simpleicons.org, CC0 data),
 * stored in assets/logos/. Brands with no Simple Icons logo, or whose logo Simple Icons
 * removed, show their initials instead. Brand names and logos are trademarks of their
 * owners and are used only to identify vehicles.
 */

const LOGO_DIR = "./assets/logos/";

function brand(name, make, logoSlug = null) {
  const words = name.split(/[\s-]+/).filter(Boolean);
  const initials = (words.length > 1 ? words.map((w) => w[0]).join("") : name.slice(0, 2)).slice(0, 2).toUpperCase();
  return {
    id: make.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    name,
    make,
    logoUrl: logoSlug ? `${LOGO_DIR}${logoSlug}.svg` : null,
    initials: name.length <= 3 ? name.toUpperCase() : initials,
  };
}

export const BRANDS = [
  brand("Acura", "ACURA", "acura"),
  brand("Alfa Romeo", "ALFA ROMEO"),
  brand("Audi", "AUDI", "audi"),
  brand("BMW", "BMW", "bmw"),
  brand("Buick", "BUICK"),
  brand("Cadillac", "CADILLAC", "cadillac"),
  brand("Chevrolet", "CHEVROLET", "chevrolet"),
  brand("Chrysler", "CHRYSLER", "chrysler"),
  brand("Dodge", "DODGE"),
  brand("FIAT", "FIAT", "fiat"),
  brand("Ford", "FORD", "ford"),
  brand("Genesis", "GENESIS"),
  brand("GMC", "GMC"),
  brand("Honda", "HONDA", "honda"),
  brand("Hyundai", "HYUNDAI", "hyundai"),
  brand("Infiniti", "INFINITI", "infiniti"),
  brand("Jaguar", "JAGUAR"),
  brand("Jeep", "JEEP", "jeep"),
  brand("Kia", "KIA", "kia"),
  brand("Land Rover", "LAND ROVER"),
  brand("Lexus", "LEXUS"),
  brand("Lincoln", "LINCOLN"),
  brand("Lucid", "LUCID"), // Simple Icons "Lucid" is Lucid Software, not Lucid Motors
  brand("Maserati", "MASERATI", "maserati"),
  brand("Mazda", "MAZDA", "mazda"),
  brand("Mercedes-Benz", "MERCEDES-BENZ"),
  brand("MINI", "MINI", "mini"),
  brand("Mitsubishi", "MITSUBISHI", "mitsubishi"),
  brand("Nissan", "NISSAN", "nissan"),
  brand("Polestar", "POLESTAR", "polestar"),
  brand("Porsche", "PORSCHE", "porsche"),
  brand("Ram", "RAM", "ram"),
  brand("Rivian", "RIVIAN"),
  brand("smart", "SMART", "smart"),
  brand("Subaru", "SUBARU", "subaru"),
  brand("Tesla", "TESLA", "tesla"),
  brand("Toyota", "TOYOTA", "toyota"),
  brand("Volkswagen", "VOLKSWAGEN", "volkswagen"),
  brand("Volvo", "VOLVO", "volvo"),
];

export const SITE_META = {
  catalogVersion: "2026-12-09",
  scope: "United States market data from NHTSA and the EPA, model years 2000 to next year.",
  publicDataSources: [
    {
      name: "NHTSA vPIC",
      endpoint: "https://vpic.nhtsa.dot.gov/api/vehicles/GetModelsForMakeYear/make/{make}/modelyear/{year}?format=json",
      purpose: "Make → Model → Year catalog (cars, SUVs/vans, trucks) and optional VIN decoding",
    },
    {
      name: "NHTSA Safety Recalls",
      endpoint: "https://api.nhtsa.gov/recalls/recallsByVehicle?make={make}&model={model}&modelYear={year}",
      purpose: "Recall campaigns for a model year, over-the-air remedies, Park It / Park Outside alerts",
    },
    {
      name: "NHTSA Consumer Complaints",
      endpoint: "https://api.nhtsa.gov/complaints/complaintsByVehicle?make={make}&model={model}&modelYear={year}",
      purpose: "Owner-reported problems by component, with crash, fire, injury and death counts",
    },
    {
      name: "NHTSA 5-Star Safety Ratings",
      endpoint: "https://api.nhtsa.gov/SafetyRatings/modelyear/{year}/make/{make}/model/{model}?format=json",
      purpose: "NCAP overall, frontal, side and rollover crash-test ratings per variant",
    },
    {
      name: "EPA FuelEconomy.gov",
      endpoint: "https://www.fueleconomy.gov/ws/rest/vehicle/{id}",
      purpose: "City/highway/combined MPG, annual fuel cost and CO2 per engine/drive variant",
    },
  ],
  unsupportedCapabilities: [
    "Cars for sale, listings, dealer inventory or prices",
    "Private accident or title history of a specific car (Carfax, AutoCheck, NMVTIS)",
    "Whether a specific car's recalls were repaired",
    "Test drives, dealer messaging, financing or purchases",
  ],
};
