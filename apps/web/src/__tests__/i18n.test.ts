import { describe, expect, it } from "vitest";
import en from "../i18n/en.json";
import ko from "../i18n/ko.json";

describe("i18n resource parity", () => {
  it("keeps ko.json and en.json keys identical", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(ko).sort());
  });
});
