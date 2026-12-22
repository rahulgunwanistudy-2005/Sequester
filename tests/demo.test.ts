import { expect, it } from "vitest";
import { demoSerials } from "../src/services/assets/demo";

it("never gives two demo devices the same serial number", () => {
  expect(demoSerials([{ kind: "list", values: ["CH217677I5"] }])).toEqual([
    "CH217677I5",
  ]);
  expect(
    demoSerials([
      { kind: "list", values: ["A1", "A2"] },
      { kind: "list", values: ["A2", "A3"] },
    ]),
  ).toEqual(["A1", "A2", "A3"]);
  expect(demoSerials([])).toEqual([]);
});
