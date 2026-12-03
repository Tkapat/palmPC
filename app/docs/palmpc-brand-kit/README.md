# palmPC brand kit

## The mark
A lowercase **p** drawn like a git graph / file tree.
- The **stem** is the trunk of the tree. Its bottom **root node** is your laptop's file system.
- The **bowl** is a branch that loops back into the trunk.
- The **tangerine node** on the bowl is "the file in transit" (the Dot). It is the only accent in the logo.
- In the lockup the mark *is* the "p" of **palmPC**. Stroke weight (12 on the 128 grid) matches Nunito Bold stems.

## Colours
| Name | Hex | Use |
|---|---|---|
| Black | #0B0B0C | app background, icon background |
| Cream | #F4EEDF | "white" (never use pure white), mark and text on dark |
| Tangerine | #FF8A4C | the Dot, primary highlight on dark |
| Paper | #F6F0E1 | light-theme background |
| Ink | #16150F | mark and text on light |
| Tangerine (on cream) | #F26A2E | the Dot on light; use #B8420C when orange is used as text on cream |
See `colors.json`.

## Folders
- `logo/` — app icons (dark/light squircle, 1024), favicon, mark (on dark, on light, mono `currentColor`), wordmark, horizontal lockup, banners (1280x640).
- `png/` — ready PNG exports (icons 1024/512/192/32, marks, lockups, banners).
- `android/res/` — **drop-in** Android resources (see below).
- `icons/` — 59 UI icons, 24 px grid, 1.75 stroke, round caps. `currentColor` strokes; elements with `class="dot"` are the tangerine accent (#FF8A4C).
- `illustrations/` — 10 line-art illustrations (240x180): searching, connected, offline, empty-folder, drop-here, split-screen-guide, transfer-done, permission, empty-trash, no-results.
- `patterns/dots.svg` — quiet dot-grid tile for backgrounds.
- `alt/` — alternate concept: literal file-tree mark (not the chosen logo; fine as a "files" glyph).
- `preview/` — contact sheets of everything.

## Android wiring
1. Copy `android/res/*` into `app/android/app/src/main/res/` (merge folders).
2. `AndroidManifest.xml`: `android:icon="@mipmap/ic_launcher"` and `android:roundIcon="@mipmap/ic_launcher_round"`.
   The adaptive icon includes a **monochrome** layer for Android 13+ themed icons.
3. Splash (Android 12+ theme): `windowSplashScreenBackground=@color/ic_launcher_background`, `windowSplashScreenAnimatedIcon=@drawable/ic_splash_logo`.
4. Notifications: `setSmallIcon(R.drawable.ic_stat_palmpc)` (alpha-only silhouette) and `setColor(0xFFFF8A4C.toInt())`.
5. Play/store listing icon: `android/playstore-icon-512.png` (full-bleed square; the store applies its own mask).
6. Delete any default `mipmap-*/ic_launcher*.webp` that conflicts with the PNGs.

## React Native usage
- Use `react-native-svg` (+ `react-native-svg-transformer`) to import SVGs as components. Replace `currentColor` with the theme text colour and tint `.dot` elements with the accent token.
- Icons are monoline: never fill them; to show an "active" state, tint the `.dot` or the whole icon with the accent.
- Illustrations use cream strokes on transparent; on the light theme swap #F4EEDF → #16150F and #6F6B5F → #9A937F, #141416 → #FFFBF0, #FF8A4C → #F26A2E.

## Usage rules
- Clear space around the mark/lockup: at least the diameter of the root node (≈ one stem width x 2).
- Minimum size: mark 16 dp, lockup 96 dp wide. At 24 dp or less use the mono mark or the notification glyph.
- Do not recolour the tangerine node, add gradients, shadows or outlines, rotate or stretch the mark, or place it on busy images.
- Wordmark text is converted to outlines (Nunito Bold, SIL Open Font License), so no font install is needed for the logo files.
