# release-safety-kit

An over-the-air JavaScript update reaches every phone in minutes, and so does a bad one. This
React Native app and its update server roll a release out to a percentage of installs, stop it
when phones report that it fails, and bring those phones back to the last good version without a
reinstall.

**The update server is a local stand-in written for this demo, not EAS Update or any hosted
service.** It speaks the [Expo Updates protocol](https://docs.expo.dev/technical-specs/expo-updates-1/)
to the real `expo-updates` library. No Expo account is needed. Android only.

| Built into the APK | Good update | Broken update on trial | No network to fix it | Rolled back |
| --- | --- | --- | --- | --- |
| ![Version 1.0](docs/screenshots/01-built-in.png) | ![Version 2.0, health check passed](docs/screenshots/02-good-update.png) | ![Version 2.2 with a NaN total](docs/screenshots/05-broken-update.png) | ![Update is broken](docs/screenshots/06-stuck-offline.png) | ![Version 2.0 again](docs/screenshots/07-rolled-back.png) |

**One thing does not work as you would hope.** After expo-updates rolls back a launch crash, the
screen stays blank until the app is reopened. The good version is already selected, and the next
start shows it, without a reinstall. This is an open bug in `expo-updates` with React Native's new
architecture ([expo/expo#53933](https://github.com/expo/expo/issues/53933)); this repo does not
patch it.

## How it works

```mermaid
flowchart TD
    P[npm run publish:update] -->|expo export| S[(stand-in server)]
    S -->|signed manifest, to a % of installs| N[expo-updates downloads it]
    N -->|next cold start| L{launch}
    L -->|fatal error before first view| R[expo-updates launches a working bundle<br/>and sends the failed id]
    L -->|view appears| G{update guard:<br/>up for 3 s and checks pass?}
    G -->|yes| H[report healthy]
    G -->|check fails, or died on 2 starts| U[report unhealthy, fetch the rollback, reload]
    R --> S
    H --> S
    U --> S
    S -->|over 20% failed, 10 reports or more| X[halt: everyone who got it is sent<br/>the last good version]
```

Who does what:

| Failure | Handled by | Extra code here |
| --- | --- | --- |
| Asset corrupted, signature wrong, other runtime version | expo-updates | none |
| Crash before the first view | expo-updates: rollback and report | none, but see below |
| Starts, but a health check fails | the guard | `src/updates/` |
| Renders, then dies, on every start | the guard, on the third start | `src/updates/` |
| Too many phones failing | the server | `server/releases.ts` |

"Before the first view" is easy to break without noticing. A `SafeAreaProvider` with no initial
metrics draws its own view before the screen renders, so a crash in the screen was no longer
rolled back: 0 of 6 trials ([trials](docs/evidence/first-render-crash-trials.md)). This app puts
nothing above the screen.

| File | What it holds |
| --- | --- |
| `src/updates/session.ts` | the guard's rules: run, trial or roll back |
| `src/updates/health.ts` | the health checks, with a timeout |
| `src/updates/UpdateGuard.tsx` | draws nothing until decided, then runs the trial |
| `server/releases.ts` | rollout bucket, who gets what, when to halt (no I/O) |
| `server/app.ts` | protocol, signing, assets, publish, fault switches for the test |
| `scripts/simulate.ts` | **simulated clients**: HTTP requests under `sim-` install ids |
| `scripts/verify-emulator.ts` | every scenario on a device, asserted against server records |
| `src/demo/faults.ts` | demo only: bakes a release name or a bug into an exported bundle |

## Run and verify

Needs Node 22.18 or newer, the Android SDK and one emulator or device.

```sh
npm ci
npm run setup:keys       # test signing key and certificate, not committed
npm run check            # typecheck and unit tests
npm run build:apk        # release APK with the certificate inside
npm run verify:emulator  # exports the bundles, then runs every scenario on the device
```

To try it by hand:

```sh
npm run server                                   # terminal 1
adb reverse tcp:4105 tcp:4105
npm run publish:update -- 2.0 10                 # export this code, offer it to 10%
npm run publish:update -- --rollout <id> 100     # the id is in the output above
```

`verify:emulator` installs the APK, starts the server with empty state, and uninstalls the app
at the end. Set `DEVICE=<serial>` if several devices are connected.

## What an update cannot fix

An over-the-air update replaces JavaScript and bundled assets. It cannot change:

- native code, a native module, or the React Native or Expo SDK version;
- permissions, the Android manifest, the icon or the package name;
- the update URL or the signing certificate, which are built into the APK.

Those need a new APK with a new `runtimeVersion` (`app.json`). The server offers a phone only
releases with its own runtime version, and expo-updates will not launch another one even if it is
sent: scenario e tests both. The runtime version here is a hand-set string, so **forgetting to
change it after a native change is on you**, and ships JavaScript that may call native code that
is not there. Expo's `fingerprint` policy computes it from the native project instead.

## Measured results

Emulator only: `sdk_gphone64_arm64`, Android 16 (API 36), release APK (arm64, 21 MB), Expo SDK
58.1.5, React Native 0.88.2, expo-updates 58.0.25, Node 25.9.0. One phone-like client (the
emulator), the rest are **simulated**: HTTP requests under `sim-` ids that run no code. Raw
output: [`docs/evidence/`](docs/evidence).

| Scenario | Result |
| --- | --- |
| Control: publish 2.0, restart | downloaded, applied, reported healthy |
| a. 2.1 throws in its first screen | rolled back to 2.0 natively; blank until reopened; server got the failed id from expo-updates' header; same install |
| b. 2.2 shows `$NaN`, server unreachable | "Update is broken", no report yet; after **Try again**: 2.0, report with the failed check |
| b2. 2.3 dies 1 s after rendering | died on 2 starts; third start rolled back without running it |
| c. Simulated clients, 3.0 at 50% | not halted at 2 failed of 10; halted at 3 of 11; raising it refused; the phone was never offered 3.0 |
| d. 2000 simulated ids, 10% then 50% | 201 (10.05%), then 996 (49.80%); all 201 kept |
| e. 5.0 built for runtime 2 | not offered; when forced, the phone downloaded it and did not run it |
| f. 6.0 with a wrong signature | rejected before the bundle was requested; accepted once signed correctly |
| g. 6.0 halted while the phone runs it | phone went back to 2.0 |
| h. Bad first update | server sent `rollBackToEmbedded`; phone back on the APK bundle |

The whole run passed twice in a row. The counts in d change from run to run, because release ids
are random: the [other run](docs/evidence/verify-emulator-previous-run.log) got 203 and 965.

30 unit tests cover the rollout rules, the protocol over real HTTP and the guard. Breaking the
halt limit, the rollback rule, the rollback date and the attempt limit, one at a time, each made a
test fail ([output](docs/evidence/deliberate-break.txt)).

The emulator run also found a bug of mine that the unit tests had missed. Two quick restarts of a
rollback copy made the guard judge it broken, with nothing newer to go to, so the app
[locked itself](docs/evidence/locked-out-rollback-copy.png). Rollback copies are now marked and
never put on trial (`onTrial` in `src/updates/session.ts`).

## Not yet run on a phone

Nothing here has run on real hardware. With a phone on USB debugging:

```sh
npm ci && npm run build:apk
adb devices                                                      # find the phone's serial
DEVICE=<serial> OUT=docs/evidence/phone npm run verify:emulator  # overwrites docs/screenshots
```

The script installs and then uninstalls `com.andirayka.releasesafetykit`. Also worth seeing by
hand on a phone: whether the screen is blank after a native rollback there too, and swiping a new
update away twice within 3 seconds.

## Known limits

- **Blank screen after a native rollback** until the app is reopened
  ([expo/expo#53933](https://github.com/expo/expo/issues/53933)).
- **Only native launch rollback works offline.** For an update that renders and is broken,
  expo-updates has no way to launch the previous one, so the fix has to come from the server.
- **An update that dies is seen twice** before the third start rolls back.
- **False rollbacks are possible.** Closing a new update twice within 3 seconds looks the same as
  two deaths. Online, that phone goes back a version. Offline, it shows "Update is broken" until
  it can reach the server.
- **Health is checked once per update.** A bug that appears after the first 3 seconds, or on
  another screen, needs crash reporting, which is not built here.
- **The guard ships inside the bundle it judges.** A bug in the guard disables it.
- **No authentication.** Anyone who can reach the server can publish, or halt a rollout with
  invented reports. The phone itself can reach `/admin` through `adb reverse`.
- **The failure rate only counts phones that report.** One that never comes back is invisible.
- **One rollout at a time**, one server process, state in a JSON file, no CDN, no patching.
- **`maxUpdatesToKeep` is left at 2.** It is reported that two failing updates in a row can then
  delete the last good one ([expo/expo#55886](https://github.com/expo/expo/issues/55886)). I did
  not try to reproduce it.
- **Cleartext HTTP is enabled** for the local server. Do not ship that.
- **Test signing key.** It is generated on your machine. A real key belongs in a secret store,
  and changing it needs a new APK.

## Docs

[Decisions](docs/decisions.md) · [Interview notes](docs/interview-notes.md)

MIT License.
