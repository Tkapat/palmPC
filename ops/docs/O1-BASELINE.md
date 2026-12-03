# O-1 — Hotspot / laptop baseline checklist

Run these in order. Record every result (even failures) with the version, band/channel,
distance, battery-saver state and whether the screen was on.

Placeholders: `<LAPTOP_IP>` `<GATEWAY>` `<PHONE_IP>` `<HOTSPOT_CONN>` `<IFACE>`.
On the Galaxy A26 the hotspot gateway is usually the phone itself (`192.168.x.1`).

Commands marked **SUDO** change the laptop. I have not run them. Review, then run.

---

## 0. Laptop facts (no sudo)

```bash
uname -a
nmcli -v
nmcli -t -f NAME,TYPE,DEVICE connection show --active
nmcli -f GENERAL.CONNECTION,IP4.ADDRESS,IP4.GATEWAY dev show <IFACE>   # usually wlo1
ip -brief -4 addr show <IFACE>
ip route show default
ip route get 1.1.1.1
iw dev <IFACE> link                     # band, channel, bitrate, signal
nmcli -f ACTIVE,SSID,BSSID,CHAN,FREQ,SIGNAL dev wifi list --rescan yes
ip neigh show dev <IFACE>
```

Record: hotspot connection name, laptop IP/prefix, gateway, frequency (must be 5 GHz),
channel, link bitrate, signal.

Tools (only if missing):

```bash
# SUDO
sudo dnf install -y iperf3 nmap avahi avahi-tools openssh-server python3 python3-pip
```

Firewall state (read-only, but SUDO):

```bash
# SUDO
sudo firewall-cmd --get-active-zones
sudo firewall-cmd --zone=<ZONE> --list-all
```

Phone prep (Termux, no root):

```bash
pkg update && pkg install -y iperf3 nmap netcat-openbsd openssh python
termux-wake-lock
python -m pip install zeroconf
```

Phone facts:

```bash
ip -4 addr show
ip route
getprop ro.product.model
getprop ro.build.version.release
whoami
```

---

## (a) Can hotspot clients reach each other?

Host ↔ client is the easy case; client ↔ client is what AP isolation affects.
If you only have phone + laptop you cannot prove client-to-client: borrow a second client
for this test.

Laptop → phone gateway:

```bash
ping -c 10 <GATEWAY>
```

Phone → laptop (Termux):

```bash
ping -c 10 <LAPTOP_IP>
```

Second client (if available) → laptop and → phone gateway:

```bash
ping -c 10 <LAPTOP_IP>
ping -c 10 <GATEWAY>
```

Scan for other clients from the laptop (AP isolation check):

```bash
nmap -sn <SUBNET>/24
```

Record: host↔client yes/no, client↔client yes/no, and the exact error (timeout vs unreachable).

---

## (b) Hotspot subnet and gateway pattern

```bash
# laptop
ip -4 route
ip -4 addr show <IFACE>

# phone (Termux)
ip -4 addr show
ip route
```

Repeat after toggling the hotspot off/on and after a reboot. Record whether the subnet is
stable (e.g. always `192.168.43.0/24` or `192.168.232.0/24`) or changes per session.

---

## (c) Does UDP laptop → gateway reach an app on the phone?

Listener on the phone (Termux), either:

```bash
python3 udp_listen.py --port 47821 --count 5
# or
nc -u -l 47821          # netcat-openbsd
# or busybox nc: nc -u -l -p 47821
```

Sender on the laptop (two variants):

```bash
printf 'hello-palmpc' | nc -u -w1 <GATEWAY> 47821
python3 tools/beacon_probe.py --host <GATEWAY> --port 47821 --count 5
```

Reverse direction (laptop listens, phone sends):

```bash
# laptop
python3 tools/udp_listen.py --port 47821 --count 5
# phone
printf 'hello-laptop' | nc -u -w1 <LAPTOP_IP> 47821
```

Record: arrived / not arrived, latency, and whether Termux was foreground or background.
This is the exact beacon path (`laptop → default gateway:47821`).

---

## (d) Does mDNS work in either direction?

Laptop → phone (phone publishes, laptop browses):

```bash
# phone
python3 mdns_publish.py --address <PHONE_IP> --name palmpc-phone --id phone-test
# laptop, second terminal
avahi-browse -rt _palmpc._tcp
```

Phone → laptop (laptop publishes, phone browses):

```bash
# laptop
avahi-publish -s palmpc-laptop _palmpc._tcp 47820 v=1 id=laptop-test
# phone
python3 mdns_browse.py --timeout 20
```

Also try a generic browse to see whether multicast works at all:

```bash
avahi-browse -at          # laptop
```

Record: which direction resolves, how long it takes, and whether a firewall change was needed.
Expected behaviour: Android hotspot host may not mDNS-discover its own clients.

---

## (e) Baseline throughput on 5 GHz

Confirm 5 GHz first: phone hotspot band = 5 GHz, laptop `iw dev <IFACE> link` shows ~5xxx MHz.

iperf3 — laptop as server:

```bash
# laptop
iperf3 -s -p 5201
# phone
iperf3 -c <LAPTOP_IP> -p 5201 -t 60 -P 1
iperf3 -c <LAPTOP_IP> -p 5201 -t 60 -P 4
iperf3 -c <LAPTOP_IP> -p 5201 -t 60 -P 1 -R
```

iperf3 — phone as server:

```bash
# phone
iperf3 -s -p 5201
# laptop
iperf3 -c <GATEWAY> -p 5201 -t 60 -P 1
iperf3 -c <GATEWAY> -p 5201 -t 60 -P 4
iperf3 -c <GATEWAY> -p 5201 -t 60 -P 1 -R
```

SFTP — no-sudo variant (phone runs sshd, laptop is client):

```bash
# phone
passwd                                  # set a temporary Termux password
sshd                                    # listens on 8022
whoami                                  # note the Termux user name

# laptop: 1 GiB test file
fallocate -l 1G /tmp/palmpc-bench-1g.bin

# laptop: upload to phone
time sftp -P 8022 -b - <TERMUX_USER>@<GATEWAY> <<'EOF'
put /tmp/palmpc-bench-1g.bin /data/data/com.termux/files/home/bench-1g.bin
EOF

# laptop: download from phone
time sftp -P 8022 -b - <TERMUX_USER>@<GATEWAY> <<'EOF'
get /data/data/com.termux/files/home/bench-1g.bin /tmp/bench-1g-phone.bin
EOF
```

SFTP — laptop-side throwaway account (only if you want the reverse server direction):

```bash
# SUDO
sudo useradd -m -s /bin/bash palmpcbench
sudo install -d -m 700 -o palmpcbench -g palmpcbench /home/palmpcbench/.ssh
sudo systemctl enable --now sshd
sudo firewall-cmd --add-service=ssh --zone=<ZONE>     # remove afterwards

# phone: generate key, paste public key into /home/palmpcbench/.ssh/authorized_keys (0600, owned by palmpcbench)
ssh-keygen -t ed25519 -f ~/.ssh/id_palmpc_bench
cat ~/.ssh/id_palmpc_bench.pub
```

Run each throughput test 3 times. Record MiB/s (1 GiB / seconds) and the iperf3 Mbit/s summary.
Do not assume HTTPS beats SFTP; these numbers are the baseline.

---

## What to paste back

For each of (a)–(e): pass/fail, exact numbers, the command used, and any error text.
Also: laptop IP/gateway/subnet, phone IP, band/channel/frequency, distance, battery saver,
screen state, and whether the hotspot subnet changed across a toggle.
