import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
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
  const panel = await browser.newPage();
  await panel.goto(new URL("panel.html", worker.url()).href);
  await panel.getByRole("button", { name: "Start recording" }).click();
  await page.bringToFront();
  await page.getByRole("button", { name: "Reveal" }).click();
  await page.getByRole("status").waitFor();
  await panel.bringToFront();
  await panel.getByRole("button", { name: "Review recording" }).click();
  await panel.getByText("Revealed becomes visible", { exact: true }).waitFor();
  await panel.getByLabel("Recording name").fill("Reveal result");
  await panel.getByRole("button", { name: "Save recording" }).click();
  await panel.getByText("Reveal result", { exact: true }).waitFor();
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
    console.log(JSON.stringify(result));
  }
} finally {
  await client?.close();
  await browser?.close();
  site.close();
  await rm(profile, { recursive: true, force: true });
}
