import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fixture } from "./fixture.mjs";
import { buildTestBundles } from "../scripts/build.mjs";

const outdir = await buildTestBundles();
const profile = await mkdtemp(path.join(tmpdir(), "show-me-once-"));
const site = fixture();
const extension = path.join(outdir, "extension");
let browser, client;
try {
  await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
  browser = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: !process.argv.includes("--headed"),
    executablePath: process.env.CHROMIUM_EXECUTABLE,
    args: [
      "--disable-extensions-except=" + extension,
      "--load-extension=" + extension,
    ],
  });
  const worker =
    browser.serviceWorkers()[0] ??
    (await browser.waitForEvent("serviceworker"));
  const page = await browser.newPage();
  const start = "http://127.0.0.1:" + site.address().port +
    "/projects/123e4567-e89b-12d3-a456-426614174000/products/apple-iphone-15-pro-max-256gb-natural-titanium" +
    "/wiki/History_of_the_English_language_in_North_America";
  await page.goto(start + "?token=private-test-value");
  await page
    .getByRole("button", { name: "Reveal" })
    .evaluate((el) => el.click());
  assert.equal(
    await page.getByRole("status").isVisible(),
    false,
    "Synthetic click must be rejected",
  );
  const maskPoint = await page.locator("#prefilled").evaluate((field) => {
    const r = field.getBoundingClientRect();
    return [r.x + r.width / 2, r.y + r.height / 2];
  });
  const panel = await browser.newPage();
  await panel.goto(new URL("panel.html", worker.url()).href);
  await panel.getByRole("button", { name: "Start recording" }).click();
  await panel.getByRole("button", { name: "Review recording" }).waitFor();
  await page.bringToFront();
  await page.getByRole("button", { name: "Reveal" }).click();
  await page.getByRole("status").waitFor();
  await panel.bringToFront();
  await panel.getByRole("button", { name: "Review recording" }).click();
  await panel.getByText("Revealed becomes visible", { exact: true }).waitFor();
  await panel.getByLabel("Recording name").fill("Reveal result");
  await panel.getByRole("button", { name: "Save recording" }).click();
  await panel.getByText("Reveal result", { exact: true }).waitFor();
  async function exported(button) {
    const [download] = await Promise.all([panel.waitForEvent("download"), button.click()]);
    return JSON.parse(await readFile(await download.path(), "utf8"));
  }
  const recording = await exported(panel.getByRole("button", { name: "Export", exact: true }));
  assert.equal(recording.kind, "recording");
  assert.equal(recording.version, 1);
  assert.equal(recording.recording.start, start);
  const recordedShot = recording.recording.steps[0].screenshot;
  assert.ok(recordedShot?.data?.startsWith("data:image/webp;base64,"), recordedShot?.reason);
  assert.ok(recordedShot.target?.[2] > 0, "the recorded image must highlight the clicked control");
  const [{ id }] = await worker.evaluate(
    async () => (await chrome.storage.local.get("recordings")).recordings,
  );
  const entry = {
    command: process.execPath,
    args: [path.join(outdir, "mcp-server.cjs")],
  };
  if (!process.argv.includes("--claude")) {
    client = new Client({ name: "acceptance-test", version: "1" });
    await client.connect(new StdioClientTransport(entry));
    await panel.evaluate(() => chrome.runtime.sendMessage({ type: "connect" }));
    await client.callTool({ name: "list_recordings", arguments: {} });
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      ["list_recordings", id],
    );
  }
  async function importFiles(files, expected) {
    await panel.locator("#import-files").setInputFiles(files.map(([name, data]) => ({
      name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)),
    })));
    await panel.locator("#import-status").filter({ hasText: expected }).waitFor();
    await panel.waitForFunction(() => !document.querySelector("#import").disabled);
  }
  panel.once("dialog", dialog => dialog.accept());
  await panel.getByRole("button", { name: "Delete Reveal result" }).click();
  await panel.getByText("Saved recordings will appear here.").waitFor();
  await importFiles([["recording.json", recording]], /Imported recording/);
  await panel.getByText("Reveal result", { exact: true }).waitFor();
  assert.deepEqual(await exported(panel.getByRole("button", { name: "Export", exact: true })), recording);
  if (client) assert.deepEqual((await client.listTools()).tools.map(t => t.name), ["list_recordings", id]);
  const archives = [];
  for (const disabled of [false, true]) {
    await page
      .getByLabel("Disable response in fresh tabs")
      .setChecked(disabled);
    if (client) {
      const response = await client.callTool({ name: id, arguments: {} });
      assert.equal(response.isError, disabled, JSON.stringify(response));
    } else {
      const tool = "mcp__recordings__" + id;
      const { stdout } = await promisify(execFile)(
        "claude",
        [
          "-p",
          "Call the " + tool + " tool exactly once with {}. Report its result.",
          "--strict-mcp-config",
          "--mcp-config",
          JSON.stringify({ mcpServers: { recordings: entry } }),
          "--tools",
          "",
          "--allowedTools",
          tool,
          "--no-session-persistence",
          "--output-format",
          "json",
        ],
        { cwd: profile, timeout: 100000, maxBuffer: 2e6 },
      );
      console.log(JSON.parse(stdout).result);
    }
    const result = await worker.evaluate(
      async () => (await chrome.storage.local.get("lastRun")).lastRun,
    );
    assert.equal(result?.outcome, disabled ? "stopped" : "passed");
    assert.equal(result.verifiedSteps, disabled ? 0 : 1);
    if (disabled)
      assert.match(
        result.reason,
        /click reached “Reveal”, but “Revealed” did not appear within 10 seconds/,
      );
    const archive = await exported(panel.getByRole("button", { name: "Export run", exact: true }));
    archives.push(archive);
    assert.equal(archive.run.runId, result.runId);
    assert.equal(archive.run.outcome, result.outcome);
    assert.equal(archive.recording.id, id);
    assert.match(archive.run.steps[0].screenshot.data, /^data:image\/webp;base64,/);
    assert.ok(!JSON.stringify(archive).includes('"imageId"'));
    const pixel = await panel.evaluate(async ({ shot, point }) => {
      const img = new Image();
      img.src = shot.data;
      await img.decode();
      const canvas = new OffscreenCanvas(img.width, img.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return [...ctx.getImageData(point[0] * img.width / shot.width, point[1] * img.height / shot.height, 1, 1).data];
    }, { shot: archive.run.steps[0].screenshot, point: maskPoint });
    assert.ok([184, 194, 192].every((v, i) => Math.abs(pixel[i] - v) < 6),
      "exported image must cover prefilled input pixels");
    if (!disabled) {
      await panel.getByText("View screenshot", { exact: true }).click();
      const [expanded] = await Promise.all([
        browser.waitForEvent("page"),
        panel.getByRole("link", { name: /Expand screenshot/ }).click(),
      ]);
      await expanded.getByRole("dialog", { name: /Step 1.*Reveal/ }).waitFor();
      await expanded.getByLabel("Screenshot zoom").selectOption("2");
      await expanded.waitForFunction(() => {
        const image = document.querySelector(".shot-paper img");
        return image.naturalWidth > 0 && image.clientWidth === 2 * image.naturalWidth;
      });
      assert.ok(await expanded.locator(".shot-paper span").isVisible());
      await Promise.all([expanded.waitForEvent("close"), expanded.getByRole("button", { name: "Close" }).click()]);
    }
    console.log(result.outcome, "·", result.reason);
  }
  // Simulate an empty history. Restore actual downloaded files, including pixels
  // and a stopped step, then inspect and re-export the earlier selected run.
  await worker.evaluate(async () => {
    const keys = await chrome.storage.local.getKeys();
    await chrome.storage.local.remove(keys.filter(k => /^(?:image_|run_|lastRun$)/.test(k)));
  });
  const invalid = structuredClone(archives[0]);
  invalid.run.runId = "bad";
  invalid.run.steps[0].screenshot = { imageId: "lastRun", width: 100, height: 100 };
  await importFiles([
    ["passed.json", archives[0]], ["invalid.json", invalid], ["stopped.json", archives[1]],
    ["duplicate.json", archives[1]], ["recording.json", recording],
  ], /Recording already in Library/);
  assert.match(await panel.locator("#import-status").textContent(), /Invalid run/);
  assert.match(await panel.locator("#import-status").textContent(), /Run already in history/);
  assert.equal(await panel.locator("#saved-runs option").count(), 2);
  assert.deepEqual(await exported(panel.locator("#export-run")), archives[1]);
  await panel.locator("#saved-runs").selectOption(archives[0].run.runId);
  await panel.locator("#status").filter({ hasText: /^PASSED/ }).waitFor();
  assert.deepEqual(await exported(panel.locator("#export-run")), archives[0]);
  // Secret-shaped text elsewhere on the page withholds the entire frame.
  await page.evaluate(() => {
    localStorage.removeItem("disabled");
    localStorage.privateFixture = "true";
  });
  // Exercise age-based eviction with images, without replaying twenty extra tabs.
  await worker.evaluate(async () => {
    const entries = {};
    for (let i=0; i<20; i++) {
      const key = "image_archive_" + i;
      entries[key] = "test image";
      entries["run_archive_" + i] = { runId: "archive_" + i, startedAt: new Date(i).toISOString(),
        steps: [{ screenshot: { imageId: key } }] };
    }
    await chrome.storage.local.set(entries);
  });
  const old = await worker.evaluate(async () => (await chrome.storage.local.get("lastRun")).lastRun.runId);
  await panel.locator("#saved-runs").selectOption(old);
  await panel.getByRole("button", { name: "Run", exact: true }).click();
  await panel.waitForFunction((id) => document.querySelector("#saved-runs").value !== id, old);
  const privateArchive = await exported(panel.locator("#export-run"));
  assert.match(privateArchive.run.steps[0].screenshot.reason, /credential pattern is visible/);
  assert.ok(!JSON.stringify(privateArchive).includes("sk-fixture"));
  const retained = await worker.evaluate(() => chrome.storage.local.getKeys());
  assert.equal(retained.filter((key) => key.startsWith("run_")).length,20);
  assert.ok(!retained.includes("run_archive_0") && !retained.includes("image_archive_0"));
  assert.ok(retained.includes("run_archive_19") && retained.includes("image_archive_19"));

} finally {
  await client?.close();
  await browser?.close();
  site.close();
  await rm(profile, { recursive: true, force: true });
}
