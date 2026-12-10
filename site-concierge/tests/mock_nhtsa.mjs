/**
 * Offline stand-in for the NHTSA and EPA APIs, enough for one make (HONDA) and the
 * 2017–2019 CR-V and Civic. Unknown URLs answer HTTP 404 so the code under test must
 * handle missing data.
 */

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

const CATALOG_YEARS = [2017, 2018, 2019];

export function mockNhtsaFetch(url) {
  const u = decodeURIComponent(String(url));

  // vPIC: all-time models per vehicle type (motorcycles are not in car/mpv/truck).
  let m = u.match(/GetModelsForMakeYear\/make\/HONDA\/vehicletype\/(car|mpv|truck)/i);
  if (m) {
    const names = { car: ["Civic"], mpv: ["CR-V"], truck: ["Ridgeline"] }[m[1].toLowerCase()];
    return json(200, { Results: names.map((n) => ({ Model_Name: n })) });
  }
  // vPIC: models per year (includes a motorcycle that must be filtered out).
  m = u.match(/GetModelsForMakeYear\/make\/HONDA\/modelyear\/(\d{4})/i);
  if (m) {
    const year = Number(m[1]);
    const rows = CATALOG_YEARS.includes(year) ? ["CR-V", "Civic", "Gold Wing"] : [];
    return json(200, { Results: rows.map((n) => ({ Model_Name: n })) });
  }
  if (u.includes("DecodeVinValues/2HKRW1H50JH000001")) {
    return json(200, {
      Results: [
        {
          VIN: "2HKRW1H50JH000001",
          ErrorCode: "0",
          ModelYear: "2018",
          Make: "HONDA",
          Model: "CR-V",
          Trim: "EX",
          DriveType: "4x2",
          DisplacementL: "1.5",
          FuelTypePrimary: "Gasoline",
        },
      ],
    });
  }
  if (u.includes("products/vehicle/models?modelYear=2018&make=HONDA")) {
    return json(200, { results: [{ model: "CR-V" }, { model: "CIVIC" }] });
  }
  if (/SafetyRatings\/modelyear\/2018\/make\/HONDA\?format=json/i.test(u)) {
    return json(200, { Results: [{ Model: "CR-V" }, { Model: "CIVIC" }] });
  }
  if (/SafetyRatings\/modelyear\/2018\/make\/HONDA\/model\/CR-V\?/i.test(u)) {
    return json(200, {
      Results: [
        { VehicleDescription: "2018 Honda CR-V SUV FWD", VehicleId: 101 },
        { VehicleDescription: "2018 Honda CR-V SUV AWD", VehicleId: 102 },
      ],
    });
  }
  m = u.match(/SafetyRatings\/VehicleId\/(10[12])/);
  if (m) {
    return json(200, {
      Results: [
        {
          VehicleDescription: m[1] === "101" ? "2018 Honda CR-V SUV FWD" : "2018 Honda CR-V SUV AWD",
          OverallRating: "5",
          OverallFrontCrashRating: "4",
          OverallSideCrashRating: "5",
          RolloverRating: "4",
        },
      ],
    });
  }
  if (/recalls\/recallsByVehicle\?make=HONDA&model=CR-V&modelYear=2018/i.test(u)) {
    return json(200, {
      results: [
        {
          NHTSACampaignNumber: "18V268000",
          ReportReceivedDate: "24/04/2018",
          Component: "AIR BAGS",
          Summary: "The driver air bag may deploy improperly.",
          parkIt: false,
          parkOutSide: false,
          overTheAirUpdate: false,
        },
      ],
    });
  }
  if (/complaints\/complaintsByVehicle\?make=HONDA&model=CR-V&modelYear=2018/i.test(u)) {
    return json(200, {
      results: [
        { odiNumber: 1, components: "ENGINE", crash: "N", fire: "N", numberOfInjuries: 0, numberOfDeaths: 0, summary: "Oil dilution." },
        { odiNumber: 2, components: "ENGINE, ELECTRICAL SYSTEM", crash: "N", fire: "N", numberOfInjuries: 0, numberOfDeaths: 0, summary: "Stalling." },
      ],
    });
  }
  // NHTSA answers "no results" with HTTP 400 and an empty list.
  if (/recallsByVehicle|complaintsByVehicle/.test(u)) {
    return json(400, { count: 0, message: "Results returned successfully", results: [] });
  }
  if (u.includes("fueleconomy.gov/ws/rest/vehicle/menu/make?year=2018")) {
    return json(200, { menuItem: [{ text: "Honda", value: "Honda" }] });
  }
  if (u.includes("fueleconomy.gov/ws/rest/vehicle/menu/model?year=2018&make=Honda")) {
    return json(200, { menuItem: [{ value: "CR-V AWD" }, { value: "CR-V FWD" }, { value: "Civic 4Dr" }] });
  }
  m = u.match(/menu\/options\?year=2018&make=Honda&model=(CR-V (?:AWD|FWD))/);
  if (m) {
    // A single option comes back as an object, not a list.
    return json(200, { menuItem: { text: "Auto (AV), 4 cyl, 1.5 L, Turbo", value: m[1].endsWith("AWD") ? "39001" : "39002" } });
  }
  m = u.match(/fueleconomy\.gov\/ws\/rest\/vehicle\/(3900[12])$/);
  if (m) {
    const awd = m[1] === "39001";
    return json(200, {
      id: m[1],
      model: awd ? "CR-V AWD" : "CR-V FWD",
      drive: awd ? "All-Wheel Drive" : "Front-Wheel Drive",
      displ: "1.5",
      cylinders: "4",
      trany: "Automatic (AV-S7)",
      city08: awd ? "27" : "28",
      highway08: awd ? "33" : "34",
      comb08: awd ? "29" : "30",
      fuelCost08: awd ? "1700" : "1650",
      fuelType1: "Regular Gasoline",
      co2TailpipeGpm: "300",
      VClass: awd ? "Small Sport Utility Vehicle 4WD" : "Small Sport Utility Vehicle 2WD",
      tCharger: "T",
      sCharger: "",
      startStop: "N",
      feScore: "7",
      ghgScore: "7",
    });
  }
  // NHTSA Canadian Vehicle Specifications (dimensions and weight). CR-V 2018 only;
  // the CR-V HYBRID row checks model matching, the "CR-VX" row must be ignored.
  m = u.match(/GetCanadianVehicleSpecifications\/\?Year=(\d+)&Make=([^&]+)&Model=([^&]+)/);
  if (m) {
    const spec = (model, ol, cw) => ({
      Specs: [
        { Name: "Make", Value: "HONDA" },
        { Name: "Model", Value: model },
        { Name: "OL", Value: String(ol) },
        { Name: "OW", Value: "186" },
        { Name: "OH", Value: "168" },
        { Name: "WB", Value: "266" },
        { Name: "CW", Value: String(cw) },
        { Name: "TWF", Value: "160" },
        { Name: "TWR", Value: "161" },
        { Name: "WD", Value: "58/42" },
      ],
    });
    const rows =
      m[1] === "2018" && decodeURIComponent(m[3]).toUpperCase() === "CR-V"
        ? [spec("CR-V 4DR AWD LX/EX", 459, 1564), spec("CR-V 4DR FWD LX", 459, 1505), spec("CR-VX CONCEPT", 400, 999)]
        : [];
    return json(200, { Count: rows.length, Results: rows });
  }
  return json(404, {});
}
