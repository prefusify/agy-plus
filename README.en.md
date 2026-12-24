# agy-plus

**Native UX enhancements and hidden feature toggles for the Antigravity desktop app** — embeds an **AGY Plus** page inside Antigravity's own Settings window for **Estimated Turn Costs**, **Chinese UI**, **Chinese Conversation Titles**, **prompt trimming**, and curated experimental flags.

[中文](README.md) · [Changelog (中文)](CHANGELOG.md)

![The AGY Plus page in Antigravity Settings](assets/settings-en.png)

- **No app bundle modification**: Uses native environment variables supported by Antigravity's language server. Code signing stays intact and nothing needs re-patching after app updates.
- **No root certificates or HTTPS MITM**: Connects cleanly through local endpoint overrides without intercepting system-wide HTTPS traffic.
- **Runs locally with zero dependencies**: Binds strictly to `127.0.0.1`. It sends only two kinds of outside requests: the optional "Estimated costs" feature periodically fetches the public price list from `models.dev`, and "Check for updates" reads the newest version number from GitHub once a day (you can turn it off in Settings). Neither carries any of your data.
- **Leaves the `agy` CLI untouched**: Identifies traffic by `User-Agent` so only desktop app requests are enhanced while CLI traffic passes through unchanged.

Supports macOS and Windows (Windows 10 1809+, 64-bit), tested on Antigravity 2.43.1.

> [!NOTE]
> Experimental features are unreleased and may be unstable or stop working after client updates. Overriding server-supplied configuration may not comply with Google's Terms of Service — use at your own risk. This project is not affiliated with Google.

---

## Features

### 1. Core UX Enhancements

Supplies everyday quality-of-life components omitted from public builds:

![Estimated turn costs from the $ button under a reply](assets/features-en.png)

| Feature | Description |
| --- | --- |
| **Estimated costs** | Calculates estimated turn and subagent costs (otherwise always `$0.0000`) from public Vertex AI list prices on `models.dev` (estimates only, not a bill). |
| **Built-in interface languages** | Turns on the interface translations that come with Antigravity 2.42 and later but are off by default (Simplified Chinese among them); they follow the system language, or pick one under Appearance → Language. Turn on Chinese interface as well to fill in words not translated yet. |
| **Progress notes while working** | Adds a rule to the system prompt: the agent says what it is about to do, then adds a sentence or two when it finds something, changes direction, gets blocked or finishes a stage, instead of staying silent until the end. |
| **Language of the agent's replies** | Adds `Response Language` to the `General` settings page; the agent then always replies in the language you pick, while code, identifiers and commands stay as they are. |
| **Chinese interface** | Translates buttons, menus, context menus, OS notifications, and settings pages into Simplified Chinese without touching chat messages, code blocks, terminal output, or file/model names. |
| **Chinese conversation titles** | Rewrites the title-generation language instruction in transit so new conversations get Simplified Chinese titles (no restart needed). |

### 2. Prompt Trimming & Builtin Skills

Trim verbose system prompt sections and disable unused builtin skills to save context tokens:

| Feature | Description |
| --- | --- |
| **Compact guidelines template** | Removes redundant rules (such as bypassing permission checks/sandboxes and solving CAPTCHAs) from the system prompt guidelines section. |
| **No plugin suggestions from the agent** | Removes the featured plugins list and plugin search tool from the system prompt so the agent stops recommending plugins. |
| **No slash command suggestions from the agent** | Removes the prompt section that tells the agent to recommend slash commands; the commands themselves continue to work normally. |
| **Builtin skills toggles** | Disable individual skill folders under `~/.gemini/antigravity/builtin/skills` (such as `antigravity_guide`) from the bottom of the settings page; turning off the master switch or uninstalling restores them automatically from backup. |

### 3. Curated Hidden Features

Curated experiment flags organized by category on the AGY Plus settings page:

| Section | Feature | What it does |
| --- | --- | --- |
| **Interface** | Developer settings page | Adds a `Developer` page to Settings for overriding client-side UI flags |
| | Sidebar inbox mode | Adds Inbox Mode to the Customize Sidebar menu: conversations are split into Inbox and Resolved, and idle ones can be resolved automatically after a set time |
| | Background tasks | Adds a `Running` page to Settings listing active background tasks and terminals |
| | Unified search | The search button at the top left opens one search panel for conversations, files, projects, commands and settings |
| | Markdown artifact width | Adds a `Chat Layout` option to make Markdown artifacts wider or full-width |
| | Open with another app | Lets you open the currently viewed file in an external application |
| | Connectors in the input box | Adds a connectors entry to the `Add context` menu of the input box on the home page |
| | Import sign-ins from Chrome | Copies a site's cookies from Chrome into the built-in browser, from `Cookies by Site` on the `Browser` settings page or from the address bar of the built-in browser, so you need not sign in again |
| | New dictation | Lets you restrict voice dictation to selected languages |
| **Conversations** | Conversation groups | Lets you organize conversations into custom user-created groups |
| | Keep unsent drafts | Preserves unsent text in the input box across app restarts |
| | Send videos with the message | An mp4, webm or mov video (up to 20 MB) that you drop into the input box goes to Gemini with its sound; the client otherwise treats videos as unknown files, leaves them out and only gives the agent a path |
| | Reorder queued messages | When two or more messages wait while the agent works, drag them or press `Alt+↑/↓` to change their order |
| | Telemetry switch per conversation | Adds a per-conversation toggle to disable telemetry |
| **Agents** | Memory across conversations | The agent notes your preferences and project facts on its own (Markdown files under `~/.gemini/antigravity/memory`) and brings them into new conversations; turn it off or manage it on the `General` settings page |
| | Import from other coding agents | A home page prompt and an `Import` settings page bring rules, skills, MCP servers and the local chats of the last 30 days from Claude Code, OpenAI Codex and Cursor into Antigravity |
| | Teamwork subagents not forced to Flash | Prevents `/teamwork` subagents from being forced onto Flash so they can match the main model |
| | GitHub permissions per project | Lets you configure a GitHub token and scope allowed GitHub actions per project |
| | Encourage interactive widgets | Prompts the agent to render interactive HTML widgets inline when a visual helps |
| | Image generation in the main conversation | The main agent calls `generate_image` itself to make and edit images and sees the results, instead of handing the job to an image subagent; the images go into the context of the main conversation, so many of them take up more of it |
| **Usage & Marketplace** | Token usage per reply | Adds a `$` button below each reply showing input, cache read, and output tokens |
| | Plugin user counts | Shows active user counts on marketplace plugin cards |
| | Add menu on the Plugins page | Adds an Add menu at the top right of the Plugins page, to upload a skill, add an MCP server or create a plugin directly |
| | Other plugin marketplaces | Lets you add other marketplaces by address on the Plugins page and choose which one to browse (they are not reviewed by Google) |
| **Computer use** | Computer use | Lets the agent delegate desktop app control to a subagent (macOS only) |

> Additional experiment flags and custom per-model template rules can also be configured directly in `config.json` (`flags` and `templates`).

---

## Installation

### macOS (Recommended)

Open **Terminal** and run:

```bash
# Install or update
curl -fsSL https://raw.githubusercontent.com/prefusify/agy-plus/main/install.sh | bash

# Check status
curl -fsSL https://raw.githubusercontent.com/prefusify/agy-plus/main/install.sh | bash -s -- status

# Uninstall (keeps config.json; append --purge to delete settings & logs too)
curl -fsSL https://raw.githubusercontent.com/prefusify/agy-plus/main/install.sh | bash -s -- uninstall
```

### Windows (Recommended)

Open a normal **PowerShell** window (administrator rights are not needed) and run:

```powershell
# Install or update
irm https://raw.githubusercontent.com/prefusify/agy-plus/main/install.ps1 | iex

# Check status
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/prefusify/agy-plus/main/install.ps1))) status

# Uninstall (keeps config.json; append --purge to delete settings & logs too)
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/prefusify/agy-plus/main/install.ps1))) uninstall
```

### Install Notes

- **Restart to activate**: After installing, **quit and reopen Antigravity** (on Windows, launch it from the Start menu or taskbar rather than a terminal opened before install), then open **Settings → AGY Plus**.
- **Self-contained runtime**: If Node.js 18+ is not installed, the installer automatically downloads an official standalone Node.js runtime (verified with SHA-256) into `agy-plus`'s own data directory without `sudo` or admin rights (auto-download requires macOS 13.5+).
- **Updating**: When a new version is out, the top of **Settings → AGY Plus** says so; `agy-plus status` shows it too. Click **Update now**: agy-plus downloads and installs the new version and restarts its background daemon (a reply that is being written is cut off). Then restart Antigravity when the page asks, to load the new page. When a version needs a newer Node.js or changes how agy-plus starts at login, the page gives the install command instead; re-run the install command above. Versions 0.3.0 and earlier have neither the notice nor the button, so re-run the install command once yourself.
- **Proxy users**: The local forwarder connects directly and ignores system proxy settings; enable your proxy tool's **TUN / Enhanced mode** if needed to reach Google.
- **Custom Windows install path**: Antigravity is looked up in `%LOCALAPPDATA%\Programs\Antigravity` by default; if installed elsewhere, set `appPath` in `config.json`.

### Install from Source & CLI

Requires Node.js 18+:

```bash
git clone https://github.com/prefusify/agy-plus.git
cd agy-plus
node bin/agy-plus.mjs install
```

To update a source install, run `git pull`, then `node bin/agy-plus.mjs install` again.

Run `npm link` in the repo to use the `agy-plus` CLI globally:

| Command | Description |
| --- | --- |
| `agy-plus status` | Displays daemon health, whether a newer version is out, environment variables, client routing state, and active overrides |
| `agy-plus skills [list \| off \| on]` | Lists or toggles builtin skill folders (defaults to `antigravity_guide`) |
| `agy-plus uninstall [--restart-client] [--purge]` | Uninstalls and restores backed-up builtin skills; optionally restarts Antigravity or deletes config/logs |
| `agy-plus daemon` | Runs the daemon in the foreground (for debugging) |

---

## Usage

1. In Antigravity, open **Settings** and select **AGY Plus** in the left sidebar (from 2.42 at the end of the System section; you can switch the page language in the top-right corner).
2. Toggle on the features you want (features with a risk badge ask for confirmation first).
3. Click **Restart Antigravity** in the top banner. Except for "Chinese conversation titles", changes take effect after restarting.
4. **Enable agy-plus** at the top is the master switch: turning it off and restarting makes Antigravity connect directly to Google without rewriting anything, while keeping the `AGY Plus` page available so you can turn it back on anytime.

> [!TIP]
> Since Antigravity 2.40.0 the client has a context usage indicator of its own, so agy-plus no longer adds one: turn on `Settings → Appearance → Advanced Settings → Chat Layout → Context and quota indicator` (off by default in the client).

---

## How It Works & Security

```text
Antigravity ──HTTP───▶ agy-plus (127.0.0.1:47931) ──HTTPS──▶ Google
            ──HTTP───▶ agy-plus (127.0.0.1:47933 UI assets & settings API)
            ──HTTPS──▶ Google (dictation, voice mode and more; not through agy-plus)
```

- **Request forwarding (47931)**: The daemon injects `CLOUD_CODE_URL` into your login session (`launchctl setenv` on macOS; user environment variables + Explorer broadcast on Windows). Only configured experiment flags, model templates, and title-generation prompts are rewritten in transit; all other traffic (including chat streams) is piped straight through unchanged.
- **In-memory UI injection (47933)**: Via `AGY_DEV_UI_URL`, the daemon reads the original UI bundle directly from the installed language server binary and adds the settings page, cost estimator, and localization scripts to `main.js` in memory (with "Keep unsent drafts" on, it also changes one check at startup; with "Send videos with the message" on, the type of one kind of attachment), without modifying the app installation. If a client update changes one code shape, only that patch is skipped with a warning in Settings.
- **Local isolation & privacy**: All listeners bind strictly to `127.0.0.1`, upstream connections always verify HTTPS certificates, and logs never record headers or request/response bodies. The settings API verifies that callers belong to your own local user/desktop session and enforces `Host`, `Sec-Fetch-Site: same-origin`, and no-`Origin` checks to block other local users and browser pages.

---

## Troubleshooting & FAQ

<details>
<summary><b>1. The "AGY Plus" page is missing from Settings</b></summary>

1. **Quit and reopen Antigravity completely.** An app window auto-restored at login may have started before the daemon.
2. If it is still missing, run `agy-plus status`:
   - `pending`: One more client restart is required.
   - `warning: page-not-changed`: A client update changed `main.js` so the settings page couldn't be injected. You can still configure everything by editing `config.json` in the data directory (auto-reloaded on save, then restart Antigravity) using fields such as `enabled`, `flags`, `features`, `templates`, `disabledSkills`, and `pageLanguage`.
</details>

<details>
<summary><b>2. Reloading the window shows <code>The dev UI server at … is not reachable</code></b></summary>

This happens when the daemon was stopped manually while `AGY_DEV_UI_URL` still points to port 47933. Restart the daemon or run the uninstall command to recover.

To bypass `agy-plus` immediately without uninstalling, clear the environment variables and restart Antigravity:

```bash
# macOS
launchctl unsetenv CLOUD_CODE_URL AICODE_ENDPOINT_URL AGY_DEV_UI_URL
```

```powershell
# Windows (PowerShell)
'CLOUD_CODE_URL','AICODE_ENDPOINT_URL','AGY_DEV_UI_URL' | ForEach-Object { [Environment]::SetEnvironmentVariable($_, $null, 'User') }
```
</details>

<details>
<summary><b>3. After stopping or uninstalling, the <code>agy</code> CLI reports <code>plan model not specified</code></b></summary>

Terminal windows opened while `agy-plus` was running inherit the session variables. After stopping or uninstalling, **quit and reopen your terminal**, or clear the variables in the current shell:

```bash
# macOS
unset CLOUD_CODE_URL AICODE_ENDPOINT_URL AGY_DEV_UI_URL
```

```powershell
# Windows (PowerShell)
Remove-Item Env:CLOUD_CODE_URL, Env:AICODE_ENDPOINT_URL, Env:AGY_DEV_UI_URL
```
</details>

---

## Data Directory & Development

All runtime files live in the data directory: `~/Library/Application Support/agy-plus/` on macOS, `%LOCALAPPDATA%\agy-plus\` on Windows.

| Path | Purpose |
| --- | --- |
| `config.json` | Flag overrides, built-in features, template rules, ports, and upstream URLs (hand-editable; auto-reloads) |
| `state.json` | Last seen server flag snapshot and model display names |
| `prices.json` | Cached price list from `models.dev` |
| `update.json` | Result of the last update check: the newest version on GitHub and when it was checked |
| `skills-backup/` | Backup folder for disabled builtin skills |
| `daemon.log` | Daemon event log |
| `app/` & `runtime/` | Installed program copy and standalone Node.js runtime |

Login item: `~/Library/LaunchAgents/dev.agy-plus.daemon.plist` on macOS, Task Scheduler task `agy-plus` on Windows.

### Running Tests

```bash
npm test
```

The test suite runs completely isolated in memory and temporary folders — it never modifies login items, environment variables, or your real settings directory, and makes no network requests. Runs on macOS and Windows.

### Releasing

Raise `version` in `package.json` and push to `main`. Installed copies read that number once a day, so they show the update notice within a day. Changes that users need not hear about, such as docs only, keep the version.

**Update now** in Settings replaces the program files only: it does not register the login item again or download Node.js. So when a release changes the login item (the plist in `src/launchd.mjs`, the task in `src/taskscheduler.mjs`) or the install scripts in a way that needs a new install, raise `agyPlus.loginItem` in `package.json`; raising `engines.node` also makes the page give the install command instead. To try a whole update locally, give the daemon the environment variable `AGY_PLUS_UPDATE_FROM`, pointing at a place that serves `package.json` and `main.tar.gz`.

## License & Credits

[MIT](LICENSE).

- Portions of the Chinese localization table are adapted from [antigravity-chinese](https://github.com/yiheng8023/antigravity-chinese) (MIT; see [`src/l10n/LICENSE-antigravity-chinese.txt`](src/l10n/LICENSE-antigravity-chinese.txt)).
- The idea of embedding feature toggles directly into the host app's native Settings window was inspired by [obsidian-prism](https://github.com/RMvdesi/obsidian-prism) (no code was used).
- Community link: [LINUX DO](https://linux.do/).
