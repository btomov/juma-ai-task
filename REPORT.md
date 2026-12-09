# ShowMeOnce Report

There were several complex parts of the project.

## Passwords and credentials

The first was how we handle passwords/credentials overall. At first, the security was overtightened and all inputs were censored. At a later iteration I decided to make it so only inputs we specifically don’t want to save are censored, whereas ones we DO want to keep can stay as they are. I also took a specific decision regarding password fields, to avoid capturing them entirely, for security reasons. This can, of course, be easily reversed in a real project.

## Complex interactions

Another difficult part was how we handle complex interactions, like expanding emails in gmail. Since there was no clear label to use and elements would jump around on the page, it wasn’t as straight forward as navigating wikipedia articles. This was solved in several ways to produce the best results:

- **Finding the row** — Sometimes a whole row can act as a button, but clicking in different places can mean different things. The recorder identifies who owns the click and saves the details as hashes.
- **Handling movement** — On replay, the extension looks for the row again in the current page. If, for the gmail example, second message has moved to another position, it can still find it. If two rows/buttons etc match equally well, the run stops.
- **Checking the result** — A click can reach the right element and still do nothing. The recorder learns an observable change from the original action and checks for it before moving on.

## Claude MCP integration

The Claude MCP was another thing to tackle - Even while preparing the final video, I’d run into different issues. For example, at first the server was registered for the repo folder. Starting Claude from `~` gave me a session without the MCP registration. User-scope setup fixed that, however even the correct registration, a fresh Claude session would ask for tools before Edge has sent its recording. This resulted in Claude seeing an empty list. The fix for that was that the server now exposes `list_recordings` immediately. It can live in the browser and return the live tool names.

## Development and hosting

In general terms about the extension, I decided to build it in milestones, each milestone corresponding to a specific version, to make it easier to track updates. The viewer app is hosted on Github Pages, which made sense since the whole repo lives there anyway.

For the real click vs script click, websites nowadays can check for event.isTrusted. Calling .click() or dispatching a JS event creates an untrusted click. The way I solved this was by using Chrome's debugger API to move the pointer and send actual mouse press and release commands, leading to Chrome generating trusted input events.

## AI tools

The overall planning and implementation was split between 2 models (and myself) - Astra 6.2 on High for the initial planning and most of the implementation (took 2 additional limit resets), and Claude Opus 5.5 (unfortunately I don't have the Fable plan for my personal use) on very high/max for additional planning where Astra missed stuff, code review and small corrections.
