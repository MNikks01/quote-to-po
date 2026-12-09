import { expect, test, type APIRequestContext } from "@playwright/test";

// Must be the web app's own key (WEB_API_KEY): the console shows only that key's data. Needs the worker running.
const API = process.env.API_URL ?? "http://localhost:3000";
const KEY = process.env.E2E_API_KEY ?? "";
const headers = { authorization: `Bearer ${KEY}` };

async function rfqWithQuotes(request: APIRequestContext): Promise<{ id: number; item: string }> {
  const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const item = `Copper rod e2e ${tag}`;
  const neededBy = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
  const { id } = (await (await request.post(`${API}/v1/rfqs`, { headers, data: { item, quantity: 5, unit: "t", neededBy } })).json()) as {
    id: number;
  };
  const email = (n: number, from: string, text: string) =>
    request.post(`${API}/v1/ingest/email`, {
      headers,
      data: { messageId: `<${tag}-${n}@e2e>`, from, fromName: from.split("@")[0], subject: `RFQ-${id}`, text },
    });
  await email(1, `alpha-${tag}@supplier.example`, "Rs 800/kg + GST 18%, delivery 6 days");
  await email(2, `beta-${tag}@supplier.example`, "₹ 900 per kg inclusive of GST, dispatch 3 days");
  await expect
    .poll(async () => ((await (await request.get(`${API}/v1/rfqs/${id}`, { headers })).json()) as { quotes: number }).quotes, {
      timeout: 30_000,
    })
    .toBe(2);
  return { id, item };
}

test.skip(!KEY, "E2E_API_KEY is not set");

test("a buyer compares quotes, drafts a PO from the best one and sends it", async ({ page, request }) => {
  const { id, item } = await rfqWithQuotes(request);
  await page.goto(`/rfqs/${id}`);
  await expect(page.getByRole("heading", { name: new RegExp(item) })).toBeVisible();
  // ₹800 + 18% = ₹944 landed loses to ₹900 with GST included.
  const best = page.getByRole("row").filter({ hasText: "best" });
  await expect(best).toContainText("beta-");
  await expect(best).toContainText("₹900.00");

  await page.getByRole("textbox", { name: "Counter-offer draft" }).waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Draft counter-offer" }).click();
  await expect(page.getByRole("textbox", { name: "Counter-offer draft" })).toHaveValue(/thank you for your quote/);

  await best.getByRole("button", { name: "Draft PO" }).click();
  await expect(page).toHaveURL(/\/pos\/\d+$/);
  await expect(page.getByText("PURCHASE ORDER PO-")).toBeVisible();
  await page.getByRole("button", { name: "Mark as sent" }).click();
  await expect(page.getByText("delivery due ·")).toBeVisible();
});

test("an RFQ can be created from the console", async ({ page }) => {
  const item = `Brass fittings ${Date.now()}`;
  await page.goto("/");
  await page.getByLabel("Item", { exact: true }).fill(item);
  await page.getByLabel("Quantity", { exact: true }).fill("200");
  await page.getByLabel("Unit", { exact: true }).fill("pc");
  await page.getByLabel("Needed by").fill("2027-01-15");
  await page.getByRole("button", { name: "Create RFQ" }).click();
  await expect(page.getByRole("cell", { name: item })).toBeVisible();
});
