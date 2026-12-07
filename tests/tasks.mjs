import assert from "node:assert/strict";
import path from "node:path";
import { chromium } from "playwright";
import { fixture } from "./fixture.mjs";

const server = fixture();
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const dir = path.resolve("dist/extension");
let browser;
try {
  browser = await chromium.launchPersistentContext("", {
    channel: "chromium",
    args: ["--load-extension=" + dir, "--disable-extensions-except=" + dir],
  });
  const worker =
    browser.serviceWorkers()[0] ??
    (await browser.waitForEvent("serviceworker"));
  const page = await browser.newPage();
  const url = "http://127.0.0.1:" + server.address().port + "/books";
  await page.goto(url);
  const panel = await browser.newPage();
  await panel.goto(new URL("panel.html", worker.url()).href);
  await panel.getByRole("button", { name: "Start recording" }).click();
  await page.getByLabel("Book title").fill("Solar System");
  await page.getByLabel("Format").focus();
  await page.keyboard.press("p");
  await page.getByLabel("In stock").check();
  await page.getByRole("button", { name: "Search" }).click();
  await page
    .getByRole("heading", { name: "Results for Solar System" })
    .waitFor();
  // Wait for recording to be re-armed in the new document, as a user would
  // before performing the next visible action.
  await page.getByRole("button", { name: "Details" }).click({ delay: 180 });
  await panel.getByRole("button", { name: "Review recording" }).click();
  await panel.getByLabel("Recording name").fill("Find a book");
  await panel.getByRole("button", { name: "Save recording" }).click();
  await panel.getByText("Find a book", { exact: true }).waitFor();
  const records = await worker.evaluate(
    async () => (await chrome.storage.local.get("recordings")).recordings,
  );
  assert.equal(records[0].steps.length, 5);
  assert.ok(!JSON.stringify(records).includes("Solar System"));
  for (const mode of ["redraw", "ambiguous", "unverified"]) {
    await page.evaluate((m) => (localStorage.bookFixture = m), mode);
    await panel.getByRole("button", { name: "Run", exact: true }).click();
    await panel.getByLabel("Book title").fill("Milky Way");
    const opened = browser.waitForEvent("page");
    await panel.getByRole("button", { name: "Run task" }).click();
    const run = await opened;
    const passed = mode === "redraw";
    await panel
      .locator("#status")
      .filter({ hasText: passed ? /^PASSED/ : /^STOPPED/ })
      .waitFor({ timeout: 30000 });
    const result = await worker.evaluate(
      async () => (await chrome.storage.local.get("lastRun")).lastRun,
    );
    assert.equal(result.verifiedSteps, passed ? 5 : 3);
    if (passed) {
      assert.equal(new URL(run.url()).searchParams.get("q"), "Milky Way");
      assert.equal(new URL(run.url()).searchParams.get("format"), "Paperback");
      await run.getByText("Available", { exact: true }).waitFor();
    } else {
      assert.equal(result.steps.at(-1).outcome, "pending");
      assert.match(
        result.reason,
        mode === "ambiguous" ? /ambiguous/i : /verification timed out/i,
      );
    }
    await run.close();
    console.log(mode, result.outcome, result.reason);
  }
} finally {
  await browser?.close();
  server.close();
}
