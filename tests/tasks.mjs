import assert from "node:assert/strict";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { buildTestBundles } from "../scripts/build.mjs";
import { chromium } from "playwright";
import { connectClient, checkAgentRuns } from "./agent.mjs";
import { fixture } from "./fixture.mjs";

const outdir = await buildTestBundles();
const server = fixture();
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + server.address().port;
const agentMode = process.argv.includes("--mcp");
const dir = path.join(outdir, "extension");
let agent, browser, startupDiscovery;
try {
  if (agentMode) {
    agent = await connectClient(outdir);
    const offline = await agent.client.listTools({}, { timeout: 5000 });
    assert.deepEqual(offline.tools.map(t => t.name), ["list_recordings"], "discovery must be available before Chrome starts");
    startupDiscovery = agent.client.callTool({ name: "list_recordings", arguments: {} });
  }
  browser = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: !process.argv.includes("--headed"),
    args: ["--load-extension=" + dir, "--disable-extensions-except=" + dir],
  });
  if (agent && !agent.connected) await agent.nextChange();
  if (startupDiscovery) {
    const listing = await startupDiscovery;
    assert.ok(!listing.isError);
    assert.deepEqual(JSON.parse(listing.content[0].text), [], "fresh browser library");
  }
  const worker =
    browser.serviceWorkers()[0] ?? (await browser.waitForEvent("serviceworker"));
  const lastRun = () =>
    worker.evaluate(async () => (await chrome.storage.local.get("lastRun")).lastRun);
  const page = await browser.newPage();
  await page.goto(base + "/books");
  await page.evaluate(() => (localStorage.bookFixture = "swap"));
  await page.reload();
  const panel = await browser.newPage();
  await panel.goto(new URL("panel.html", worker.url()).href);

  async function run(name, mode, key, value, reducedMotion) {
    await page.evaluate(([k, m]) => (localStorage[k] = m), [key, mode]);
    const row = panel.locator(".row", { hasText: name });
    const opened = browser.waitForEvent("page");
    await row.getByRole("button", { name: "Run", exact: true }).click();
    if (value !== undefined) {
      const inputs = Array.isArray(value) ? value : [value];
      for (const [i, text] of inputs.entries()) await panel.locator("#inputs").getByRole("textbox").nth(i).fill(text);
      await panel.getByRole("button", { name: "Run task" }).click();
    }
    const tab = await opened;
    if (reducedMotion) await tab.emulateMedia({ reducedMotion });
    await panel
      .locator("#status")
      .filter({ hasText: /^(PASSED|STOPPED)/ })
      .waitFor({ timeout: 60000 });
    const result = await lastRun();
    console.log(name, mode || "plain", "→", result.outcome, "·", result.reason);
    return { result, tab };
  }

  async function roundTripRecording(name) {
    const row = panel.locator(".row", { hasText: name });
    const [download] = await Promise.all([
      panel.waitForEvent("download"), row.getByRole("button", { name: "Export" }).click(),
    ]);
    const file = await readFile(await download.path());
    panel.once("dialog", dialog => dialog.accept());
    await row.getByRole("button", { name: "Delete " + name }).click();
    await row.waitFor({ state: "detached" });
    await panel.locator("#import-files").setInputFiles({
      name: "recording.json", mimeType: "application/json", buffer: file,
    });
    await row.waitFor();
    return file;
  }

  // 1. Book search: the title field is replaced mid-typing (as on Wikipedia),
  // and replay types punctuation that used to arrive as arrow and delete keys.
  if (!agent) await panel.locator("#share").check();
  await panel.getByRole("button", { name: "Start recording" }).click();
  await panel.getByRole("button", { name: "Review recording" }).waitFor();
  const title = page.getByLabel("Book title");
  await title.click();
  await title.pressSequentially("Solar System", { delay: 30 });
  await page.getByLabel("Format").focus();
  await page.keyboard.press("p");
  await page.getByLabel("In stock").check();
  await page.getByRole("button", { name: "Search" }).click();
  await page.getByRole("heading", { name: "Results for Solar System" }).waitFor();
  // Recording is armed at document_start, so no wait is needed here.
  await page.getByRole("button", { name: "Details" }).click();
  await panel.getByRole("button", { name: "Review recording" }).click();
  await panel.getByLabel("Recording name").fill("Find a book");
  if (!agent) await panel.getByLabel(/Keep example value/).uncheck();
  if (agent)
    await panel.getByLabel("Agent tool description").fill("Search the bookstore by title.");
  await Promise.all([
    agent?.nextChange(),
    panel.getByRole("button", { name: "Save recording" }).click(),
  ]);
  await panel.getByText("Find a book", { exact: true }).waitFor();
  const [book] = await worker.evaluate(
    async () => (await chrome.storage.local.get("recordings")).recordings,
  );
  assert.equal(book.steps.length, 5, "expected one fill despite field replacement: " + book.steps.map((s) => s.action).join(", "));
  if (agent) {
    for (const step of book.steps)
      assert.ok(step.screenshot?.imageId && step.screenshot.target, step.action + ": " + step.screenshot?.reason);
    // The Search button belongs to the source document; the destination has a different canvas color.
    // The excluded title also appears in the destination heading, including after navigation.
    const echo = await page.locator("h1").evaluate(h => {
      const range = document.createRange();
      range.setStart(h.firstChild, h.textContent.indexOf("Solar System"));
      range.setEndAfter(h.firstChild);
      const b = range.getBoundingClientRect();
      return [b.x + b.width / 2, b.y + b.height / 2];
    });
    const pixels = await panel.evaluate(async ({ shots, echo }) => {
      const samples = [];
      for (const [i, shot] of shots.entries()) {
        const image = new Image();
        image.src = (await chrome.storage.local.get(shot.imageId))[shot.imageId];
        await image.decode();
        const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
        ctx.drawImage(image, 0, 0);
        const [x, y] = i === 2 ? echo : [2, 2];
        samples.push([...ctx.getImageData(x * image.width / shot.width, y * image.height / shot.height, 1, 1).data]);
      }
      return samples;
    }, { shots: [book.steps[3].screenshot, book.steps[4].screenshot, book.steps[4].screenshot], echo });
    for (const [i, color] of [[0, [238, 248, 255]], [1, [255, 242, 220]], [2, [184, 194, 192]]])
      assert.ok(color.every((v, j) => Math.abs(v - pixels[i][j]) < 7), JSON.stringify(pixels));
  } else {
    assert.ok(book.steps.every(s => s.screenshot?.reason?.includes("excluded at review")));
  }
  assert.ok(!(await worker.evaluate(() => chrome.storage.local.getKeys())).some(k => k.startsWith("draft_image_")));
  assert.equal(book.steps[0].target.label, "Book title");
  assert.ok(!JSON.stringify(book).includes("Solar System"));

  if (agent) {
    const pace = panel.getByLabel("Pause between steps");
    const previous = await pace.inputValue();
    await pace.selectOption("0");
    await checkAgentRuns(agent.client, book, page, browser);
    assert.equal(await pace.inputValue(), "0", "MCP override changed the Library setting");
    await pace.selectOption(previous);
  }
  const punctuation = "Ender's Game: Dr. Who (2nd ed.) & 100%";
  await page.goto(base + "/books");
  {
    const { result, tab } = await run("Find a book", "loading,swap,redraw", "bookFixture", punctuation);
    assert.equal(result.outcome, "passed");
    const loading = await tab.evaluate(() => ({
      hydrated: sessionStorage.hydrated,
      earlyInput: sessionStorage.typedBeforeReady,
      clicks: sessionStorage.redrawnSearchClicks,
    }));
    assert.deepEqual(loading, { hydrated: "true", earlyInput: undefined, clicks: "1" });
    assert.equal(result.verifiedSteps, 5);
    const query = new URL(tab.url()).searchParams;
    assert.equal(query.get("q"), punctuation);
    assert.equal(query.get("format"), "Paperback");
    await tab.getByText("Available", { exact: true }).waitFor();
    await tab.close();
  }
  assert.equal(book.steps[0].target.scope, "", "a suggestion heading cannot name the fieldset");
  if (!agent) {
    const missing = await run("Find a book", "no-field", "bookFixture", "Milky Way");
    assert.equal(missing.result.verifiedSteps, 0);
    assert.match(missing.result.reason, /could not find “Book title”/i);
    assert.ok(missing.result.steps[0].screenshot.imageId, "failure before typing must retain the safe page image");
    assert.deepEqual(missing.result.inputs, {});
    await missing.tab.close();
  }
  let suggestionPoints;
  for (const [mode, reason] of [
    ["ambiguous", /ambiguous target: 2 controls match “Search”/i],
    ["unverified", /the page did not navigate/i],
  ]) {
    const { result, tab } = await run("Find a book", mode, "bookFixture", "Milky Way");
    assert.equal(result.verifiedSteps, 3);
    assert.equal(result.steps.at(-1).outcome, "pending");
    assert.match(result.reason, reason);
    if (mode === "unverified") {
      suggestionPoints = await tab.locator("#suggestions h3 > *").evaluateAll(nodes =>
        nodes.map(node => {
          const r = node.getBoundingClientRect();
          return [r.x + r.width / 2, r.y + r.height / 2];
        }),
      );
    }
    await tab.close();
  }

  // 2. Shop: a stray click, a styled checkbox, a card chosen among identical
  // buttons below a fixed cookie bar, and an alert that names the product.
  panel.once("dialog", (d) => d.accept());
  await Promise.all([
    agent?.nextChange(),
    panel.locator(".row", { hasText: "Find a book" }).getByRole("button", { name: "Delete" }).click(),
  ]);
  await panel.getByText("Saved recordings will appear here.").waitFor();
  if (agent) {
    assert.deepEqual((await agent.client.listTools()).tools.map(t => t.name), ["list_recordings"], "deleted tool still listed");
  }
  const [file] = await Promise.all([
    panel.waitForEvent("download"), panel.getByRole("button", { name: "Export run" }).click(),
  ]);
  const archive = JSON.parse(await readFile(await file.path(), "utf8"));
  assert.equal(archive.recording.id, book.id, "deleting a recording must preserve its run history");
  assert.deepEqual(archive.run.inputs, {});
  const shot = archive.run.steps[1].screenshot;
  assert.ok(shot.data, "an excluded search term should still allow an image");
  const masked = await panel.evaluate(async ({ shot, points }) => {
    const img = new Image();
    img.src = shot.data;
    await img.decode();
    const ctx = new OffscreenCanvas(img.width, img.height).getContext("2d");
    ctx.drawImage(img, 0, 0);
    return points.map(([x, y]) => {
      const pixel = ctx.getImageData(x * img.width / shot.width, y * img.height / shot.height, 1, 1).data;
      return [184, 194, 192].every((v, i) => Math.abs(pixel[i] - v) < 6);
    });
  }, { shot, points: suggestionPoints });
  assert.deepEqual(masked, [false, true, true], "keep the label visible and mask both halves of the echoed input");
  assert.equal(archive.run.steps[3].outcome, "stopped");
  assert.equal(archive.run.steps[4].outcome, "pending");
  assert.ok(!JSON.stringify(archive).includes("Milky Way"));
  await page.goto(base + "/shop");
  await panel.reload();
  await panel.getByRole("button", { name: "Start recording" }).click();
  await panel.getByRole("button", { name: "Review recording" }).waitFor();
  await page.locator("#intro").click();
  await page.getByText("Gift wrap").click();
  await page
    .locator(".cards > div", { hasText: "The Hobbit" })
    .getByRole("button", { name: "Add to cart" })
    .click();
  await page.getByRole("alert").waitFor();
  await panel.getByRole("button", { name: "Review recording" }).click();
  await panel.getByLabel("Recording name").waitFor();
  const checks = await panel.locator("#check li").allInnerTexts();
  assert.equal(checks.length, 2, "the stray click is ignored: " + checks.join(" | "));
  assert.match(checks[1], /Added The Hobbit to cart/);
  await panel.getByLabel("Recording name").fill("Gift a book");
  await panel.getByRole("button", { name: "Save recording" }).click();
  await panel.getByText("Gift a book", { exact: true }).waitFor();

  await browser.addInitScript(() => {
    if (location.pathname !== "/shop") return;
    window.scrollPositions = [];
    window.addEventListener("scroll", () => window.scrollPositions.push(scrollY));
  });
  for (const [mode, outcome, steps] of [
    ["", "passed", ["passed", "passed"]],
    ["reorder", "passed", ["satisfied", "passed"]],
    ["missing", "stopped", ["passed", "stopped"]],
  ]) {
    const motion = mode === "reorder" ? "reduce" : "no-preference";
    const { result, tab } = await run("Gift a book", mode, "shopFixture", undefined, motion);
    assert.equal(result.outcome, outcome);
    assert.deepEqual(result.steps.map((s) => s.outcome), steps);
    if (outcome === "passed") {
      const positions = await tab.evaluate(() => window.scrollPositions);
      assert.equal(await tab.getByRole("alert").innerText(), "Added The Hobbit to cart");
      assert.ok(positions.at(-1) > 0, "the offscreen button required scrolling");
      const intermediate = positions.some(y => y > 0 && y < positions.at(-1));
      assert.equal(intermediate, motion === "no-preference", "scroll respected the motion preference");
    }
    if (mode === "missing")
      assert.match(result.reason, /could not find “Add to cart”/i);
    await tab.close();
  }

  if (!agent) {
    for (const prefix of ["#", "#/", "#!/"]) {
      for (const [route, allowed] of [["workspace/notes", true], ["workspace/invite/demo-code", false]]) {
        const url = base + "/verify" + prefix + route;
        await page.goto(url + "?token=private-test-value&view=edit");
        await panel.reload();
        await panel.getByRole("button", { name: "Start recording" }).click();
        if (allowed) {
          await panel.getByRole("button", { name: "Review recording" }).waitFor();
          const start = await worker.evaluate(async () => (await chrome.storage.session.get("draft")).draft.start);
          assert.equal(start, url + "?view=edit");
          await panel.getByRole("button", { name: "Discard" }).click();
          await panel.locator("#record").waitFor();
        } else {
          await panel.getByText("Choose a starting route without credentials or token-like values.").waitFor();
          assert.equal(await worker.evaluate(async () => (await chrome.storage.session.get("draft")).draft), undefined);
        }
      }
    }
    await page.goto(base + "/workspace#workspace/notes?token=fixture-only&view=edit");
    await panel.reload();
    await panel.getByRole("button", { name: "Start recording" }).click();
    await panel.getByRole("button", { name: "Review recording" }).waitFor();
    await page.getByText("Options", { exact: true }).click();
    await page.getByRole("button", { name: "Help" }).click();
    await page.getByText("Filters", { exact: true }).click();
    await page.getByLabel("Note").fill("First note");
    await page.getByLabel("Category").fill("Outer Space");
    await page.getByRole("button", { name: "Open report" }).click();
    await page.waitForURL(url => url.hash.startsWith("#reports/Outer%20Space?"));
    await panel.getByRole("button", { name: "Review recording" }).click();
    await panel.getByLabel("Recording name").fill("Workspace report");
    await panel.getByRole("button", { name: "Save recording" }).click();
    await panel.getByText("Workspace report", { exact: true }).waitFor();
    const task = await worker.evaluate(async () =>
      (await chrome.storage.local.get("recordings")).recordings.find(r => r.name === "Workspace report"));
    assert.equal(task.start, base + "/workspace#workspace/notes?view=edit");
    assert.deepEqual(task.steps.slice(0, 3).map(s => s.check.state.property),
      ["disclosure open", "popover open", "controlled panel visible"]);
    assert.deepEqual(task.steps.map(s => s.action), ["click", "click", "click", "fill", "fill", "click"]);
    assert.equal(task.steps.at(-1).check.hashSegments.at(-1).input, 4);
    const file = await roundTripRecording("Workspace report");
    assert.ok(!file.includes("fixture-only"));
    for (const mode of ["", "wrong", "wrong-query", "redirect"]) {
      const { result, tab } = await run("Workspace report", mode, "workspaceFixture", ["Second\nnote", "Deep Space"]);
      if (!mode) {
        assert.equal(result.outcome, "passed");
        assert.equal(await tab.getByLabel("Note").innerText(), "Second\nnote");
        assert.equal(new URL(tab.url()).hash, "#reports/Deep%20Space?note=Second%0Anote");
      } else {
        assert.equal(result.outcome, "stopped");
        const reasons = { wrong: /fragment differs/, "wrong-query": /address does not contain/, redirect: /starting page redirected/i };
        assert.match(result.reason, reasons[mode]);
        assert.equal(result.verifiedSteps, mode === "redirect" ? 0 : 5);
      }
      await tab.close();
    }

    await page.goto(base + "/thread");
    await panel.reload();
    await panel.getByRole("button", { name: "Start recording" }).click();
    await panel.getByRole("button", { name: "Review recording" }).waitFor();
    await page.getByText("Second note", { exact: true }).click();
    await page.getByText("Full message: Second note").waitFor();
    await panel.getByRole("button", { name: "Review recording" }).click();
    await panel.getByText("The item shows the recorded content").waitFor();
    await panel.getByText("Click row", { exact: true }).waitFor();
    await panel.getByLabel("Recording name").fill("Expand message");
    await panel.getByRole("button", { name: "Save recording" }).click();
    await panel.getByText("Expand message", { exact: true }).waitFor();
    await roundTripRecording("Expand message");
    for (const mode of ["reorder", "duplicate", "no-change"]) {
      const { result, tab } = await run("Expand message", mode, "threadFixture");
      assert.equal(result.outcome, mode === "reorder" ? "passed" : "stopped");
      assert.equal(await tab.locator("main").getAttribute("data-starred"), null);
      assert.ok(!JSON.stringify(result.recording.steps[0].target).includes("Second note"));
      if (mode === "reorder") await tab.getByText("Full message: Second note").waitFor();
      if (mode === "duplicate") assert.match(result.reason, /ambiguous target: 2/i);
      if (mode === "no-change") assert.match(result.reason, /not confirmed/i);
      await tab.close();
    }

    await page.evaluate(() => localStorage.threadFixture = "");
    await page.goto(base + "/thread?stars");
    await panel.reload();
    await panel.getByRole("button", { name: "Start recording" }).click();
    await panel.getByRole("button", { name: "Review recording" }).waitFor();
    await page.locator("article", { hasText: "Second note" }).getByRole("button", { name: "Star" }).click();
    await panel.getByRole("button", { name: "Review recording" }).click();
    await panel.getByLabel("Recording name").fill("Star second note");
    await panel.getByRole("button", { name: "Save recording" }).click();
    await panel.getByText("Star second note", { exact: true }).waitFor();
    for (const mode of ["reorder", "missing"]) {
      const { result, tab } = await run("Star second note", mode, "threadFixture");
      assert.equal(result.outcome, mode === "reorder" ? "passed" : "stopped");
      const starred = tab.locator("article").filter({ has: tab.getByRole("button", { pressed: true }) });
      if (mode === "reorder") assert.match(await starred.innerText(), /Second note/);
      else {
        assert.match(result.reason, /could not find “Star”/i);
        assert.equal(await starred.count(), 0, "the remaining same-named button must not receive the click");
      }
      await tab.close();
    }

    await page.evaluate(() => localStorage.threadFixture = "");
    await page.goto(base + "/thread?icon");
    await panel.reload();
    await panel.getByRole("button", { name: "Start recording" }).click();
    await panel.getByRole("button", { name: "Review recording" }).waitFor();
    await page.locator("article", { hasText: "Second note" }).locator(".preview").click();
    await panel.getByRole("button", { name: "Review recording" }).click();
    await panel.getByLabel("Recording name").fill("Open record by icon");
    await panel.getByRole("button", { name: "Save recording" }).click();
    await panel.getByText("Open record by icon", { exact: true }).waitFor();
    const iconFile = await roundTripRecording("Open record by icon");
    const iconTarget = JSON.parse(iconFile).recording.steps[0].target;
    assert.ok(iconTarget.scope && !iconTarget.name && !iconTarget.id && !iconTarget.testId);
    assert.ok(!JSON.stringify(iconTarget).includes("Second note"));
    const iconRun = await run("Open record by icon", "reorder", "threadFixture");
    assert.equal(iconRun.result.outcome, "passed");
    await iconRun.tab.locator("article").first().getByText("Full message: Second note").waitFor();
    await iconRun.tab.close();

    await page.evaluate(() => localStorage.threadFixture = "duplicate");
    for (const disabledCopy of [false, true]) {
      await page.goto(base + "/thread");
      await panel.reload();
      if (disabledCopy) {
        // Replay can see a disabled lookalike even though it cannot click it.
        await page.locator(".preview").last().evaluate(row => row.setAttribute("aria-disabled", "true"));
      }
      await panel.getByRole("button", { name: "Start recording" }).click();
      await panel.getByRole("button", { name: "Review recording" }).waitFor();
      await page.getByText("Second note", { exact: true }).first().click();
      await panel.getByText(/2 visible clickable items match this click/).waitFor();
      await panel.getByRole("button", { name: "Discard" }).click();
      await panel.locator("#record").waitFor();
    }

    for (const mode of ["", "already"]) {
      await page.evaluate(m => localStorage.threadFixture = m, mode);
      await page.goto(base + "/thread?older");
      await panel.reload();
      await panel.getByRole("button", { name: "Start recording" }).click();
      await panel.getByRole("button", { name: "Review recording" }).waitFor();
      await page.getByRole("button", { name: "Older messages" }).click();
      await page.getByText("Second note", { exact: true }).click();
      await page.getByText("Full message: Second note").waitFor();
      await panel.getByRole("button", { name: "Review recording" }).click();
      const save = panel.getByRole("button", { name: "Save recording" });
      if (mode === "already") {
        await panel.getByText("Save is disabled because step 1 could not be verified.").waitFor();
        assert.equal(await save.isDisabled(), true);
        assert.equal(await panel.locator("#check li.unverified strong").textContent(), "Click Older messages");
        await panel.getByRole("button", { name: "Discard" }).click();
        await panel.locator("#record").waitFor();
      } else {
        await panel.locator("#check li").first().getByText(/becomes available/).waitFor();
        await panel.getByLabel("Recording name").fill("Read older items");
        await save.click();
        await panel.getByText("Read older items", { exact: true }).waitFor();
        for (const replayMode of ["reorder", "already"]) {
          const { result, tab } = await run("Read older items", replayMode, "threadFixture");
          assert.equal(result.outcome, replayMode === "already" ? "stopped" : "passed");
          if (replayMode === "already") {
            assert.equal(result.verifiedSteps, 0);
            assert.match(result.reason, /was available before the action/);
          }
          await tab.close();
        }
      }
    }

    await page.goto(base + "/books");
    await panel.reload();
    await panel.locator("#share").check();
    await panel.getByRole("button", { name: "Start recording" }).click();
    await panel.getByRole("button", { name: "Review recording" }).waitFor();
    await page.getByLabel("Book title").focus();
    await page.getByLabel("In stock").check();
    await panel.waitForFunction(async () => (await chrome.storage.local.getKeys()).some(k => k.startsWith("draft_image_")));
    await page.getByLabel("Book title").focus();
    const testKey = "ghp_fixtureExample123456";
    await page.keyboard.insertText(testKey);
    await page.getByLabel("Format").focus();
    await panel.getByText(/Sensitive value found/).waitFor();
    const { draft } = await worker.evaluate(() => chrome.storage.session.get("draft"));
    assert.deepEqual(draft.steps.map(s => s.action), ["click"], "a key-shaped input cannot become a recorded step");
    assert.ok(!JSON.stringify(draft).includes(testKey));
    await panel.locator("#discard").click();
    await panel.locator("#record").waitFor();
    assert.ok(!(await worker.evaluate(() => chrome.storage.local.getKeys())).some(k => k.startsWith("draft_image_")));
  }
} finally {
  await agent?.client.close();
  await browser?.close();
  server.close();
}
