# Discord Presence for Claude Code and OpenCode

Discord Rich Presence for [Claude Code](https://claude.ai/code) and
[OpenCode](https://opencode.ai). Both clients share one presence, so sessions
from either are counted together on your Discord profile.

![Discord](https://img.shields.io/badge/Discord-Rich%20Presence-5865F2?style=flat&logo=discord&logoColor=white)
![Node](https://img.shields.io/badge/Node.js-%3E%3D18-339933?style=flat&logo=node.js&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-blue?style=flat)

## Quick Start (2 commands)

**Works out of the box.** No Discord bot setup required - the app comes
pre-configured with a shared Discord Application so you can start immediately.

```bash
pnpm install -g github:WentTheFox/code-presence
code-presence setup
```

> **Install from GitHub, not by package name.** Installing from GitHub the
> first time requires `git` on your PATH. This is a fork of
> [backyarddd/claude-presence](https://github.com/backyarddd/claude-presence).
> The old `claude-presence` command remains available as an alias.

`setup` detects which clients are installed and configures them:

- **Claude Code** - hooks and a statusline wrapper in
  `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`).
- **OpenCode** - a plugin in
  `~/.config/opencode/plugins/code-presence/index.js`.

Sessions that are already running in Claude Code do not pick up the hooks until
they restart. OpenCode loads the plugin live, or after `/reload` in the TUI.
Use `code-presence setup --all` to force both, or
`--claude-only` / `--opencode-only` to limit it.

### Install locally (without GitHub)

If you'd rather not install from GitHub, get the source onto your machine some
other way (a clone, a downloaded archive, a copy from a USB stick) and install
from that folder. No `git` is needed at install time, only Node.js and pnpm.

**Option 1: packed tarball (recommended).** Installs a self-contained copy, so
you can delete the source folder afterwards:

```bash
cd code-presence
pnpm pack                                   # creates code-presence-<version>.tgz
pnpm install -g ./code-presence-*.tgz
code-presence setup
```

**Option 2: link the folder.** Good for hacking on the code, since edits apply
immediately. The hooks and the OpenCode plugin point into this folder, so don't
move or delete it:

```bash
cd code-presence
pnpm install
pnpm link . -g
code-presence setup
```

To update a local install, pull or copy in the new source, repeat the same
steps, and re-run `code-presence setup` (see [Updating](#updating)).

## What It Shows

| Field | Example |
|-------|---------|
| **Details** | `Working on my-app` (git project name, never the branch; `Using Claude Code` or `Using OpenCode` if hidden by the [blocklist](#hiding-projects)) |
| **Button** | `View Repository`, only when the `origin` remote is a **public** GitHub repo and the path isn't blocklisted |
| **Model** | `Opus 5 (1M context)`, `Sonnet 5`, `DeepSeek V4.1 Flash` |
| **Tokens** | `29.5k tokens` |
| **Elapsed** | `01:23:45 elapsed` |
| **Activity** | `Editing app.tsx`, `Running terminal command`, `Searching codebase` |
| **Status icon** | Coding / Thinking / Idle |
| **Client logo** | Claude Code or OpenCode, as the large image |
| **Multi-session** | `[3 sessions]` with aggregated totals |

The model line is each client's own display name. For Claude Code it tracks the
selected model including context-tier variants like `Opus 5 (1M context)`. For
OpenCode it uses the model name from OpenCode's model list.

Elapsed time counts from the start of the conversation, read from Claude Code's
own transcript. Auto-compaction, `--resume` and idle periods therefore don't
restart the timer. Reopening a conversation after more than a day idle does:
that sitting counts from the reopening, so a session resumed after several
days does not show its full age since creation.

The token count is what the client processed: input, output, reasoning and cache
writes. OpenCode's cache *reads* are left out, because a cached prefix is re-read
on every turn and would otherwise make a long session show hundreds of millions
of tokens. Like the elapsed timer, it counts from the start of the current
sitting, so reopening a conversation after more than a day idle resets both.

### Images

By default the large image is the **client** (Claude Code or OpenCode) and the
small image is the **status**. To show the model provider as the large image
instead, set:

```json
{ "images": "model" }
```

in `~/.config/code-presence/code-presence.json`, or run with
`CODE_PRESENCE_IMAGES=model`. The status icon is always the small image.

The shared Discord application needs the assets from
[`docs/discord-assets.md`](docs/discord-assets.md) uploaded once. Until then the
presence text still works, but images may not render.

### Activity Detection

Claude Code tools:

| Tool Claude used | Discord shows |
|---------------------|---------------|
| `Write`, `Edit`, `NotebookEdit` | `Editing filename.ts` |
| `Read` | `Reading filename.ts` |
| `Bash` | `Running terminal command` |
| `Grep` | `Searching codebase` |
| `Glob` | `Finding files` |
| `WebSearch` | `Searching the web` |
| `WebFetch` | `Fetching web content` |
| `Agent` | `Running subagent` |
| `Skill` | `Using a skill` |
| Anything else | `Using <ToolName>` |

OpenCode tools:

| Tool OpenCode used | Discord shows |
|--------------------|---------------|
| `write`, `edit`, `patch` | `Editing filename.ts` |
| `read` | `Reading filename.ts` |
| `bash` | `Running terminal command` |
| `grep` | `Searching codebase` |
| `glob`, `list` | `Finding files` |
| `websearch` | `Searching the web` |
| `webfetch` | `Fetching web content` |
| `task` | `Running subagent` |
| `skill` | `Using a skill` |
| `todowrite`, `todoread` | `Updating todo list` / `Reading todo list` |
| `question` | `Asking a question` |
| Anything else | `Using <tool>` |

A turn that has finished shows `Waiting for input`.

OpenCode subagent child sessions are not counted as separate sessions; the
parent shows `Running subagent` while they work.

### Hiding Projects

Create `~/.config/code-presence/blocklist` (or
`$CODE_PRESENCE_CONFIG_DIR/blocklist`). It sits outside the repo, so it is never
committed, and setup/uninstall leave it alone. One glob per line, `#` for
comments:

```
# hide everything under these
~/git/private
~/work/*/internal
**/client-*
```

`*` matches within one path segment, `**` across segments, `?` one character,
and `~` is your home directory. A pattern also covers everything below a
matching directory. Both the working directory and the git root are checked. A
hidden session shows `Using Claude Code` or `Using OpenCode` instead. Hidden
projects never get a `View Repository` button either. Changes apply on the next
presence update, no restart needed.

An existing `~/.claude/claude-presence-blocklist` from the old install is read
until you create the new file.

**Repository button:** public status is checked with one unauthenticated request
to `github.com` (cached for an hour, 10 minutes if not public). Private repos,
other hosts, and any failure show no button.

### Multi-Session Support

Running Claude Code and OpenCode at the same time? The presence automatically:

- Shows the combined count: `Working on my-app [3 sessions]`
- Aggregates total tokens across all sessions, from both clients
- Displays the most recently active session's details
- Shows a client breakdown on hover, e.g. `2 Claude Code, 1 OpenCode`
- Shows aggregate in/out token breakdown on hover

### Multiple Machines (optional server)

Each machine only sees its own sessions. To combine them, run the small server
somewhere all your machines can reach. The hooks/plugin and daemon still run on
each machine; the server only relays session summaries, and the status then
reads e.g. `Working on app [3 sessions, 2 machines]`. Sessions from Claude Code
and OpenCode count together.

```bash
docker run -d --restart unless-stopped -p 8787:8787 \
  -e CODE_PRESENCE_TOKEN="$(openssl rand -hex 32)" ghcr.io/wentthefox/code-presence-server:latest
```

On every machine, create `code-presence.json` in the code-presence config
directory (`~/.config/code-presence`), keeping any keys already there:

```json
{ "server": { "url": "http://your-server:8787", "token": "the same token" } }
```

`CODE_PRESENCE_SERVER` and `CODE_PRESENCE_TOKEN` work instead. The old
`CLAUDE_PRESENCE_SERVER` / `CLAUDE_PRESENCE_TOKEN` names are still read. The new
settings apply to daemons started afterwards.

- **What is sent:** client, project name, public repo URL, activity, model,
  model family, version, token counts and timestamps, plus a hash of the
  hostname. No paths or branches; projects hidden by your blocklist are sent
  without name or activity detail.
- **Nothing is stored:** the server keeps state in memory and drops a machine
  after 60 seconds of silence.
- **If the server is unreachable,** each machine shows its own sessions as
  before.
- The server speaks plain HTTP. Keep it on a private network or VPN, or put it
  behind a TLS reverse proxy.
- A certificate from your own CA works if the CA is trusted by the operating
  system (Node 22.19+ or 24.5+); otherwise set `NODE_EXTRA_CA_CERTS`.
- Machines are told apart by hostname. Systems that share one (dual boot, WSL,
  a VM) count as one machine, with their sessions combined. Set `"machine"`
  inside `"server"` to override the name.
- Older daemons/servers still interoperate: a summary without a `client` field
  is treated as Claude Code, and an older server simply drops the new fields.
  Redeploy the server from this release to keep client/model details across
  machines; the image tag is now `code-presence-server`.

## Commands

| Command | Description |
|---------|-------------|
| `code-presence setup` | Install/repoint Claude Code hooks and the OpenCode plugin |
| `code-presence setup --all` | Force both clients |
| `code-presence setup --claude-only` | Claude Code only |
| `code-presence setup --opencode-only` | OpenCode only |
| `code-presence uninstall` | Remove everything and restore original settings |
| `code-presence status` | Show hook/plugin status, active sessions, diagnostics |
| `code-presence off` | Hide the presence until `on` (e.g. while testing another RPC app) |
| `code-presence on` | Show it again |
| `code-presence --version` | Show version |
| `code-presence --help` | Show help |

`claude-presence` is kept as an alias for the same commands.

## Turning It Off Temporarily

Discord shows one activity per account, and whichever client set one last wins. If
you're building another app that uses rich presence, give it the stage without
uninstalling anything:

```bash
code-presence off
```

This writes `"enabled": false` to `~/.config/code-presence/code-presence.json`,
stops the running daemons (disconnecting is what clears the activity we set) and
drops their bridge files. The Claude Code hooks and the OpenCode plugin stay
silent, so the other app owns Discord. `code-presence status` says
`Rich presence: disabled` while it's off.

```bash
code-presence on
```

restores it; the next Claude Code or OpenCode event shows the presence again.

To silence a single shell instead of the whole install, set
`CODE_PRESENCE_DISABLE=1` (for example `CODE_PRESENCE_DISABLE=1 claude`). Nothing
is written to the config that way, so other sessions keep showing their presence.

## How It Works

Claude Code and OpenCode both write to the same bridge directory. One small
daemon per session watches it and pushes the combined presence to Discord.

```
Claude Code                          OpenCode
  |                                    |
  |-- SessionStart -----> daemon       |-- prompt/tool hooks -----> daemon
  |-- StatusLine -------> tokens/model |-- event stream -----------> tokens/model
  |-- PostToolUse ------> activity     |-- session idle/deleted ---> activity/cleanup
  |-- Stop -------------> idle         |
  |-- SessionEnd -------> cleanup      |
  |                                    |
  v                                    v
          Bridge files (JSON)  <-->  Background daemon  --->  Discord RPC
```

- **Hook scripts / plugin** are short-lived or in-process reporters of session
  state.
- **Bridge directory** is a set of JSON files in your temp directory. Claude
  sessions keep their historical filename; OpenCode files are prefixed with
  `opencode-` so the ID spaces cannot collide.
- **Background daemon** watches the bridge files and pushes updates to Discord.
- **StatusLine wrapper** chains with your existing Claude Code statusline (GSD,
  etc.) so nothing breaks. OpenCode has no statusline to wrap; the plugin reads
  model and token usage from its event stream instead.

Hook commands and the generated plugin embed the absolute path of the installed
package and the Node binary, which is why `setup` repoints existing entries
instead of skipping them - see [Updating](#updating).

## Features

- **Zero config** - works immediately after install and `setup`
- **One presence for both clients** - `[3 sessions]`, not two separate statuses
- **Pre-configured Discord app** - no bot creation needed
- **Non-destructive** - your own hooks in the same events are left untouched;
  the OpenCode plugin is a separate file under `plugins/`
- **StatusLine chaining** - preserves your existing Claude Code statusline
- **Multi-session aggregation** - tracks all concurrent instances across clients
- **Graceful degradation** - if Discord isn't running, no errors
- **Auto-reconnect** - daemon reconnects if Discord restarts
- **Orphan protection** - daemon self-terminates if a session dies
- **Clean uninstall** - restores settings exactly as they were

## Advanced: Use Your Own Discord Application (Optional)

The shared application is `1578522738950406244`. If you want to customize the
app name, images, or run your own Discord Application:

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications)
2. Click **New Application** and name it whatever you want (this shows on your
   Discord profile)
3. Copy the **Application ID**
4. Go to **Rich Presence** > **Art Assets** and upload the images. See
   [`docs/discord-assets.md`](docs/discord-assets.md) for the exact asset keys
   and files, including OpenCode and model provider icons.

5. Set your Application ID as an environment variable:

```bash
# Bash / Zsh - add to ~/.bashrc or ~/.zshrc
export CODE_PRESENCE_CLIENT_ID="your-application-id-here"
```

```powershell
# PowerShell - add to $PROFILE
$env:CODE_PRESENCE_CLIENT_ID = "your-application-id-here"
```

This overrides the built-in default. The daemon reads it at session start, so
open a new Claude Code session (or reload OpenCode) after setting it. The old
`CLAUDE_PRESENCE_CLIENT_ID` name is still read.

## Updating

```bash
pnpm install -g github:WentTheFox/code-presence
code-presence setup
```

For a [local install](#install-locally-without-github), rebuild the tarball (or
re-link) from the updated source instead, then run `setup`.

Run `setup` after every update. Hook commands and the generated OpenCode plugin
contain the absolute path of the installed package and Node binary, and `setup`
rewrites any existing code-presence hook/plugin to point at the current install
- so a reinstall, a changed pnpm prefix, or a Node version switch is repaired
by re-running it. Your own hooks in the same events are never touched.

Setup also stops daemons from the old `claude-presence` bridge directory and
removes their files, so an upgrade does not leave two presences fighting.

## Uninstall

```bash
code-presence uninstall   # remove hooks/plugin first, while the CLI still exists
pnpm uninstall -g code-presence
```

Restores your original Claude Code settings exactly as they were and removes the
generated OpenCode plugin. Only code-presence's own hooks are removed - hooks of
yours that share an event, or even the same hook entry, are left in place. Run
`uninstall` **before** removing the package - the hook paths point at the
installed files, so uninstalling the package first leaves dead hooks in
`settings.json` and a dead plugin in OpenCode's config.

## Development

```bash
pnpm install
pnpm test    # node:test suite covering settings rewriting, presence, server, plugin
```

The OpenCode plugin is a V2 plugin (OpenCode 2.x). It is generated by
`code-presence setup` from `src/opencode/plugin.js`; the generated file only
locates this package and the Node binary. The plugin runs inside OpenCode's
server, so it spawns the Node daemon with the Node path baked in at setup time
rather than using `process.execPath` (which would be the OpenCode binary).

## Troubleshooting

**Presence not showing:**
- Discord desktop app must be running (not browser)
- Run `code-presence status` to check hooks/plugin are installed
- Start a **new** Claude Code session, or `/reload` OpenCode
- Check Discord Settings > Activity Privacy > "Display current activity" is enabled

**OpenCode plugin not loading:**
- Check the file exists:
  `~/.config/opencode/plugins/code-presence/index.js` (Windows:
  `%USERPROFILE%\.config\opencode\plugins\code-presence\index.js`)
- OpenCode reloads plugins on config changes; use `/reload` if it was already
  running during setup
- Re-run `code-presence setup` if you moved Node or the package, or switched
  Node versions; the generated plugin embeds both absolute paths
- Check `~/.local/share/opencode/log/opencode.log` for plugin load errors

**Presence shows `0 tokens` and the model line says `OpenCode`:**
OpenCode's plugin API can fail to deliver session usage (`session.get` and
`event.subscribe` throw `TypeError: ...startsWith is not a function` in 2.4.4,
and 2.4.5's service mode can hit it during a turn). The plugin cannot read
tokens or the model then. code-presence falls back to OpenCode's local database
for tokens, model and project, so no extra setup is needed; the detailed error
is in the bridge's `opencode-plugin.log`.

**StatusLine broken after install:**
```bash
code-presence uninstall
code-presence setup
```

**Presence stuck or not clearing:**
```bash
code-presence status    # check for orphaned daemons
code-presence uninstall # force cleanup
```

**`code-presence: command not found`:**
- pnpm's global bin directory is not on your PATH. Run `pnpm prefix -g` - that
  directory (or its `bin` subfolder on macOS/Linux) must be on your PATH.
- An older copy linked with `pnpm link` can shadow the global install. Check
  with `which -a code-presence` (`where code-presence` on Windows) and remove
  the stale one.

**Hooks broke after switching Node versions (nvm, fnm, volta):**
Each Node version has its own global folder, so the installed package moved.
Reinstall on the new version and re-run `setup` - it repoints the hooks:
```bash
pnpm install -g github:WentTheFox/code-presence   # or reinstall from your local copy
code-presence setup
```

## Requirements

- Node.js >= 18
- `git` (only if installing from GitHub; not needed for a
  [local install](#install-locally-without-github))
- Discord desktop app
- Claude Code CLI and/or OpenCode 2.x

## License

MIT, see [LICENSE](LICENSE). Copyright (c) 2026 backyarddd. This fork is
maintained by [WentTheFox](https://github.com/WentTheFox).

Status icons from [Heroicons](https://heroicons.com) (MIT License). The
Claude/Anthropic logo and model images in `assets/` are placeholders and are not
official brand artwork; the OpenCode logo is the official mark from
[opencode.ai/brand](https://opencode.ai/brand).
