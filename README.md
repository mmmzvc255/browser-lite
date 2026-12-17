# Browser Lite

Browser Lite is a local Codex plugin for Windows. [Version 2.8.0](https://github.com/mmmzvc255/browser-lite/tree/v2.8.0) lets you inspect images, canvas elements, inline SVGs, CSS backgrounds, and accessible PDF pages in Chrome, Edge, Yandex Browser, and Firefox.

[Version history](VERSIONS.md) · [User guide](docs/USAGE.md) · [Roadmap](ROADMAP-2.x.md) · [Token usage](TOKENS.md) · [Release process](RELEASING.md)

## View images and PDFs

Use `extract figures` to list images and their captions. Select an image by ID to view it in full or specify a rectangular area with `crop=x,y,w,h`. For PDFs, include `page=N` and add `crop` if you need only part of the page. PDF rendering requires the Poppler utilities `pdfinfo` and `pdftoppm` on your computer. Standard page reads return text only.

[Command examples](docs/USAGE.md) · [Tests with two page layouts](TESTING.md) · [Roadmap for 2.7 and 2.8](ROADMAP-2.7.md)

## Browsers and profiles

Run `bg connections` to list connected profiles. Match the profile code to the one in the Browser Lite panel, then use the short connection ID in your command, for example `bg @1a2b3c4d tabs`. If only one profile is connected, you can still use `bg tabs`. Run `bg stop` to stop all connections.

We tested Chrome 158, Edge 159, Yandex Browser 26.11, and Firefox 153 in separate browser profiles on Windows. For Yandex Browser, use the `dist/Yandex` package and register the bridge under Chrome's registry key. Manage access on the extension's settings page. We tested Firefox with a temporary add-on installation. If you're upgrading from 2.5, rebuild the bridge.

[Installation instructions and compatibility results](docs/BROWSERS.md)

## Features

- Save web addresses locally from the panel and open only the pages that aren't already open.
- Run a read-only workflow across multiple tabs, see which results are missing, and retry failed reads on request.
- Review results alongside their sources and export selected columns to CSV from the panel.
- Find recently opened tabs by the tab that opened them and the expected destination site.
- Return to the previous tab or window on request within two minutes.
- Search 2–10 selected tabs and see the match count and a short excerpt for each tab.
- Compare successive reads of the same passage to see changes, including deleted and reordered lines.
- Select table columns by header or number. Compare up to five fields across 2–10 tabs in one request.
- Search for text and see the surrounding paragraphs and source. Highlight a selected match for five seconds on request. See the [user guide](docs/USAGE.md) for commands.
- Find and read tabs in the background. Browser Lite activates a tab or brings a window to the foreground only when explicitly requested.
- Compare pages, extract tables and links, fill in forms, and track downloads.
- Limit access to specific tabs and set a time limit. Press **Alt + Shift + L** to open the panel.
- Review recent activity and save workflow templates. Use `bg stop` to disable browser control.

## Repository layout

| Directory | Contents |
| --- | --- |
| `browser-lite/` | Codex plugin, MCP server, instructions, and source code for the extension popup helper |
| `Chrome/` | Manifest V3 extension and checksums for the local release |
| `bridge/` | Windows Native Messaging bridge source code and a sample configuration |
| `.agents/plugins/` | Local plugin marketplace definition |
| `tests/` | Tests for commands, permissions, browser integration, updates, and token usage |
| `history/` | Partial snapshots of early versions. The plugin does not load these files. |

## Build from source

You'll need 64-bit Windows, .NET Framework 4.x with the C# compiler, Node.js 24, and Playwright Core. We tested with Playwright Core 1.62.1. Review the source before running the build. Run the following commands from the repository root. Skip the first command if your Node.js installation already includes Playwright Core.

~~~powershell
npm install --no-save --no-package-lock playwright-core@1.62.1
.\build-windows.ps1
node release.cjs
node build-browsers.cjs
~~~

The PowerShell script builds the bridge and popup helper, then writes the local path to the bridge executable into `bridge/host.json`. Git ignores the executables and generated configuration. The `node release.cjs` command recalculates the release checksums. Preserve the original line endings in the extension files.

To use Browser Lite in Chrome, load the unpacked extension from `Chrome/`, register the `local.browser_lite` host using `bridge/host.json`, and add the repository root as a local Codex marketplace. The build does not register the host. If you already have a working installation, avoid registering a second bridge under the same name. Publishing to GitHub does not update the extension folder on your computer.

## Run the tests

The browser tests use temporary profiles and require the Chromium build that matches your Playwright version. If you store the browser binaries outside the default location, set `PLAYWRIGHT_BROWSERS_PATH`.

~~~powershell
node --test --test-concurrency=1 "tests/*.test.cjs"
~~~

To measure token usage, you'll also need Python and tiktoken. See [Token usage](TOKENS.md) for instructions.

## Check out a previous version

Use a separate clone to switch versions.

~~~powershell
git tag --list
git switch --detach v1.9.1
~~~

Run `git switch main` to return to the main branch. Archived snapshots may use different protocol formats or permissions and may not work with your current version of Chrome.
