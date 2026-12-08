# Show Me Once

Record a task in Chrome, then replay it in a fresh tab with different text inputs. Each action has an observed check. The panel and the in-page Stop button report progress during replay.

## Try a multi-step task

1. Run `npm ci && npm run build`. Load `dist/extension` from `chrome://extensions` in Developer mode, or click **Reload** if the extension is already installed.
2. Run `npm run fixture` and open **http://127.0.0.1:4173/books**. The fixture is a local practice website. The extension also works from ordinary HTTP(S) tabs.
3. In the extension panel, choose the book search tab and **Start recording**. Type **Solar System** in **Book title**, choose **Paperback**, check **In stock**, then click **Search**. Wait for the results heading.
4. Choose **Review recording**. Inspect the checks for all four steps, name the task, and save it. A step without observable evidence prevents saving a runnable task.
5. Choose **Run** next to the saved task. Enter **Milky Way**, then choose **Run task**. Look for the changed title on the results page and the recorded format and checkbox state. The panel reports how many steps ran or where verification stopped.
6. For a real-site exercise, start on a public search homepage such as Wikipedia, enter a public multi-word term, submit with Enter, and review the observed result. The extension contains no site-specific verification rules.

Sharing typed examples is off by default. Turn it on before recording to prefill the run form. On review, unchecking a shared example also drops images from its fill step onward, since those frames may contain the value. The saved run retains values only for parameters whose retention was enabled.

## Import, review and export

In the extension Library, choose **Import files** and select one or more exported JSON files. A recording becomes runnable and available to connected MCP clients. A run restores its timeline and screenshots in **Run activity**. Use **Saved run** to inspect earlier runs. Existing IDs keep their local copy.

Choose **Export** beside a recording in the Library. The recording file contains the steps, highlighted screenshots from the demonstration, checks and permitted example inputs. It opens directly in the offline viewer before the first replay. After a run, expand **View screenshot** in Run activity and click the image to inspect it in a full tab. The offline viewer also expands screenshots. Switch from **Fit to window** to **100%** or **200%** for detail. Choose a saved run and **Export run** to include the permitted inputs actually used, screenshots, outcomes and stop reason. Chrome retains the newest 20 runs and removes older runs and their images. Export a run to keep it independently of the extension.

After `npm run build`, open `dist/viewer/index.html` in a browser. Use **Open export**, drop a JSON file onto the page, or choose a sample. The viewer starts stopped runs at the failed step and labels subsequent steps **Not run**. All files and bundled samples open offline. For static hosting, deploy the three files in `dist/viewer/` together.

The samples were exported from live websites. [Bookshop recording](viewer/samples/bookshop.recording.json) · [Passed Wikipedia run](viewer/samples/wikipedia-passed.run.json) · [Stopped Wikipedia run](viewer/samples/wikipedia-stopped.run.json)

The version 1 JSON envelope identifies the format as `show-me-once` and the kind as `recording` or `run`. A run keeps its source definition even after the recording is deleted. A screenshot contains an embedded WebP, CSS viewport dimensions and optional target bounds `[x, y, width, height]`. Unavailable images carry a reason. Earlier text-only recordings still open and replay.

Recording attaches the Chrome debugger to the selected tab until Review or Discard. The content script measures the actual control and masks, then briefly pauses inside its own event handler while the worker captures that viewport. The same trusted event continues after capture, including clicks and Enter that navigate away. A fill normally uses the frame at the start of editing. If the geometry changes, the step stores the reason the image was withheld. Draft images are masked before local storage and cleaned up on save or discard. Chrome displays its debugging banner while attached. [Chrome debugger API](https://developer.chrome.com/docs/extensions/reference/api/debugger)

Replay captures in its own tab with the progress overlay hidden. Both recording and replay check the document, scroll position, viewport, masks and target bounds around capture. The extension masks embedded browsing surfaces and any text field holding something other than a shared run value, such as autofill, at full resolution before scaling. Empty fields, fields showing a shared value, and selects stay visible. The recorder and runner use excluded values in memory to locate and mask matching text on each page, including matches split across styled elements. It also covers canvas and video surfaces when there are excluded values. A visible password field, recognizable credential, or matching CSS-generated text that cannot be located precisely withholds that frame. Known key formats and long token-like strings are rejected as inputs even in ordinary text fields. Use public pages for shared samples. Arbitrary secrets have no universal signature, and the scanner does not read text baked into images or recognize every transformation of a value. Only sanitized images enter extension storage. MCP tools return run summaries.

## Call a recording from an agent

Use Node 22+ and Chrome 120+. After building, reload the unpacked extension and confirm **v0.4.7** in the panel. Keep Chrome open. Existing multi-step recordings acquire tool parameters automatically.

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
