# OpenCode Plugins

A collection of TUI plugins for [OpenCode](https://opencode.ai) (V2).

## Plugins

### `aside`
A persistent, tool-capable side conversation shown in a non-blocking floating overlay. Forks the current session (reusing the provider prompt cache) so you can ask quick side questions without derailing the main thread.

- `/aside <question>` — Fork the current session and open the question in the floating overlay
- `<leader>j` (`/aside-toggle`) — Show, focus, or hide the overlay
- `/aside-list` — Reopen any previous aside (press `ctrl+d` to forget an entry)
- `/aside-tab` — Pop the active aside out into a regular session tab
- Inside the overlay: `enter` send · `shift+enter` / `ctrl+j` newline · `tab` return to main prompt · `esc` hide · `ctrl+c` interrupt / clear · `pgup` / `pgdn` / `ctrl+end` scroll · `y` / `a` / `n` answer permission prompts

### `prompt-time`
Displays the timestamp when each user prompt was sent in the top-left corner of its message block.

---

## Installation

### Option 1: Install directly from Git with OpenCode (Recommended)

No clone required. Once this repository is pushed to a Git host (GitHub, GitLab, internal Git, etc.), install any plugin directly with `opencode plugin add` — OpenCode will also automatically check for updates on `#main`:

```sh
# GitHub
opencode plugin add 'github:<owner>/<repo>#main::path:aside'
opencode plugin add 'github:<owner>/<repo>#main::path:prompt-time'

# GitLab / self-hosted Git (HTTPS or SSH)
opencode plugin add 'git+ssh://git@<host>/<org>/<repo>.git#main::path:aside'
opencode plugin add 'git+ssh://git@<host>/<org>/<repo>.git#main::path:prompt-time'
```

Verify and manage with:

```sh
opencode plugin list
opencode plugin update
```

### Option 2: Clone and run `./install.sh`

Works in any environment (including offline / air-gapped machines). Installs plugins into OpenCode's auto-discovered global plugin directory (`~/.config/opencode/plugins/` or `$XDG_CONFIG_HOME/opencode/plugins/`), requiring no edits to `cli.json` or `opencode.json`.

```sh
git clone <repo-url>
cd opencode-plugin

# Install all plugins (copies into ~/.config/opencode/plugins/)
./install.sh

# Or install specific plugins only
./install.sh aside

# Or symlink for local development (changes auto-reload in OpenCode)
./install.sh --link

# Or run `opencode plugin add` for all plugins from a remote URL
./install.sh --git 'github:<owner>/<repo>'
```

To uninstall:

```sh
./install.sh --uninstall
# or selectively:
./install.sh --uninstall prompt-time
```

### Option 3: Manual `cli.json` configuration

Add the local plugin directories to `~/.config/opencode/cli.json`:

```json
{
  "plugins": [
    "/path/to/opencode-plugin/aside",
    "/path/to/opencode-plugin/prompt-time"
  ]
}
```

OpenCode reloads plugins automatically on config changes (or run `/reload` in an active session).

---

## Adding a New Plugin

Create a new top-level directory containing a `package.json` with a `./tui` (and/or `.`) export:

```text
my-plugin/
├── package.json
└── tui.tsx
```

`install.sh` automatically discovers every top-level directory that contains a `package.json`, and `opencode plugin add '<repo>#main::path:my-plugin'` works out of the box.
