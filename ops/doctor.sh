#!/usr/bin/env bash
set -u

section() {
    printf '\n== %s ==\n' "$*"
}

show() {
    printf '$'
    printf ' %q' "$@"
    printf '\n'
    "$@" 2>&1 || true
}

printf 'palmPC doctor\n'
printf 'date: %s\n' "$(date -Is)"
printf 'host: %s\n' "$(hostname)"
printf 'user: %s\n' "$(id -un)"

section "binaries"
if command -v palmpcd >/dev/null 2>&1; then
    show command -v palmpcd
    show palmpcd --version
else
    printf 'palmpcd: MISSING\n'
fi
if command -v palmpcctl >/dev/null 2>&1; then
    show command -v palmpcctl
    show palmpcctl --version
else
    printf 'palmpcctl: MISSING\n'
fi

section "systemd user unit"
show systemctl --user is-enabled palmpcd
show systemctl --user is-active palmpcd
show systemctl --user status --no-pager -n 20 palmpcd
show loginctl show-user "$USER" -p Linger

section "unit sandbox"
show systemd-analyze --user security palmpcd

section "palmpc listening sockets"
show ss -ltnp '( sport = :47820 or sport = :47822 )'
show ss -lunp '( sport = :47821 )'

section "files and permissions"
show stat -c '%a %U:%G %n' "$HOME/.local/bin/palmpcd" "$HOME/.local/bin/palmpcctl"
show stat -c '%a %U:%G %n' "$HOME/.config/systemd/user/palmpcd.service"
show stat -c '%a %U:%G %n' "$HOME/.config/systemd/user/palmpcd.service.d/roots.conf"
show stat -c '%a %U:%G %n' "$HOME/.config/palmpc/config.toml"
show stat -c '%a %U:%G %n' "$HOME/.local/share/palmpc"
if [ -d "$HOME/.local/share/palmpc" ]; then
    show find "$HOME/.local/share/palmpc" -maxdepth 1 -type f -name '*.key' -printf '%m %u:%g %p\n'
fi

section "NetworkManager"
show nmcli -t -f NAME,TYPE,DEVICE connection show --active
while IFS=: read -r name _type _device; do
    [ -n "$name" ] || continue
    printf 'connection.zone[%s] = ' "$name"
    nmcli -g connection.zone connection show "$name" 2>/dev/null || true
done < <(nmcli -t -f NAME,TYPE,DEVICE connection show --active 2>/dev/null || true)
while IFS=: read -r name type device; do
    [ "$type" = "802-11-wireless" ] || continue
    [ -n "$device" ] || continue
    zone=$(nmcli -g connection.zone connection show "$name" 2>/dev/null || true)
    iface_zone=$(firewall-cmd --get-zone-of-interface="$device" 2>/dev/null || true)
    printf 'active wifi: %s on %s, connection.zone=%q, interface zone=%q\n' \
        "$name" "$device" "$zone" "$iface_zone"
    if [ "$iface_zone" != "palmpc" ]; then
        printf 'WARN: %s is in zone %q, expected palmpc (re-run ops/install/firewall.sh)\n' \
            "$device" "$iface_zone"
    fi
    break
done < <(nmcli -t -f NAME,TYPE,DEVICE connection show --active 2>/dev/null || true)

section "firewalld"
show firewall-cmd --get-active-zones
show firewall-cmd --zone=palmpc --list-all
show firewall-cmd --permanent --zone=palmpc --list-all
show ls -l /var/lib/palmpc/firewall-state
show ls -l /etc/NetworkManager/dispatcher.d/90-palmpc

section "mDNS"
if command -v avahi-browse >/dev/null 2>&1; then
    show timeout 5 avahi-browse -rt _palmpc._tcp
else
    printf 'avahi-browse: MISSING\n'
fi

section "recent agent log"
show journalctl --user -u palmpcd -n 30 --no-pager

printf '\nPaste this output when reporting an issue.\n'
