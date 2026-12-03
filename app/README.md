# palmPC for Android

The palmPC Android app: browse, search and move files between your phone and your
laptop over your own Wi-Fi. No cloud, no account, no cable.

This document is the app-side source of truth for the current working state. It
is written for whoever picks the app up next (and for the protocol owner). For the product overview see `../README.md`; for protocol details see
`../protocol/`.

**Snapshot:** 2026-12-03 · versionName `1.0` · React Native 0.88.1 (New
Architecture) · Kotlin native layer · minSdk 24 / targetSdk 36 · release APK
built and installed on the test device (a test device, Android 16).

---

## 1. What the app does today

- **Discovery and pairing** — finds the laptop with a UDP beacon and mDNS, or by
  manual `host[:port]`; pins the laptop certificate; one-time QR/link pairing
  with a 6-digit SAS.
- **Two browsers in one app** — *Laptop* (the agent's roots) and *Phone* (this
  device's storage), each remembered independently and switchable from the
  bottom bar.
- **Universal search** — searches every laptop root, not just the open folder;
  result order is relevance-first (see §5).
- **File management** — open/preview, create folder, rename, copy, move,
  delete (trash), upload, share, multi-select, sort, list/grid views.
- **Transfers** — upload/download queues with progress, conflicts, pause/cancel
  and a persistent mini-bar; the queue lives in Kotlin/Room, not JS.
- **Drag and drop** — in-app multi-touch drag (hold with one finger, navigate
  with the other, release, then choose **Move** or **Copy**), plus external
  drops from Gallery/Files into palmPC (also Move/Copy).
- **Phone storage usage** — the header shows `<free> free of <total>` for the
  active laptop root and for internal phone storage.
- **Small-screen/one-hand UX** — floating header, collapsible on scroll,
  selection mode with icon-only actions, pull-to-refresh, hardware-back
  navigation up the folder tree.

Known gaps are listed in §11.

---

## 2. Requirements and build

### Toolchain

- Node.js ≥ 22.11
- JDK 17+ and Android SDK 36 (build tools 36.0.0)
- A physical Android device or emulator (USB debugging on)

### Install JS deps

```sh
cd app
npm install
```

### Development (Metro + debug build)

```sh
# terminal 1
npm start

# terminal 2 — set up port forwarding once per connection
adb reverse tcp:8081 tcp:8081
npm run android
```

`adb reverse` is required for the debug build to reach Metro over USB. Without
it the app opens to a blank/red screen.

### Release build (bundled JS, no Metro)

```sh
cd app/android
./gradlew assembleRelease
adb install -r app/build/outputs/apk/release/app-release.apk
```

The release build currently signs with the checked-in debug keystore (see
`android/app/build.gradle`). That is fine for internal testing, **not** for
Play Store distribution; replace `signingConfigs.release` before publishing.

### Gates

```sh
npm run typecheck     # tsc --noEmit
npm run lint          # eslint (0 errors expected; a few inline-style warnings are known)
npm test              # Jest: 12 suites / 59 tests
cd android && ./gradlew testDebugUnitTest    # 22 JVM tests incl. crypto/pairing vectors
cd android && ./gradlew connectedDebugAndroidTest  # 4 instrumented tests
```

`git diff --check` is part of the review routine (no trailing whitespace).

---

## 3. Architecture

```
┌──────────────────────────── React Native (TypeScript) ────────────────────────────┐
│ App.tsx  ── native event bridge ──┬─ state/ (zustand stores)                       │
│   screens: LaptopScreen, PhoneScreen, SearchScreen, Transfers, Settings, pairing   │
│   api/: REST client, searchEverywhere (BFS fan-out), types                        │
│   features/: browser ops, drag/drop, transfers, incoming (share/drop)              │
└───────────────────────────────────┬───────────────────────────────────────────────┘
                                    │ TurboModule (codegen: PalmPCSpec)
┌───────────────────────────────────┴──────────── Kotlin native ─────────────────────┐
│ PalmNetModule  — pinned mTLS HTTP, discovery, pairing, storage, transfers          │
│ net/ (PalmNet, PalmHttpException)  security/ (pinning)  pairing/  discovery/       │
│ storage/  — phone FS (+ StatFs), incoming cache, file provider                     │
│ transfer/ — Room-backed queue + WorkManager-style worker                           │
│ MainActivity — system drag listener (internal + external), share intent intake      │
└───────────────────────────────────┬───────────────────────────────────────────────┘
                                    │ pinned mTLS REST + events (protocol/)
                              palmpcd (Rust agent, repo root)
```

Key rules:

- **File bytes never cross the JS bridge.** JS passes paths, URIs, roots and
  metadata; Kotlin streams bytes (uploads/downloads/local copy/thumbnails).
- **Transfers are native.** The queue is Kotlin + Room so it survives JS
  reloads and backgrounding.
- **Every HTTP call is pinned.** `PalmNet` calls `PalmPinning`; there is no
  trust-all path, not even in debug.
- **The key lives only in Android Keystore.** Pairing stores key/agent_id/
  fingerprint in `PairedStore`; the private key never leaves the Keystore.

### Source map

| Path | Purpose |
| --- | --- |
| `src/App.tsx` | Navigation root, global native-event bridge, DropPrompt host |
| `src/features/connect/LaptopScreen.tsx` | Laptop browser: list/grid, search, selection, upload, jobs |
| `src/features/browser/PhoneScreen.tsx` | Phone browser and phone↔laptop send/receive |
| `src/features/browser/SearchScreen.tsx` | Full search results screen (universal search) |
| `src/api/client.ts` | Typed REST client over the native transport |
| `src/api/searchEverywhere.ts` | Per-root/per-folder BFS search + relevance ranking |
| `src/features/drag/` | Drag store, drop zones, destination resolution, Move/Copy sheet |
| `src/features/browser/crossTransfer.ts` | Batch specs for upload/download/incoming |
| `src/features/transfers/` | Queue UI, conflicts, mini-bar |
| `src/state/` | Zustand stores: connection, clipboard, selection, jobs, transfers, incoming, drag, browsers |
| `src/components/FileRow.tsx`, `FileGrid.tsx` | Row/tile rendering, subtitles, drop targets |
| `src/theme/` | Palette, spacing, typography, glass tokens, ThemeProvider |
| `src/i18n/strings.ts` | All user-facing copy (single place to edit) |
| `android/app/src/main/java/app/palmpc/` | Kotlin layer (see the tree above) |
| `android/app/src/main/java/app/palmpc/bridge/PalmNetModule.kt` | TurboModule implementation |
| `android/app/src/main/java/app/palmpc/storage/PalmStorage.kt` | Phone FS, roots + `StatFs` usage |
| `android/app/src/main/java/app/palmpc/storage/IncomingSources.kt` | Share/drop cache, drag permissions, cleanup |
| `android/app/src/main/java/app/palmpc/MainActivity.kt` | Drag target, share intake, dp coordinate bridge |

---

## 4. Connection, pairing and security

1. **Discovery** — `DiscoveryController` listens to the UDP `47821` beacon and
   `_palmpc._tcp` mDNS, then health-checks `/v1/info` over pinned TLS. Manual
   entry (`host[:port]`) always works. `NEEDS_REPAIR` is raised if `agent_id` or
   fingerprint changes.
2. **Pairing** — the app parses the `palmpc://pair` URI (camera QR not wired
   yet, paste/link is), computes the HMAC proof and SAS natively, then calls
   `POST /v1/pair` with a 150 s timeout. The SAS is shown on both devices.
3. **Storage of trust** — `PairedStore` keeps `agent_id`, fingerprint and the
   Keystore alias. On launch the app auto-discovers when permissions allow.
4. **Transport** — a custom `PalmNet` + `PalmPinning` stack; certificate
   mismatches fail closed. No cleartext fallback.
5. **Screen capture** — pairing/QR/SAS screens call `setSecureScreen(true)`
   (`FLAG_SECURE`).

Security invariants that must not regress:

- no trust-all TLS, even debug;
- Keystore-only private key;
- no file bytes on the JS bridge;
- destructive actions (delete, move) always confirm; a move deletes the source
  only after the copy is verified.

---

## 5. Universal search and ranking

The agent's own search walk is depth-first and stops at a visited-file budget.
On a large home directory it can exhaust the budget inside one subtree before it
reaches a real match (observed: `q=palm` from Home returned `truncated=true`
with 0 hits, while `q=palm` under `me` found the file). The app therefore does
its own walk:

- `searchEverywhere.ts` fans out breadth-first, root by root: it lists each
  folder (`/v1/list`) and recurses into child folders, concurrency 10.
- Budget: 6000 folders / 20 s, with progressive `onPartial` results so rows
  appear while the walk continues. A `truncated` flag is surfaced in the UI.
- Hits are deduped by `root + path`.

Ranking (`score`/`rankHits`), best first:

1. exact name match (`me`)
2. exact stem match (`me.pdf` for `me`)
3. name or stem starts with the query
4. word-boundary prefix (`folio_me`)
5. substring anywhere
6. ties: shorter name first, then shallower path

Search mode **must not** be re-sorted by the browser's Name/Date sort — that was
what used to bury an exact `me` folder behind `Document`. Every search row shows
its parent path (`Home / me/IDA`) so duplicate names are distinguishable.
Opening a hit uses the hit's own root.

If the agent later makes its search breadth-first or raises the budget, the app
fan-out can be reduced.

---

## 6. Drag and drop

### Internal (in-app) drag — multi-touch by design

Uses **Android's system drag** (`startDrag` on the decor view), not a JS gesture,
so the app stays fully interactive while a drag is held:

1. Long-press an item (or a selection) to start a drag; a custom shadow follows
   the pointer.
2. With the other hand, scroll, open folders, switch Laptop/Phone or search.
3. Folder rows/tiles highlight as drop zones; empty space targets the folder
   currently viewed.
4. Release → **Move or copy?** sheet → the job/transfer runs, selection clears,
   both browsers refresh.

Implementation notes:

- `MainActivity` attaches a decor-view `OnDragListener`; drag coordinates are
  converted from px to dp (`/ displayMetrics.density`) before hitting JS drop
  zones measured with `measureInWindow` (dp).
- Internal drags are tagged with `InternalDrag.sessionId`. Samsung hands
  `null` `ClipData` at `ACTION_DRAG_STARTED`, so the listener accepts
  optimistically and decides at `ACTION_DROP` whether it was internal.
- `PalmNetModule.startDrag` starts the system drag; `drag/started|position|
  dropped|ended` events feed `src/state/drag.ts`.

### External drop (Gallery, Files, other apps)

`MainActivity.handleDrop` requests `DragAndDropPermissions`, extracts content
URIs from the clip item's `uri`, text, `intent.data`/`EXTRA_STREAM` (Samsung
Gallery uses item text), and `IncomingSources.receive` streams the bytes into
app cache immediately. The batch keeps the drag permission so a **Move** can
later delete the originals; **Copy** only drops the cache.

`DropPrompt` offers both actions for external drops. If the source app's grant
is read-only, the copy succeeds and the toast notes that the originals were
kept. External batches expire from cache automatically; `sourcesFinish` /
`sourcesDiscard` clean up explicitly.

Test recipe for external drag (needs two apps in split screen):

1. Open palmPC on one side, Gallery on the other.
2. Navigate palmPC to the destination folder.
3. Long-press a photo in Gallery and drag into the palmPC half.
4. Release → **Move or copy?** with the destination label.
5. Pick one; verify the file in palmPC and (for Move) that the Gallery copy is
   gone.

---

## 7. Transfers, jobs and conflicts

- **Laptop-side copy/move/rename/delete/mkdir** run as agent jobs
  (`createJob` + `getJob` polling). The UI tracks them through `state/jobs.ts`.
- **Phone↔laptop** transfers go through the native engine
  (`transfersEnqueue`), Room-backed, with progress events
  (`transfer/batch|item|items|conflict|finished|cleared`).
- **Phone↔phone** operations use `copyLocal` (a move deletes the source only
  after a successful copy; failures are counted and kept).
- **Conflicts** are surfaced by `ConflictHost`; the drop path uses `rename`
  (never overwrite).
- Share-sheet and external-drop batches are linked to a transfer via
  `state/incoming.ts`; the cache is released only when the batch finishes.

---

## 8. Screens

| Screen | Highlights |
| --- | --- |
| **Laptop** | Root chips (Home/Shared/…), search + filters, sort, list/grid, storage usage, multi-select, upload, send, pull-to-refresh, folder drop zones |
| **Phone** | Root chips (Internal storage/Downloads/…), search, storage usage, list/grid, multi-select, send to laptop, delete/rename/copy/move, folder drop zones |
| **Search** | Universal results with path subtitles, type filters, opens with the hit's root |
| **Transfers** | Active/finished filters, progress, cancel, clear finished |
| **Settings** | Connection, pairing, theme, haptics, secure screen, about |
| **Pairing / Manual connect** | QR/link paste, SAS confirmation, manual `host:port` |
| **Incoming** | Share/drop intake with destination choice (external drops now use the Move/Copy sheet instead of always landing here) |

Navigation is a bottom tab bar (Laptop, Phone, Transfers, Settings) plus a
native stack for detail screens. Hardware **Back** is handled in-browser:
close search → leave selection → go up one folder → only then leave the screen.

---

## 9. Theming and motion

- Two palettes: near-black `dark` (default) and cream `light`; no pure white.
- Glass is limited to the header, floating dock, FABs and transfer mini-bar.
- Motion uses Reanimated; `useReduceMotion` respects the system setting.
- All strings live in `src/i18n/strings.ts`; the theme test and contrast script
  guard palette changes.

---

## 10. Testing

- `__tests__/` — Jest suites for API client, search ranking, formatting, theme,
  mock native module, etc. (12 suites / 59 tests).
- `android/app/src/test/` — 22 JVM tests, including all fingerprint/HMAC/SAS/
  beacon vectors and pairing/TLS cases.
- `android/app/src/androidTest/` — 4 instrumented tests (run on a device).
- Live smoke checklist used this cycle: pair/connect, browse both roots, search
  `me` (exact folder first), deep search (`Drag`), grid/list, rename/copy/move/
  delete, upload, transfer + conflict, internal drag between two folders,
  Gallery drop into palmPC, storage usage on both browsers, back navigation.

The app was manually verified against the live daemon at
`/home/user/.config/palmpc/config.toml` (roots `home`, `shared`).

---

## 11. Known limitations / next steps

- **Camera QR pairing** is not wired; the pairing link is pasted.
- **Release signing** uses the debug keystore; replace before distribution.
- **Search budget**: the BFS fan-out is a workaround for the agent's visited
  budget; if the agent changes search semantics, simplify `searchEverywhere.ts`.
- **External Move** depends on the source app granting deletable URIs; some apps
  only grant read, in which case the original is kept and the UI says so.
- **iOS** is scaffolded but not implemented; the native layer is Android-only.
- **mdns/UDP discovery** needs the local-network permission on Android 13+;
  manual connect remains the fallback.
- **Multi-window** is supported but the app assumes it owns the drag session;
  very aggressive OEM task killers can still stop background transfers (the
  queue resumes from Room on next launch).

---

## 12. Working with the rest of the repo

- `../protocol/` — protocol spec, OpenAPI and test vectors.
- `../agent/` — the Rust daemon `palmpcd`.
- `../ops/` — install, firewall, reference client and test harness.

Each directory has its own owner; keep changes scoped to `app/` and coordinate
cross-cutting protocol changes through the protocol spec.
