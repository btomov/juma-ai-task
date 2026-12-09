// Used by test:agent alongside the real book recording in tasks.mjs.
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";

export async function connectClient(dir) {
  const client = new Client({ name: "agent-test", version: "1" });
  const events = new EventEmitter();
  let connected = false;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    connected = true;
    events.emit("changed");
  });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.join(dir, "mcp-server.cjs")],
    }),
  );
  return {
    client,
    get connected() {
      return connected;
    },
    nextChange: () => once(events, "changed", { signal: AbortSignal.timeout(30000) }),
  };
}

export async function checkAgentRuns(client, book, page, browser) {
  const listing = await client.callTool({ name: "list_recordings", arguments: {} });
  assert.deepEqual(JSON.parse(listing.content[0].text), [{ name: book.id, description: book.description }]);
  const { tools } = await client.listTools();
  const tool = tools.find((t) => t.name === book.id);
  assert.ok(tool, "the saved recording must be discoverable");
  assert.equal(tool.description, book.description);
  assert.deepEqual(tool.inputSchema.required, ["book_title"]);
  assert.equal(tool.inputSchema.properties.book_title.type, "string");
  assert.deepEqual(tool.inputSchema.properties.stepDelaySeconds.enum, [0, 0.5, 1, 2, 3]);
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.ok(!JSON.stringify(tool).includes("Solar System"));
  const pages = browser.pages().length;
  for (const args of [
    {},
    { book_title: 123 },
    { unexpected: "ignored" },
    { book_title: "sk-test00000000000000" },
    { book_title: "Mars", stepDelaySeconds: "2" },
    { book_title: "Mars", stepDelaySeconds: -1 },
  ]) {
    const result = await client.callTool({ name: book.id, arguments: args });
    assert.equal(result.isError, true);
    assert.ok(!JSON.stringify(result).includes("sk-test"));
  }
  assert.equal(browser.pages().length, pages, "invalid arguments opened a tab");

  await page.evaluate(() => (localStorage.bookFixture = "unverified"));
  const invoke = (title, options = {}, args = {}) =>
    client.callTool(
      { name: book.id, arguments: { book_title: title, ...args } },
      undefined,
      { timeout: 60000, ...options },
    );
  const opened = browser.waitForEvent("page");
  const first = invoke("Mars");
  const firstTab = await opened;
  await firstTab.getByRole("button", { name: "Search" }).waitFor();

  // Cancel only the queued call while the first call is still verifying.
  const cancel = new AbortController();
  const waiting = invoke("Never launched", {
    signal: cancel.signal,
    onprogress: (event) => {
      if (event.progress === 0) cancel.abort();
    },
  });
  await assert.rejects(waiting, /abort|cancel/i);
  assert.equal(browser.pages().length, pages + 1);

  // The active fixture has already installed its submit handler. Only the
  // next fresh tab sees the new setting.
  await page.evaluate(() => (localStorage.bookFixture = ""));
  const progress = [];
  const verifiedAt = [];
  const second = invoke("Milky Way", {
    onprogress: (event) => {
      progress.push(event.progress);
      if (event.progress > 0) verifiedAt.push(performance.now());
    },
  }, { stepDelaySeconds: 2 });
  const [stopped, passed] = await Promise.all([first, second]);
  assert.equal(stopped.isError, true, JSON.stringify(stopped));
  assert.match(stopped.structuredContent.reason, /did not navigate/i);
  assert.equal(passed.isError, false, JSON.stringify(passed));
  assert.equal(passed.structuredContent.verifiedSteps, book.steps.length);
  assert.deepEqual(progress, [0, ...book.steps.map((_, i) => i + 1)]);
  assert.ok(
    verifiedAt.at(-1) - verifiedAt[0] >= (book.steps.length - 1) * 2000,
    "MCP replay skipped the two-second override",
  );
  assert.ok(
    !JSON.stringify(passed).includes("Milky Way"),
    "withheld input leaked into MCP result",
  );
  assert.equal(browser.pages().length, pages + 2, "a cancelled job ran later");
  const resultPage = browser
    .pages()
    .find((tab) => new URL(tab.url()).searchParams.get("q") === "Milky Way");
  assert.ok(resultPage, "agent argument did not reach the live search");
  await resultPage.close();
  await firstTab.close();
}
