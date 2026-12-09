# Show Me Once

Record a task in Chrome, then replay it in a fresh tab with different text inputs. Each action has an observed check. The panel and the in-page Stop button report progress during replay.

## Install from the zip

Requires Chrome 130+. To use agent tools, also install Node.js 22+ and Claude Code or Claude Desktop.

1. Download [Show Me Once v0.4.19](https://github.com/btomov/juma-ai-task/releases/download/v0.4.19/show-me-once-0.4.19.zip), extract it into a permanent folder, and open `chrome://extensions`. Enable **Developer mode**, choose **Load unpacked**, and select the extracted `extension` folder.
2. For Claude Code, open a terminal in the extracted folder and run the following command on macOS or Linux. Restart Claude, keep Chrome open, and open the extension panel to connect.

```sh
claude mcp add --scope user --transport stdio show-me-once -- "$(command -v node)" "$PWD/mcp-server.cjs"
```

For Claude Desktop, use the configuration under **Call a recording from an agent**, pointing its `args` to the extracted `mcp-server.cjs`. On Windows, use the absolute path to `node.exe` and the extracted server file in the MCP entry. This archive includes the compiled extension and bundled MCP server. Installation requires no npm commands.

The [timeline viewer](https://btomov.github.io/juma-ai-task/) opens exported files directly. The repository provides the source code and full commit history.

## Record and replay your first task

1. If you installed from the zip, open its extension panel and continue with step 2. To build from source with Node.js 22+ installed, run `npm ci && npm run build` from the repository root. In Chrome 130+, open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select `dist/extension`.
2. Open the site you want to test. For a walkthrough that follows the [sample run](viewer/samples/wikipedia-passed.run.json), start on the [English Wikipedia main page](https://en.wikipedia.org/wiki/Main_Page).
3. Open the extension panel, select that tab, and choose **Start recording**. On Wikipedia, type **Solar System** in the search field and press **Enter**. Once the article opens, click **View history**.
4. Choose **Review recording**, inspect the check for each step, and save it as **Wikipedia search**.
5. In the Library, choose **Run**, enter **Milky Way** as the new search term, and choose **Run task**. Watch the extension open a fresh tab, search for the new article, and open its history. The panel shows which steps passed or where the run stopped.

Sharing typed examples is off by default. Turn it on before recording to prefill the run form. On review, unchecking a shared example also drops images from its fill step onward, since those frames may contain the value. The saved run retains values only for parameters whose retention was enabled.

## Import, review and export

In the extension Library, choose **Import files** and select one or more exported JSON files. A recording becomes runnable and available to connected MCP clients. A run restores its timeline and screenshots in **Run activity**. Use **Saved run** to inspect earlier runs. Existing IDs keep their local copy.

Choose **Export** beside a recording in the Library. The recording file contains the steps, highlighted screenshots from the demonstration, checks and permitted example inputs. It opens directly in the offline viewer before the first replay. After a run, expand **View screenshot** in Run activity and click the image to inspect it in a full tab. The offline viewer also expands screenshots. Switch from **Fit to window** to **100%** or **200%** for detail. Choose a saved run and **Export run** to include the permitted inputs actually used, screenshots, outcomes and stop reason. Chrome retains the newest 20 runs and removes older runs and their images. Export a run to keep it independently of the extension.

[Open the timeline viewer on GitHub Pages](https://btomov.github.io/juma-ai-task/). Choose a sample, drop an exported JSON file onto the page, or select **Open export**. The viewer opens stopped runs at the failed step and labels subsequent steps **Not run**. For offline use, run `npm run build` and open `dist/viewer/index.html` in a browser.

The samples were exported from live websites. [Bookshop recording](viewer/samples/bookshop.recording.json) · [Passed Wikipedia run](viewer/samples/wikipedia-passed.run.json) · [Stopped Wikipedia run](viewer/samples/wikipedia-stopped.run.json)

The version 1 JSON envelope identifies the format as `show-me-once` and the kind as `recording` or `run`. A run keeps its source definition even after the recording is deleted. A screenshot contains an embedded WebP, CSS viewport dimensions and optional target bounds `[x, y, width, height]`. Unavailable images carry a reason.

## Screenshots and privacy

- **When.** Recording attaches the Chrome debugger to the selected tab until Review or Discard, so Chrome shows its debugging banner. Before each action the content script pauses inside its own event handler while the worker captures the viewport. The same trusted event then continues, including clicks and Enter that navigate away. A fill uses the frame from the start of editing. Replay captures in its own tab with the progress overlay hidden. [Chrome debugger API](https://developer.chrome.com/docs/extensions/reference/api/debugger)
- **Masking.** Masks are drawn at full resolution before scaling, and only masked images are stored; draft images are deleted on save or discard. Masks cover embedded frames, any text field holding something other than a shared value (such as autofill), and visible text matching an excluded value, even when it is split across styled elements. Canvas and video are covered when there are excluded values. Empty fields, fields showing a shared value, and selects stay visible.
- **Withheld frames.** A frame is dropped, and the step keeps the reason, if the document, scroll position, viewport, masks or target move during capture, or if it shows a password field, a recognizable credential, or CSS-generated text matching an excluded value.
- **Inputs.** Known key formats and long token-like strings are rejected as inputs, even in ordinary text fields. MCP tools return run summaries only.
- **Limits.** Arbitrary secrets have no universal signature, and the scanner does not read text inside images or recognize every transformation of a value. Use public pages for shared samples.

## Call a recording from an agent

Use Node 22+ and Chrome 130+. After installing or building, reload the unpacked extension and check that the panel shows the version in `extension/manifest.json`. Keep Chrome open.

**Claude Code.** Run this once from the repository root. User scope makes the server available when you start Claude from your home folder or another project.

```sh
claude mcp add --scope user --transport stdio show-me-once -- "$(command -v node)" "$PWD/dist/mcp-server.cjs"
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

In Claude, ask **“Run my Wikipedia search recording with Milky Way as the search term.”** If you recorded a workflow on another site, use the name you gave it and supply its inputs. You can watch the run in Chrome and stop it from the panel or the page.

The Library’s **Pause between steps** sets the default for manual and MCP runs (initially one second). Ask Claude to “wait 2 seconds between steps” to override it for one run. Each recording tool accepts an optional numeric `stepDelaySeconds` of 0, 0.5, 1, 2, or 3. Reload the extension and reconnect the server in Claude’s `/mcp` menu after updating to pick up the new tool schema.

Every fill step has its own required parameter. Labels determine the names; repeated labels receive suffixes such as `search_wikipedia_2`. You can write the tool description at Save. The catalog contains no example values. Saving or deleting a recording sends a tool-list change notification. A fresh MCP session immediately exposes `list_recordings`. If a recording is missing at startup, this tool waits up to 35 seconds for the browser to connect and returns the live recording names and descriptions. Opening the extension panel triggers an immediate connection attempt.

A tool result includes the run ID, outcome, verified and total step counts, verification reason, and the final origin when available on success. A stopped replay returns `isError: true`; malformed or sensitive arguments are rejected before a tab opens. Clients that request progress receive verified-step counts. Two stdio clients can connect at once. Runs execute in arrival order, and cancelling a queued request or disconnecting its client removes it from the queue. The five-minute server deadline includes time spent waiting.

## Run the automated tests

The suites start their own local test site so they can reproduce redraws, duplicate controls, and failed clicks.

```sh
npx playwright install chromium
npm test
npm run test:tasks
npm run test:agent
node tests/acceptance.mjs --claude --headed
```

The one-click suite verifies trusted input, a deliberately stopped run, export and import round trips, screenshot masking and run-history cleanup. The task suite replays through a loading redraw, replacement of a field mid-typing, and a Search button that moves on hover. It also checks that reordering duplicate “Add to cart” buttons still selects the recorded book, and that a missing or persistently ambiguous target stops the run. The agent suite uses one SDK client to check discovery with Chrome closed, notifications on connection, Save and Delete, invalid arguments, queued cancellation, and parallel calls with different outcomes. The test suites build their own extension and server in `dist/test` on loopback port 39273 so you can leave your regular browser and MCP sessions open. For a visible test run, use `node tests/tasks.mjs --mcp --headed`. The final command runs the original one-click exercise through a signed-in Claude Code and makes two model requests.

## How replay works

The page script collects text entry as a parameter, native selections as fixed choices, and clicks or Enter as actions. At the next action or review it compares the observed before and after state. Supported evidence includes control state, a newly visible result, a list or table update, availability of the next control, and same-tab navigation. For a destination it records the origin, route shape, structural landmarks, and demonstrated relationships to typed inputs in the path, query, heading, or title.

The worker resolves the current control using its role, label, identifying attributes and enclosing item. It waits for the page to settle, checks hit-testing, and dispatches browser input with the Chrome debugger. Text is typed key by key with US-layout key codes, so punctuation such as `Dr. Who (2nd ed.)` arrives as characters rather than arrow or delete keys. A failed check ends the run before subsequent actions, with a reason that names what was missing.

The extension connects to local stdio MCP servers on loopback ports 39271 and 39272. Each server validates Host and the pinned extension Origin. The server maps named parameters to fill steps. The worker serializes browser access and uses the same runner and Stop control as a manual run.

## Coverage

The recorder handles same-tab links and buttons, native selects, ARIA options and menu items, and styled checkboxes with a clickable label. It follows controls into open shadow roots. Textareas and editable HTML regions can take multiline inputs from the panel or an agent.

Clickable rows can be recorded when the site marks them as expandable, sets a click handler attribute, or gives the row a pointer cursor. Keyboard-focusable widgets can also identify themselves by their ARIA controls or state. Replay checks for a unique target and an observed outcome. For example, a disclosure must open, a popover must appear, or the panel named by a toggle must become visible. When several click targets share a label, the recorder can distinguish them by their preview, an enclosing row identifier, or the text of that row. The recording stores those values as hashes.

Use a public starting URL without credentials. For apps that navigate inside a URL fragment such as `#/reports` or `#workspace/notes`, replay checks the recorded route and any demonstrated link between an input and the fragment's path or query. The extension strips credential-like query parameters from the starting URL and drops ordinary anchor fragments.

Native dropdown replay uses focused keyboard type-ahead and checks the selected value. For sensitive fields, unsupported clicks or missing verification evidence, the panel explains where the task stopped. Cross-origin frames, new-tab workflows, file uploads, drag-and-drop and canvas controls are out of scope.
