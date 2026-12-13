#!/usr/bin/env sh
# Install or uninstall OpenCode plugins from this repository.
# Run `./install.sh --help` for usage.

set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
PLUGINS_DIR="$CONFIG_ROOT/plugins"

MODE="copy"
GIT_URL=""
GIT_REF="main"

usage() {
  cat <<'EOF'
Usage: ./install.sh [options] [plugin ...]

Installs OpenCode plugins from this repository into OpenCode's global plugin
directory (~/.config/opencode/plugins, or $XDG_CONFIG_HOME/opencode/plugins).
If no plugin names are given, all plugins in this repository are processed.

Options:
  --copy                Copy plugin files into OpenCode's plugins dir (default)
  --link                Symlink plugins from this repo (ideal for development)
  --git <repo-url>      Install via `opencode plugin add` from a Git remote
                        (supports GitHub/GitLab URLs, SSH, or `github:org/repo`)
  --ref <branch|tag>    Git branch, tag, or commit for --git (default: main)
  --uninstall           Remove installed plugins from OpenCode's plugins dir
  --list                List plugins available in this repository
  -h, --help            Show this help message

Examples:
  ./install.sh                                  # Copy all plugins
  ./install.sh aside                            # Copy only `aside`
  ./install.sh --link                           # Symlink all plugins for dev
  ./install.sh --git github:user/opencode-plugin
  ./install.sh --uninstall                      # Remove all plugins
EOF
}

discover_plugins() {
  for dir in "$SCRIPT_DIR"/*/; do
    [ -d "$dir" ] || continue
    [ -f "$dir/package.json" ] || continue
    basename "$dir"
  done
}

plugin_exists() {
  [ -d "$SCRIPT_DIR/$1" ] && [ -f "$SCRIPT_DIR/$1/package.json" ]
}

SELECTED=""
while [ $# -gt 0 ]; do
  case "$1" in
    --copy)
      MODE="copy"
      shift
      ;;
    --link)
      MODE="link"
      shift
      ;;
    --git)
      MODE="git"
      if [ $# -lt 2 ]; then
        echo "Error: --git requires a repository URL or specifier." >&2
        exit 1
      fi
      GIT_URL="$2"
      shift 2
      ;;
    --ref)
      if [ $# -lt 2 ]; then
        echo "Error: --ref requires a branch, tag, or commit." >&2
        exit 1
      fi
      GIT_REF="$2"
      shift 2
      ;;
    --uninstall)
      MODE="uninstall"
      shift
      ;;
    --list)
      MODE="list"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "Error: unknown option '$1'" >&2
      usage >&2
      exit 1
      ;;
    *)
      SELECTED="${SELECTED}${SELECTED:+ }$1"
      shift
      ;;
  esac
done

if [ "$MODE" = "list" ]; then
  discover_plugins
  exit 0
fi

if [ -z "$SELECTED" ]; then
  SELECTED=$(discover_plugins | tr '\n' ' ')
fi

if [ -z "$SELECTED" ]; then
  echo "Error: no plugins found in $SCRIPT_DIR" >&2
  exit 1
fi

for name in $SELECTED; do
  if ! plugin_exists "$name"; then
    echo "Error: unknown plugin '$name'. Available plugins:" >&2
    discover_plugins | sed 's/^/  - /' >&2
    exit 1
  fi
done

case "$MODE" in
  copy|link)
    mkdir -p "$PLUGINS_DIR"
    for name in $SELECTED; do
      src="$SCRIPT_DIR/$name"
      dest="$PLUGINS_DIR/$name"
      rm -rf "$dest"
      if [ "$MODE" = "link" ]; then
        ln -s "$src" "$dest"
        echo "Linked   $name -> $dest"
      else
        cp -R "$src" "$dest"
        echo "Installed $name -> $dest"
      fi
    done
    echo ""
    echo "Done. OpenCode auto-discovers plugins in $PLUGINS_DIR (run /reload in an open session)."
    ;;

  git)
    if ! command -v opencode >/dev/null 2>&1; then
      echo "Error: 'opencode' CLI not found in PATH." >&2
      exit 1
    fi
    for name in $SELECTED; do
      spec="${GIT_URL}#${GIT_REF}::path:${name}"
      echo "Adding $name via: opencode plugin add '$spec'"
      opencode plugin add "$spec"
    done
    echo ""
    echo "Done. Run 'opencode plugin list' to verify."
    ;;

  uninstall)
    for name in $SELECTED; do
      dest="$PLUGINS_DIR/$name"
      if [ -e "$dest" ] || [ -L "$dest" ]; then
        rm -rf "$dest"
        echo "Removed $name ($dest)"
      else
        echo "Skipped $name (not installed in $PLUGINS_DIR)"
      fi
    done
    ;;
esac
