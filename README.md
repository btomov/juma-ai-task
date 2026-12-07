# Show Me Once

A Chrome extension that records a browser click, shows the effect it observed, and turns the saved recording into an MCP tool. This first milestone supports **one same-page click**. It verifies a change in control state or the appearance of a uniquely identified visible result.

## Try it

Use Node 22 or newer and Chrome 120 or newer.

1. Run `npm ci && npm run build`.
2. Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select `dist/extension`.
3. Run `npm run fixture` and open **http://127.0.0.1:4173/** in Chrome.
4. Click the extension toolbar icon. Select the fixture tab, choose **Start recording**, and click **Reveal** on the page. Choose **Review click** in the panel. The check should read **Revealed becomes visible**.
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
node tests/milestone.mjs --claude --headed
```

The first command installs the test browser. The automated test creates a fresh profile, records through the panel, and uses an MCP SDK client to assert both tool results. The last command runs the same exercise through an installed, signed-in Claude Code using a temporary configuration with one local server. It makes two model requests. The suite cleans up its profile after each run.

## How this slice works

The page script observes the user's trusted click and captures target evidence and the visible landmarks before the page handles it. Review compares that observation with the current page. The panel displays the derived check before saving. Keep the target page on the result until review. The one-click milestone accepts a single observable effect; ambiguity is surfaced during review.

The worker opens a new tab, checks its origin and path, waits briefly for the document and network to settle, resolves a unique target across open shadow roots, moves the pointer, and checks its position again. Chrome's debugger API dispatches the press and release. A capture listener checks which control received the trusted event. The runner then checks the separate page effect and saves the outcome locally. The fixture has no privileged connection to the extension.

Claude launches a stdio MCP server. The extension connects to its loopback WebSocket. The server validates Host and the pinned extension Origin. Local processes under the same OS user are trusted. A saved recording appears as one tool. A verification failure returns a completed tool response with `isError: true`. One server and one run at a time are supported in this slice.

## Current coverage

Use public HTTP(S) pages with a non-sensitive starting path and control labels. The recorder handles a same-page pointer action on a supported control. It does not collect keystrokes or screenshots. Text parameters, multistep recordings, navigation verification, export and the standalone viewer belong to subsequent milestones.
