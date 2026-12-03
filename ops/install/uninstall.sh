#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

APPLY=0
ASSUME_YES=0
PURGE=0
WITH_FIREWALL=0
DISABLE_LINGER=0

usage() {
    cat <<'EOF'
Usage: uninstall.sh [options]

Remove the palmPC user service. Dry-run by default.

Options:
  --with-firewall    Run: sudo firewall.sh --uninstall --apply --yes
  --disable-linger   Run: sudo loginctl disable-linger $USER
  --purge            Also delete ~/.local/share/palmpc and ~/.config/palmpc
  --apply            Execute the printed changes
  --yes              Do not prompt when --apply is used
  -h, --help         Show this help

By default state and config are kept.
EOF
}

die() {
    printf 'error: %s\n' "$*" >&2
    exit 1
}

while [ $# -gt 0 ]; do
    case "$1" in
        --with-firewall) WITH_FIREWALL=1; shift ;;
        --disable-linger) DISABLE_LINGER=1; shift ;;
        --purge) PURGE=1; shift ;;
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

printf 'palmPC O-4 uninstall plan\n'
printf '  mode: %s\n\n' "$([ "$APPLY" -eq 1 ] && echo APPLY || echo DRY-RUN)"

run systemctl --user disable --now palmpcd || true
run rm -f "$HOME/.config/systemd/user/palmpcd.service"
run rm -rf "$HOME/.config/systemd/user/palmpcd.service.d"
run rm -f "$HOME/.local/bin/palmpcd" "$HOME/.local/bin/palmpcctl"
run systemctl --user daemon-reload

if [ "$PURGE" -eq 1 ]; then
    run rm -rf "$HOME/.local/share/palmpc" "$HOME/.config/palmpc"
fi

if [ "$WITH_FIREWALL" -eq 1 ]; then
    run sudo "$SCRIPT_DIR/firewall.sh" --uninstall --apply --yes
fi

if [ "$DISABLE_LINGER" -eq 1 ]; then
    run sudo loginctl disable-linger "$USER"
fi

printf '\nDone%s.\n' "$([ "$APPLY" -eq 1 ] && echo '' || echo ' (dry-run only)')"
