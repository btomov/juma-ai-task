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
  await page.goto("http://127.0.0.1:" + site.address().port + "/");
  await page
    .getByRole("button", { name: "Reveal" })
    .evaluate((el) => el.click());
  assert.equal(
    await page.getByRole("status").isVisible(),
    false,
    "Synthetic click must be rejected",
  );
  const sourceTab = await worker.evaluate(async () =>
    (await chrome.tabs.query({})).find((t) => t.title === "Interaction fixture").id);
  const maskPoint = await page.evaluate(() => {
    const field = document.createElement("input");
    field.value = "ordinary prefilled value";
    field.style.background = "red";
    document.body.append(field);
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
  const recordedShot = recording.recording.steps[0].screenshot;
  assert.match(recordedShot.data ?? "", /^data:image\/webp;base64,/, JSON.stringify(recordedShot.reason));
  assert.ok(recordedShot.target[2] > 0);
  const pixel = await panel.evaluate(async ({ shot, point }) => {
    const img = new Image();
    img.src = shot.data;
    await img.decode();
    const canvas = new OffscreenCanvas(img.width, img.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    return [...ctx.getImageData(point[0] * img.width / shot.width, point[1] * img.height / shot.height, 1, 1).data];
  }, { shot: recordedShot, point: maskPoint });
  assert.ok([184, 194, 192].every((v, i) => Math.abs(pixel[i] - v) < 6),
    "exported image must cover prefilled input pixels");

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
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      [id],
    );
  }
  for (const disabled of [false, true]) {
    await page
      .getByLabel("Disable response in fresh tabs")
      .setChecked(disabled);
    if (client) {
      const response = await client.callTool({ name: id, arguments: {} });
      assert.equal(response.isError, disabled);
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
    assert.equal(archive.run.runId, result.runId);
    assert.equal(archive.run.outcome, result.outcome);
    assert.equal(archive.recording.id, id);
    assert.match(archive.run.steps[0].screenshot.data, /^data:image\/webp;base64,/);
    assert.ok(!JSON.stringify(archive).includes('"imageId"'));
    console.log(result.outcome, "·", result.reason);
  }
  // Secret-shaped text elsewhere on the page withholds the entire frame.
  await page.evaluate(() => localStorage.removeItem("disabled"));
  await page.reload();
  await panel.locator("#tabs").selectOption(String(sourceTab));
  await page.evaluate(() => {
    const note = document.createElement("p");
    note.textContent = "sk-fixture000000000000";
    document.body.append(note);
  });
  await panel.getByRole("button", { name: "Start recording" }).click();
  await panel.getByRole("button", { name: "Review recording" }).waitFor();
  await page.getByRole("button", { name: "Reveal" }).click();
  await panel.getByRole("button", { name: "Review recording" }).click();
  await panel.getByLabel("Recording name").fill("Private page");
  await panel.getByRole("button", { name: "Save recording" }).click();
  const privateArchive = await exported(panel.locator(".row", { hasText: "Private page" }).getByText("Export"));
  assert.ok(privateArchive.recording.steps[0].screenshot.reason);
  assert.ok(!JSON.stringify(privateArchive).includes("sk-fixture"));

} finally {
  await client?.close();
  await browser?.close();
  site.close();
  await rm(profile, { recursive: true, force: true });
}
