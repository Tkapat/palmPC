#!/usr/bin/env bash
# iperf3 baseline helper for the 5 GHz hotspot. No sudo.
#
# On the phone (iperf3 app or Termux), start the server:
#   ops/bench/run_iperf3.sh server
# On the laptop, run all four directions and save the output:
#   ops/bench/run_iperf3.sh client <phone-ip> [seconds] [port]
#
# Record band/channel, signal, distance and battery-saver state alongside the
# numbers; they change the result.
set -euo pipefail

HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
PORT=5201
SECONDS_PER_TEST=60

usage() {
    cat <<'EOF'
Usage:
  run_iperf3.sh server [port]
  run_iperf3.sh client <host> [seconds] [port]
EOF
}

command -v iperf3 >/dev/null || { echo "iperf3 not installed" >&2; exit 1; }

mode=${1:-}
case "$mode" in
    server)
        PORT=${2:-5201}
        exec iperf3 -s -p "$PORT"
        ;;
    client)
        host=${2:?missing host}
        SECONDS_PER_TEST=${3:-60}
        PORT=${4:-5201}
        mkdir -p "$HERE/results"
        out="$HERE/results/iperf3-$(date +%Y%m%d-%H%M%S).txt"
        {
            echo "host=$host port=$PORT seconds=$SECONDS_PER_TEST"
            echo "date=$(date -Is)"
            echo "kernel=$(uname -r)"
            for streams in 1 4; do
                echo
                echo "== download ${streams} stream(s) =="
                iperf3 -c "$host" -p "$PORT" -t "$SECONDS_PER_TEST" -P "$streams"
                echo
                echo "== upload ${streams} stream(s) (reverse) =="
                iperf3 -c "$host" -p "$PORT" -t "$SECONDS_PER_TEST" -P "$streams" -R
            done
        } | tee "$out"
        echo "saved $out"
        ;;
    -h|--help|"")
        usage
        ;;
    *)
        echo "unknown mode: $mode" >&2
        usage
        exit 1
        ;;
esac
