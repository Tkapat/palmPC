# palmPC benchmarks (O-6)

Goal: decide a default transfer config from measurements, not
assumptions. Nothing here is invented: unrun rows say PENDING.

Environment to record with every run: laptop kernel, `palmpcd --version`, app
build, hotspot band/channel, signal (dBm), distance, battery-saver state.

## Link baseline (iperf3, 5 GHz ch149, -60 dBm) — DONE 2026-12-01

From `ops/docs/O1-BASELINE.md` / STATUS (10 s runs, 0 retries):

| Direction | Streams | Sender Mbit/s | Receiver Mbit/s |
|---|---|---|---|
| phone -> laptop | 1 | 340 | 334 |
| phone -> laptop | 4 | — | 329 |
| laptop -> phone | 1 | 253 | 251 |

Tool: `ops/bench/run_iperf3.sh server` on the phone, then
`ops/bench/run_iperf3.sh client <phone-ip> 60` on the laptop (saves to `results/`).

## palmPC vs SFTP (1 / 5 / 10 GB, 3 runs each) — PENDING

Needs a phone-side client (the app, or the reference client under Termux). The
`transfer_bench.py` tool already speaks the full resumable-upload + Range-download
API and verifies SHA-256 per transfer:

```sh
python3 ops/bench/transfer_bench.py \
  --url https://<laptop-ip>:47820 --fp <fp> --cert device.crt --key device.key \
  --root home --dir bench --bytes 1073741824 --runs 3 --chunk 8388608 \
  --csv ops/bench/results/palmpc-1g.csv
```

SFTP baseline uses the throwaway account from O-1:

```sh
sftp <user>@<laptop-ip>   # get/put the same generated files, time with `time`
```

Fill the table with sustained MB/s and note any resume/verify timings:

| Size | Transport | Up MB/s | Down MB/s | Notes |
|---|---|---|---|---|
| 1 GB | SFTP | PENDING | PENDING | |
| 1 GB | palmPC | PENDING | PENDING | |
| 5 GB | SFTP | PENDING | PENDING | |
| 5 GB | palmPC | PENDING | PENDING | |
| 10 GB | SFTP | PENDING | PENDING | |
| 10 GB | palmPC | PENDING | PENDING | |

## Chunk / parallelism sweep — PENDING

`transfer_bench.py --chunk {4,8,16,32 MiB}` and 1/2/4 parallel files. Record MB/s,
agent CPU/RSS (`systemctl --user status palmpcd`, `top -p <pid>`), time-to-resume
after killing the hotspot, and SHA-256 verify time.

## Recommendation — PENDING

Set the default chunk size and parallel-file limit here once the sweep is done.
Do not assume HTTPS beats SFTP; both directions must be measured on the same link.
