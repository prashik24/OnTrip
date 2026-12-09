import test from "node:test";
import assert from "node:assert/strict";
import { extractUsefulProviders } from "../src/services/travelPlannerService.js";

test("extractUsefulProviders normalizes provider fields cleanly", () => {
  const sample = [
    {
      _id: "123",
      businessName: "Goa Explorers",
      listingType: "travel_planner",
      city: "Panaji",
      state: "Goa",
      description: "Guided beach and heritage tours",
      ratingAverage: 4.8,
      ratingCount: 25,
      travelPlanner: {
        packageTitle: "3-Day Goa Highlights",
        durationText: "3 Days",
      },
    },
  ];

  const result = extractUsefulProviders(sample);
  assert.equal(result.length, 1);
  assert.equal(result[0].businessName, "Goa Explorers");
  assert.equal(result[0].city, "Panaji");
  assert.equal(result[0].travelPlanner.packageTitle, "3-Day Goa Highlights");
});

test("extractUsefulProviders handles empty array", () => {
  const result = extractUsefulProviders([]);
  assert.deepEqual(result, []);
});
