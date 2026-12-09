import { describe, expect, it } from "vitest";
import { label, rupees, when } from "@/lib/format";

describe("format helpers", () => {
  it("formats paise as rupees with Indian digit grouping", () => {
    expect(rupees(11_800_000)).toBe("₹1,18,000.00");
    expect(rupees(41_250)).toBe("₹412.50");
  });

  it("formats timestamps and status words", () => {
    expect(when("2026-12-08T09:30:12.000Z")).toBe("2026-12-08 09:30");
    expect(label("needs_review")).toBe("needs review");
  });
});
