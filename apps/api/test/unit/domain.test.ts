import { describe, expect, it } from "vitest";
import { canMove, counterTemplate, followUpText, poDocument, reminderSchedule } from "../../src/modules/orders/domain.js";
import { compareQuotes, type QuoteRow } from "../../src/modules/quotes/compare.js";
import { extractByRules, matchRfq } from "../../src/modules/quotes/extract.js";
import { rupees } from "../../src/modules/quotes/money.js";

describe("rule parser", () => {
  it("reads a typical email quote", () => {
    expect(
      extractByRules(
        "Dear Sir, for RFQ-12 our rate is Rs. 412.50/kg + GST 18%. Delivery within 2 weeks of PO. MOQ 500 kg. Payment 30 days credit. Offer valid for 15 days.",
      ),
    ).toEqual({
      unitPricePaise: 41_250,
      gstPct: 18,
      gstIncluded: false,
      leadTimeDays: 14,
      moq: 500,
      paymentTerms: "30 days credit",
      validDays: 15,
    });
  });

  it("reads a terse WhatsApp quote with GST included and Indian digit grouping", () => {
    expect(extractByRules("₹1,18,000 per tonne incl GST, dispatch 7 days, advance payment")).toMatchObject({
      unitPricePaise: 11_800_000,
      gstPct: null,
      gstIncluded: true,
      leadTimeDays: 7,
      paymentTerms: "advance",
    });
  });

  it("returns null when there is no price, so the message goes to review", () => {
    expect(extractByRules("Sorry, we cannot supply this grade right now.")).toBeNull();
    expect(extractByRules("Will revert with rate by tomorrow")).toBeNull();
  });
});

describe("RFQ matching", () => {
  const open = [
    { id: 7, item: "MS sheet 2mm" },
    { id: 9, item: "Copper wire 4 sq mm" },
  ];
  it("prefers an explicit reference, and only to an open RFQ", () => {
    expect(matchRfq("Re: RFQ-9 quote", open)).toBe(9);
    expect(matchRfq("Re: RFQ #9", open)).toBe(9);
    expect(matchRfq("Re: RFQ-3", open)).toBeNull();
  });
  it("falls back to a unique item name, never a guess between two", () => {
    expect(matchRfq("rate for copper wire 4 sq mm is ...", open)).toBe(9);
    expect(matchRfq("rate for wire", open)).toBeNull();
    expect(matchRfq("ms sheet 2mm and copper wire 4 sq mm", open)).toBeNull();
  });
});

describe("quote comparison", () => {
  const q = (o: Partial<QuoteRow>): QuoteRow => ({
    id: 1,
    supplierId: 1,
    supplierName: "A",
    unitPricePaise: 10_000,
    gstPct: 18,
    gstIncluded: false,
    leadTimeDays: 5,
    moq: null,
    paymentTerms: "",
    validUntil: null,
    receivedAt: "2026-12-01T00:00:00Z",
    ...o,
  });
  const rfq = { quantity: 100, neededBy: "2026-12-20" };

  it("ranks viable quotes by landed total and explains the others", () => {
    const rows = compareQuotes(
      rfq,
      [
        q({ id: 1, unitPricePaise: 10_000 }), // 118.00 landed
        q({ id: 2, unitPricePaise: 11_500, gstIncluded: true }), // 115.00 landed: cheapest
        q({ id: 3, unitPricePaise: 9_000, leadTimeDays: 30 }), // too late
        q({ id: 4, unitPricePaise: 9_000, moq: 500 }), // MOQ too high
        q({ id: 5, unitPricePaise: 9_000, validUntil: "2026-12-05" }), // expired
        q({ id: 6, unitPricePaise: 10_000, gstPct: null }), // GST assumed
      ],
      "2026-12-08",
    );
    expect(rows.map((r) => [r.id, r.rank])).toEqual([
      [2, 1],
      [1, 2],
      [6, 3],
      [3, null],
      [4, null],
      [5, null],
    ]);
    expect(rows[0]).toMatchObject({ landedUnitPaise: 11_500, totalPaise: 1_150_000, eta: "2026-12-13", meetsDate: true });
    expect(rows.find((r) => r.id === 3)!.flags).toEqual(["arrives 2027-01-07, after the need-by date"]);
    expect(rows.find((r) => r.id === 4)!.flags).toEqual(["MOQ 500 is above the RFQ quantity"]);
    expect(rows.find((r) => r.id === 5)!.flags).toEqual(["quote expired on 2026-12-05"]);
    expect(rows.find((r) => r.id === 6)!.flags).toEqual(["GST not stated: 18% assumed"]);
  });

  it("keeps a quote with an unknown lead time viable but flagged, and breaks ties by earlier ETA", () => {
    const rows = compareQuotes(rfq, [q({ id: 1, leadTimeDays: null }), q({ id: 2, leadTimeDays: 3 })], "2026-12-08");
    expect(rows.map((r) => r.id)).toEqual([2, 1]);
    expect(rows[1]!.flags).toContain("lead time not stated");
  });
});

describe("purchase orders", () => {
  it("only allows forward moves, and delivered or cancelled is final", () => {
    expect(canMove("draft", "sent")).toBe(true);
    expect(canMove("sent", "confirmed")).toBe(true);
    expect(canMove("draft", "delivered")).toBe(false);
    expect(canMove("delivered", "cancelled")).toBe(false);
    expect(canMove("cancelled", "sent")).toBe(false);
  });

  it("schedules follow-ups at 09:30 IST", () => {
    expect(reminderSchedule("2026-12-08", "2026-12-20")).toEqual([
      { kind: "confirm", dueAt: "2026-12-10T04:00:00.000Z" },
      { kind: "delivery_due", dueAt: "2026-12-19T04:00:00.000Z" },
      { kind: "overdue", dueAt: "2026-12-21T04:00:00.000Z" },
    ]);
  });

  it("formats rupees with Indian grouping and writes the PO and messages", () => {
    expect(rupees(11_800_000)).toBe("₹1,18,000.00");
    const doc = poDocument(
      {
        number: "PO-00001",
        supplierName: "Shree Steels",
        item: "MS sheet",
        quantity: 10,
        unit: "t",
        unitPricePaise: 6_000_000,
        gstPct: 18,
        gstIncluded: false,
        totalPaise: 70_800_000,
        deliveryDue: "2026-12-20",
        paymentTerms: "30 days credit",
      },
      "Acme Pumps",
      "2026-12-08",
    );
    expect(doc).toContain("Rate: ₹60,000.00 per t, plus GST 18%");
    expect(doc).toContain("Order value (landed): ₹7,08,000.00");
    expect(followUpText("overdue", { number: "PO-00001", supplierName: "Shree", item: "MS sheet", deliveryDue: "2026-12-20" })).toContain(
      "was due on 2026-12-20",
    );
    const counter = counterTemplate({
      supplierName: "B",
      item: "MS sheet",
      unit: "t",
      theirLandedPaise: 120_00,
      bestLandedPaise: 110_00,
      neededBy: "2026-12-20",
    });
    expect(counter).toContain("we have an offer at ₹110.00");
    expect(counter).toContain("Can you do ₹110.00 per t landed");
  });
});
