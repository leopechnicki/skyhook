# Emulator smoke test - vc4 / 1.1.2 (2026-12-24 and 25)

Same AVD as `EMULATOR_TEST_2026-09-25.md` (`skyhook_api35`, API 35 google_apis
x86_64, 1080x2400, WebView 124). Screenshots are kept outside the repo in
`~/.skyhook/shots/vc4/` (sha256 prefixes below). **Not tested on a real phone.**

| Build | sha256 |
|---|---|
| **Final** `skyhook-1.1.2-vc4-release-signed.aab` (from `34f25e5`, the Play upload) | `73b1734a483f155a7f6ae5b51cf5b97b0574d8eb28c4cb7dfe810ce9a9fcb128` |
| Final `skyhook-1.1.2-vc4-release-universal.apk` (bundletool `--mode=universal` from that AAB, same upload key) | `3a830a48eb5f0d39845837fcd934213250f9f1d9a7b06b997ac8269b8f248b01` |

Build checks (`~/.skyhook/build_signed_vc4.log`): `jarsigner -verify` ->
`jar verified.`; `bundletool validate` exit 0; versionCode 4, versionName
1.1.2, min 24 / target 36; **0** matches for `AD_ID|BILLING|ADSERVICES`; signer
certificate `e79b258c...268d` (same upload key as vc2 and vc3); the 18 web
files in the bundle are identical to the commit.

## Final release build (production config, guest, never signed in)

| Frame | sha256 prefix | What it shows |
|---|---|---|
| `r1_title` | `3fd55c69f6749085` | Title: three buttons, readable captions, touch wording. |
| `r2_board` | `39a7655fdf6304f1` | LEADERBOARD as a guest: production board over TLS, 9 rows. |
| `r3_signin` | `e6d97f422c0d7f0b` | The sign-in line opens the SIGN IN form; no run starts. |
| `r4_kbd` | `d73b10e1890e877c` | The form with the phone keyboard up: both fields and the button stay above it. Nothing was typed or sent. |
| `q1_ship` | `3abfc85ba035ec69` | YOUR SHIP with every colour, RESET and DONE visible (3 of 3 cold starts). |
| `q4_done` | `eef6bf7222664eea` | DONE returns to the title. |
| `r6_run` | `84b027d452db56bb` | A live run from real `adb shell input tap`: score 38, 83 m. |

`logcat`: 0 `FATAL EXCEPTION`.

## Seen only on the first vc4 build (same screens, before the fix below)

Game over with the tip that matches the body the ship left and its three
buttons; the game-over sign-in button opening the form without starting a run;
"Forgot password?"; the touch pause screen ("TAP TO RESUME").

## Bug found and fixed here

In this WebView the late click of the tap that opens a panel is a
`PointerEvent` with `detail` 0, so the guard in `js/ui_ship.js` and
`js/ui_online.js` took it for a keyboard click. On the first opening after a
start it could land on RESET in YOUR SHIP. Fixed in `34f25e5`; regression check
in `test/screens.mjs`; on the emulator the colour survives 3 of 3 cold starts
(debug build, events read over the Chrome DevTools Protocol).

## Emulator note

Emulator 37.3.10 sometimes freezes at 0 % CPU after an app launch. The old
1.1.1 build freezes it the same way, so it is not this release. The most stable
flags were `-cores 2 -gpu swiftshader_indirect
-feature -Vulkan,-VirtioSndCard,-GLDirectMem`.
