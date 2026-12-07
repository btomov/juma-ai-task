# Show Me Once

Record a task in Chrome, then replay it in a fresh tab with different text inputs. Each action has an observed check. The panel and the in-page Stop button report progress during replay.

## Try a multi-step task

1. Run `npm ci && npm run build`. Load `dist/extension` from `chrome://extensions` in Developer mode, or click **Reload** if the extension is already installed.
2. Run `npm run fixture` and open **http://127.0.0.1:4173/books**. The fixture is a local practice website. The extension also works from ordinary HTTP(S) tabs.
3. In the extension panel, choose the book search tab and **Start recording**. Type **Solar System** in **Book title**, choose **Paperback**, check **In stock**, then click **Search**. Wait for the results heading.
4. Choose **Review recording**. Inspect the checks for all four steps, name the task, and save it. A step without observable evidence prevents saving a runnable task.
5. Choose **Run** next to the saved task. Enter **Milky Way**, then choose **Run task**. Look for the changed title on the results page and the recorded format and checkbox state. The panel reports how many steps ran or where verification stopped.
6. For a real-site exercise, start on a public search homepage such as Wikipedia, enter a public multi-word term, submit with Enter, and review the observed result. The extension contains no site-specific verification rules.

Sharing typed examples is off by default. Turn it on before recording to prefill the run form. On review, uncheck an individual example to withhold it. The saved run retains values only for parameters whose retention was enabled.

## Review and export

Expand **View screenshot** beside a step on the review screen or in Run activity. The outline shows the target at capture time. Choose **Export** beside a saved recording for a single `.recording.json` file. In **Run activity**, choose a saved run and **Export run** for a `.run.json` file. Agent and panel runs appear in the same list. A new run keeps its step definitions even if you later delete the recording.

Each file identifies its format (`show-me-once`), schema version (`1`) and kind. Recording steps include their target, verification check and any retained example. A run file includes the recording definition, permitted run inputs keyed by step index, and each step’s outcome. Screenshots carry an embedded WebP, CSS viewport dimensions and optional target bounds `[x, y, width, height]`. Unavailable images carry a reason. Older recordings export with their original step data. The standalone viewer is a later milestone.

During recording the extension samples the selected tab and pairs an action with a frame using the document, viewport, target identity and bounds. During replay it captures the resolved target directly. A missing or ambiguous target can have a page image without an outline. Capture failures leave the action and its verification intact.

Images are checked before and after capture. Fields and media are covered before compression. Once an unshared input has been entered, subsequent captures also cover rendered text so partial and reformatted echoes stay private. Credential fields, recognizable secret text and content the scanner cannot inspect can cause a whole image to be withheld. Unchecking **Keep example value** at Save drops images from that fill step onward. Use public pages for samples. Arbitrary confidential prose without a recognizable field, label or value pattern cannot be reliably classified.

Only sanitized images enter extension storage. Drafts use session storage. Saved images use local storage with the `unlimitedStorage` permission, and MCP results contain only run summaries. Capture uses the selected tab’s debugger connection, which also works when another tab is in front. [Chrome debugger API](https://developer.chrome.com/docs/extensions/reference/api/debugger) · [Chrome storage API](https://developer.chrome.com/docs/extensions/reference/api/storage)

## Call a recording from an agent

Use Node 22+ and Chrome 120+. After building, reload the unpacked extension and confirm **v0.4.0** in the panel. Keep Chrome open. Existing multi-step recordings acquire tool parameters automatically.

**Claude Code.** From this repository, register the server once:

```sh
claude mcp add --transport stdio show-me-once -- "$(command -v node)" "$PWD/dist/mcp-server.cjs"
```

If you already registered this path, restart the Claude session to pick up the rebuilt server. [Claude Code MCP setup](https://code.claude.com/docs/en/mcp)

**Claude Desktop.** In Settings → Developer → Edit Config, merge the `show-me-once` entry below into `mcpServers`. Use the absolute paths from `command -v node` and `pwd`, then restart Desktop. [Local server setup](https://modelcontextprotocol.io/docs/develop/connect-local-servers)

```json
{
  "mcpServers": {
    "show-me-once": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/show-me-once/dist/mcp-server.cjs"]
    }
  }
}
```

Save the bookstore workflow above as **Find a book**. In either client, ask **“Use my Find a book recording to search for Milky Way.”** The recording appears as one tool with a required string parameter, `book_title`. Chrome opens a fresh tab, types the supplied title, and verifies the steps. You can watch and stop the run from the panel or the page.

Every fill step has its own required parameter. Labels determine the names; repeated labels receive suffixes such as `book_title_2`. You can write the tool description at Save. The catalog contains no example values. Saving or deleting a recording sends a tool-list change notification. With Chrome closed, discovery returns an empty list after a two-second grace period. Connecting the extension refreshes the list. Opening the panel prompts an immediate connection attempt if the extension has been asleep.

A tool result includes the run ID, outcome, verified and total step counts, verification reason, and the final origin when available on success. A stopped replay returns `isError: true`; malformed or sensitive arguments are rejected before a tab opens. Clients that request progress receive verified-step counts. Two stdio clients can connect at once. Runs execute in arrival order, and cancelling a queued request or disconnecting its client removes it from the queue. The five-minute server deadline includes time spent waiting.

## Reproduce the acceptance test

```sh
npx playwright install chromium
npm test
npm run test:tasks
npm run test:agent
node tests/milestone.mjs --claude --headed
```

The one-click suite verifies trusted input and a deliberately stopped run. The task suite exercises changed input, redraws, duplicate targets, and reordered cards. The agent suite uses one SDK client to check discovery with Chrome closed, notifications on connection, Save and Delete, invalid arguments, queued cancellation, and parallel calls with different outcomes. The test suites build their own extension and server in `dist/test` on loopback port 39273 so you can leave your regular browser and MCP sessions open. For a visible test run, use `node tests/tasks.mjs --mcp --headed`. The final command runs the original one-click exercise through a signed-in Claude Code and makes two model requests.

## How replay works

The page script collects text entry as a parameter, native selections as fixed choices, and clicks or Enter as actions. At the next action or review it compares the observed before and after state. Supported evidence includes control state, a newly visible result, a list or table update, availability of the next control, and same-tab navigation. For a destination it records the origin, route shape, structural landmarks, and demonstrated relationships to typed inputs in the path, query, heading, or title.

The worker resolves the current control using its role, label, identifying attributes and enclosing item. It waits for the page to settle, checks hit-testing, and dispatches browser input with the Chrome debugger. Text is typed key by key with US-layout key codes, so punctuation such as `Dr. Who (2nd ed.)` arrives as characters rather than arrow or delete keys. A failed check ends the run before subsequent actions, with a reason that names what was missing.

The extension connects to local stdio MCP servers on loopback ports 39271 and 39272. Each server validates Host and the pinned extension Origin. The server maps named parameters to fill steps. The worker serializes browser access and uses the same runner and Stop control as a manual run.

## Coverage

Use a public starting URL without credentials. Query parameters that look like credentials are dropped from it, and so is a fragment that is not a client-side route. Record normal same-tab controls, ARIA options and menu items, styled checkboxes whose input is hidden behind a label, and open shadow roots. Clicks on plain text or empty space are ignored; a click on a custom widget that is not a standard control is explained. Native dropdown replay uses focused keyboard type-ahead and checks the selected value. For sensitive fields, unsupported clicks or missing verification evidence, the panel explains where the task stopped. Cross-origin frames, new-tab workflows, file uploads, drag-and-drop and canvas controls are outside this milestone.
