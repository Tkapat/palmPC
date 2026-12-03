#!/usr/bin/env bash
set -euo pipefail

STATE_DIR=/var/lib/palmpc
STATE_FILE=$STATE_DIR/firewall-state
ZONE=palmpc
CONNECTION=
NO_MDNS=0
ACTIVATE=0
UNINSTALL=0
APPLY=0
ASSUME_YES=0
MDNS=1

usage() {
    cat <<'EOF'
Usage: sudo firewall.sh [options]

Create/remove the palmpc firewalld zone. Dry-run by default; must run as root.

Options:
  --connection NAME   Assign this NetworkManager connection to the palmpc zone
  --activate          Run: nmcli connection up NAME after changing its zone
  --no-mdns           Do not allow the mdns firewalld service
  --uninstall         Remove the zone and restore the saved connection zone
  --apply             Execute the printed changes
  --yes               Do not prompt when --apply is used
  -h, --help          Show this help

Zone contents: target DROP, TCP 47820 (main API), TCP 47822 (pairing only while
the agent opens it), DHCP/DHCPv6 client, and mDNS unless --no-mdns. UDP 47821 is
outbound beacon traffic and is not opened inbound.
EOF
}

die() {
    printf 'error: %s\n' "$*" >&2
    exit 1
}

state_get() {
    [ -r "$STATE_FILE" ] || return 0
    sed -n "s/^$1=//p" "$STATE_FILE" | head -n 1
}

while [ $# -gt 0 ]; do
    case "$1" in
        --connection) CONNECTION=${2:?missing value}; shift 2 ;;
        --no-mdns) NO_MDNS=1; shift ;;
        --activate) ACTIVATE=1; shift ;;
        --uninstall) UNINSTALL=1; shift ;;
        --apply) APPLY=1; shift ;;
        --yes) ASSUME_YES=1; shift ;;
        -h|--help) usage; exit 0 ;;
        *) die "unknown option: $1 (try --help)" ;;
    esac
done

if [ "$APPLY" -eq 1 ] && [ "$(id -u)" -ne 0 ]; then
    die "must run as root to apply; re-run: sudo $0 $*"
fi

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

zone_exists() {
    firewall-cmd --permanent --get-zones 2>/dev/null | tr ' ' '\n' | grep -qx "$ZONE"
}

ensure_port() {
    local port=$1
    if ! firewall-cmd --permanent --zone="$ZONE" --query-port="$port" >/dev/null 2>&1; then
        run firewall-cmd --permanent --zone="$ZONE" --add-port="$port"
    fi
}

ensure_service() {
    local service=$1
    firewall-cmd --info-service="$service" >/dev/null 2>&1 || return 0
    if ! firewall-cmd --permanent --zone="$ZONE" --query-service="$service" >/dev/null 2>&1; then
        run firewall-cmd --permanent --zone="$ZONE" --add-service="$service"
    fi
}

write_state() {
    local conn=$1 original=$2 mdns=$3
    if [ "$APPLY" -eq 1 ]; then
        install -d -m 0700 "$STATE_DIR"
        umask 077
        printf 'CONNECTION=%s\nORIGINAL_ZONE=%s\nMDNS=%s\n' "$conn" "$original" "$mdns" > "$STATE_FILE"
        chmod 0600 "$STATE_FILE"
        printf '  + wrote %s\n' "$STATE_FILE"
    else
        printf '  + write %s (CONNECTION=%s ORIGINAL_ZONE=%s MDNS=%s)\n' \
            "$STATE_FILE" "$conn" "$original" "$mdns"
    fi
}

systemctl is-active --quiet firewalld || die "firewalld is not running"

if [ -f "$STATE_FILE" ]; then
    old_mdns=$(state_get MDNS)
    [ -z "$old_mdns" ] || MDNS=$old_mdns
fi
[ "$NO_MDNS" -eq 0 ] || MDNS=0

if [ "$UNINSTALL" -eq 1 ]; then
    saved_connection=$(state_get CONNECTION)
    saved_zone=$(state_get ORIGINAL_ZONE)

    printf 'palmPC firewall uninstall plan\n'
    printf '  mode: %s\n\n' "$([ "$APPLY" -eq 1 ] && echo APPLY || echo DRY-RUN)"

    if [ -n "$saved_connection" ]; then
        if nmcli -t -f NAME connection show | grep -Fxq "$saved_connection"; then
            run nmcli connection modify "$saved_connection" connection.zone "$saved_zone"
            if [ "$ACTIVATE" -eq 1 ]; then
                run nmcli connection up "$saved_connection"
            else
                printf '  note: reconnect or run: nmcli connection up %q\n' "$saved_connection"
            fi
        else
            printf '  note: saved connection %q no longer exists\n' "$saved_connection"
        fi
    fi

    if zone_exists; then
        run firewall-cmd --permanent --delete-zone="$ZONE"
        run firewall-cmd --reload
    fi
    run rm -f "$STATE_FILE"
    printf '\nDone%s.\n' "$([ "$APPLY" -eq 1 ] && echo '' || echo ' (dry-run only)')"
    exit 0
fi

printf 'palmPC firewall install plan\n'
printf '  mode: %s\n' "$([ "$APPLY" -eq 1 ] && echo APPLY || echo DRY-RUN)"
printf '  zone: %s (target DROP)\n' "$ZONE"
printf '  connection: %s\n' "${CONNECTION:-(none; zone only)}"
printf '  mdns: %s\n\n' "$([ "$MDNS" -eq 1 ] && echo yes || echo no)"

if ! zone_exists; then
    run firewall-cmd --permanent --new-zone="$ZONE"
fi
run firewall-cmd --permanent --zone="$ZONE" --set-target=DROP
ensure_port 47820/tcp
ensure_port 47822/tcp
ensure_service dhcp
ensure_service dhcpv6-client
if [ "$MDNS" -eq 1 ]; then
    ensure_service mdns
fi
run firewall-cmd --reload

if [ -n "$CONNECTION" ]; then
    nmcli -t -f NAME connection show | grep -Fxq "$CONNECTION" \
        || die "NetworkManager connection not found: $CONNECTION"

    if [ -f "$STATE_FILE" ]; then
        saved_connection=$(state_get CONNECTION)
        if [ -n "$saved_connection" ] && [ "$saved_connection" != "$CONNECTION" ]; then
            die "state already manages connection $saved_connection; uninstall first"
        fi
        ORIGINAL_ZONE=$(state_get ORIGINAL_ZONE)
    else
        ORIGINAL_ZONE=$(nmcli -g connection.zone connection show "$CONNECTION" 2>/dev/null || true)
        [ "$ORIGINAL_ZONE" != "$ZONE" ] || ORIGINAL_ZONE=
    fi

    write_state "$CONNECTION" "$ORIGINAL_ZONE" "$MDNS"
    run nmcli connection modify "$CONNECTION" connection.zone "$ZONE"
    if [ "$ACTIVATE" -eq 1 ]; then
        run nmcli connection up "$CONNECTION"
    else
        printf '  note: reconnect or run: nmcli connection up %q\n' "$CONNECTION"
    fi
else
    write_state "" "" "$MDNS"
    printf '  note: no --connection given; zone created but not assigned\n'
fi

if [ "$APPLY" -eq 1 ]; then
    firewall-cmd --zone="$ZONE" --list-all
fi

printf '\nDone%s.\n' "$([ "$APPLY" -eq 1 ] && echo '' || echo ' (dry-run only)')"
