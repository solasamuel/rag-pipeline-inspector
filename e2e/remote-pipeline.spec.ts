import { expect, test } from "@playwright/test";

const DUTY = "Who is the duty astronomer and how do I reach them?";

test("TC-RMT-052 a configured remote pipeline is listed, connects and packs in the UI", async ({
  page,
}) => {
  const hosts = new Set<string>();
  page.on("request", (request) => hosts.add(new URL(request.url()).hostname));

  await page.goto("/");
  const adapter = page.getByRole("combobox", { name: "Adapter" });
  await expect(adapter).toHaveValue("sample");
  await expect(
    adapter.getByRole("option", { name: "remote-sample (remote-pipeline)" }),
  ).toBeAttached();
  await adapter.selectOption("remote-sample");
  // Connecting tells the UI the adapter selects by budget.
  await expect(page.getByRole("spinbutton", { name: "Budget (tokens)" })).toBeVisible();
  await expect(page.getByText("Query embedded by the remote pipeline")).toBeVisible();

  await page.getByRole("textbox", { name: "Query" }).fill(DUTY);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const chunks = page.getByRole("region", { name: /retrieved chunks/i });
  await expect(chunks.getByRole("slider", { name: "Budget (tokens)" })).toBeVisible();
  await expect(chunks.getByRole("article")).toHaveCount(6);
  await expect(chunks.getByText("600 / 600 tokens", { exact: true })).toBeVisible();
  expect([...hosts].every((host) => host === "127.0.0.1")).toBe(true);
});
