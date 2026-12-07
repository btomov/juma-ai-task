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

## Try the original one-click MCP workflow

Use Node 22 or newer and Chrome 120 or newer.

1. Run `npm ci && npm run build`.
2. Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select `dist/extension`.
3. Run `npm run fixture` and open **http://127.0.0.1:4173/** in Chrome.
4. Click the extension toolbar icon. Select the fixture tab, choose **Start recording**, and click **Reveal** on the page. Choose **Review recording** in the panel. The check should read **Revealed becomes visible**.
5. Name the recording **Reveal result** and save. **Run** replays it in a fresh tab. The panel and the in-page indicator both have a Stop button.
6. From the repository directory, add one Claude Code server entry:
   ```sh
   claude mcp add --transport stdio show-me-once -- "$(command -v node)" "$PWD/dist/mcp-server.cjs"
   ```
   In Claude Code, ask it to run the saved **Reveal result** tool. Keep Chrome open with the extension enabled.
7. In the fixture, check **Disable response in fresh tabs**, then ask Claude to run the same tool again. This preference persists on the fixture origin. The result should report that the click reached Reveal and the expected result did not appear within ten seconds.

## Reproduce the acceptance test

```sh
npx playwright install chromium
npm test
npm run test:tasks
node tests/milestone.mjs --claude --headed
```

The first command installs the test browser. The automated test creates a fresh profile, records through the panel, and uses an MCP SDK client to assert both tool results. The task suite exercises changed input after a redraw, duplicate targets, and a submit with no observed effect. The last command runs the same exercise through an installed, signed-in Claude Code using a temporary configuration with one local server. It makes two model requests. The suite cleans up its profile after each run.

## How replay works

The page script collects text entry as a parameter, native selections as fixed choices, and clicks or Enter as actions. At the next action or review it compares the observed before and after state. Supported evidence includes control state, a newly visible result, a list or table update, availability of the next control, and same-tab navigation. For a destination it records the origin, route shape, structural landmarks, and demonstrated relationships to typed inputs in the path, query, heading, or title.

The worker resolves the current control using its role, label, identifying attributes and enclosing item. It waits for the page to settle, checks hit-testing, and dispatches browser input with the Chrome debugger. A failed check ends the run before subsequent actions. Existing one-click recordings remain readable.

The local stdio MCP server connects to the extension over a loopback WebSocket and validates Host and the pinned extension Origin. Recordings requiring input currently run from the panel. Parameterized MCP tools, screenshots, exports and the standalone viewer belong to later milestones.

## Coverage

Use a public starting URL without credentials, a query string, or a fragment. Record normal same-tab controls and open shadow roots. Native dropdown replay uses focused keyboard type-ahead and checks the selected value. For sensitive fields, unsupported clicks or missing verification evidence, the panel explains where the task stopped. Cross-origin frames, new-tab workflows, file uploads, drag-and-drop and canvas controls are outside this milestone.
