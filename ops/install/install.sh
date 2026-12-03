#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd -- "$SCRIPT_DIR/../.." && pwd)

APPLY=0
ASSUME_YES=0
LINGER=0
WITH_DISPATCHER=0
BIN_DIR="$REPO_ROOT/agent/target/release"
CONFIG="$HOME/.config/palmpc/config.toml"
ROOTS=()

usage() {
    cat <<'EOF'
Usage: install.sh [options]

Install palmpcd/palmpcctl as a systemd --user service. Dry-run by default.

Options:
  --bin-dir DIR          Directory containing palmpcd and palmpcctl
                         (default: <repo>/agent/target/release)
  --config FILE          Config file used to discover writable roots
                         (default: ~/.config/palmpc/config.toml)
  --writable-root PATH   Add a writable root for the sandbox (repeatable)
  --linger               Run: sudo loginctl enable-linger $USER
  --with-dispatcher      Install /etc/NetworkManager/dispatcher.d/90-palmpc
  --apply                Execute the printed changes
  --yes                  Do not prompt when --apply is used
  -h, --help             Show this help

This script never edits firewall zones. After install, review and run:
  sudo ops/install/firewall.sh --connection <hotspot-connection> --apply
EOF
}

die() {
    printf 'error: %s\n' "$*" >&2
    exit 1
}

while [ $# -gt 0 ]; do
    case "$1" in
        --bin-dir) BIN_DIR=${2:?missing value}; shift 2 ;;
        --config) CONFIG=${2:?missing value}; shift 2 ;;
        --writable-root) ROOTS+=("${2:?missing value}"); shift 2 ;;
        --linger) LINGER=1; shift ;;
        --with-dispatcher) WITH_DISPATCHER=1; shift ;;
        --apply) APPLY=1; shift ;;
        --yes) ASSUME_YES=1; shift ;;
        -h|--help) usage; exit 0 ;;
        *) die "unknown option: $1 (try --help)" ;;
    esac
done

[ "$(id -u)" -ne 0 ] || die "run as your normal user, not root; this script uses sudo only for specific steps"

if [ "$APPLY" -eq 1 ] && [ "$ASSUME_YES" -eq 0 ]; then
    [ -t 0 ] || die "refusing to apply on non-interactive stdin; use --yes after reviewing"
    printf 'Apply the changes above? [y/N] '
    read -r answer
    case "$answer" in
        y|Y|yes|YES) ;;
        *) printf 'aborted\n'; exit 1 ;;
    esac
fi

run() {
    printf '  +'
    printf ' %q' "$@"
    printf '\n'
    if [ "$APPLY" -eq 1 ]; then
        "$@"
    fi
}

systemd_quote() {
    printf '"%s"' "$(printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g')"
}

discover_roots() {
    [ -f "$CONFIG" ] || return 0
    python3 - "$CONFIG" <<'PY'
import sys

try:
    import tomllib
except Exception:
    sys.exit(0)

try:
    with open(sys.argv[1], "rb") as handle:
        data = tomllib.load(handle)
except Exception:
    sys.exit(0)

roots = data.get("roots", [])
if isinstance(roots, dict):
    roots = roots.values()
for root in roots:
    if not isinstance(root, dict):
        continue
    if root.get("writable") is True and isinstance(root.get("path"), str):
        print(root["path"])
PY
}

mapfile -t discovered < <(discover_roots)
ROOTS+=("${discovered[@]}")

if [ "${#ROOTS[@]}" -gt 0 ]; then
    mapfile -t ROOTS < <(printf '%s\n' "${ROOTS[@]}" | awk 'NF && !seen[$0]++')
fi

PRIVATE_TMP=1
CANONICAL_ROOTS=()
for root in "${ROOTS[@]}"; do
    canonical=$(realpath -m -- "$root")
    CANONICAL_ROOTS+=("$canonical")
    case "$canonical" in
        /tmp|/tmp/*|/var/tmp|/var/tmp/*) PRIVATE_TMP=0 ;;
    esac
done
ROOTS=("${CANONICAL_ROOTS[@]}")

for name in palmpcd palmpcctl; do
    [ -x "$BIN_DIR/$name" ] || die "missing executable: $BIN_DIR/$name (build with cargo build --release)"
done

UNIT_SRC="$SCRIPT_DIR/palmpcd.service"
UNIT_DST="$HOME/.config/systemd/user/palmpcd.service"
DROPIN_DIR="$HOME/.config/systemd/user/palmpcd.service.d"
DROPIN="$DROPIN_DIR/roots.conf"

render_dropin() {
    printf '[Service]\n'
    for root in "${ROOTS[@]}"; do
        printf 'ReadWritePaths=-%s\n' "$(systemd_quote "$root")"
    done
    if [ "$PRIVATE_TMP" -eq 0 ]; then
        printf 'PrivateTmp=no\n'
    fi
}

printf 'palmPC O-4 install plan\n'
printf '  mode:        %s\n' "$([ "$APPLY" -eq 1 ] && echo APPLY || echo DRY-RUN)"
printf '  bin dir:     %s\n' "$BIN_DIR"
printf '  config:      %s\n' "$CONFIG"
printf '  unit:        %s\n' "$UNIT_DST"
printf '  writable:    %s\n' "$([ "${#ROOTS[@]}" -eq 0 ] && echo '(none discovered)' || printf '%s ' "${ROOTS[@]}")"
printf '\n'

run install -D -m 0755 "$BIN_DIR/palmpcd" "$HOME/.local/bin/palmpcd"
run install -D -m 0755 "$BIN_DIR/palmpcctl" "$HOME/.local/bin/palmpcctl"
run install -D -m 0644 "$UNIT_SRC" "$UNIT_DST"

if [ "${#ROOTS[@]}" -gt 0 ] || [ "$PRIVATE_TMP" -eq 0 ]; then
    run install -d -m 0755 "$DROPIN_DIR"
    if [ "$APPLY" -eq 1 ]; then
        render_dropin > "$DROPIN"
        chmod 0644 "$DROPIN"
        printf '  + wrote %s\n' "$DROPIN"
    else
        printf '  + write %s:\n' "$DROPIN"
        render_dropin | sed 's/^/      /'
    fi
else
    run rm -f "$DROPIN"
fi

run systemctl --user daemon-reload
run systemctl --user enable palmpcd
run systemctl --user restart palmpcd

if [ "$LINGER" -eq 1 ]; then
    run sudo loginctl enable-linger "$USER"
fi

if [ "$WITH_DISPATCHER" -eq 1 ]; then
    run sudo install -D -m 0755 "$SCRIPT_DIR/nm-dispatcher/90-palmpc" /etc/NetworkManager/dispatcher.d/90-palmpc
fi

printf '\nDone%s.\n' "$([ "$APPLY" -eq 1 ] && echo '' || echo ' (dry-run only)')"
printf 'Next:\n'
printf '  sudo %s/firewall.sh --connection <hotspot-connection> --apply\n' "$SCRIPT_DIR"
printf '  %s/doctor.sh\n' "$(cd "$SCRIPT_DIR/.." && pwd)"
