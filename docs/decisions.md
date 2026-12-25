# Decisions

## 1. Leave launch crashes to expo-updates, and add only what it lacks

A fatal JavaScript error before the first view appears is already handled natively: the update is
marked failed, a working one is launched, and its id goes to the server in the
`Expo-Recent-Failed-Update-IDs` header. This repo adds no crash code. It adds a guard for updates
that get past that point and are still broken: a failed health check, or two starts that never
stayed up for 3 seconds and passed it.

*Why:* expo-updates counts a launch as successful as soon as a view appears, and from then on
never rolls that update back.

*Rejected:* a second crash counter in JavaScript, which cannot run when the bundle fails to
load; `disableAntiBrickingMeasures` with a URL override, which removes the built-in safety to
gain control over which bundle runs.

## 2. Put nothing on screen before the screen itself, and apply updates on a cold start

The guard returns `null` until it has read its stored state, and `App.tsx` has no view or
provider above the screen. Downloaded updates wait for the next cold start.

*Why:* any native view that appears first marks the launch successful, and switches off native
recovery for a crash in the screen. `SafeAreaProvider` without initial metrics did exactly that
(0 of 6 [trials](evidence/first-render-crash-trials.md) rolled back). The same file,
`ErrorRecovery.kt`, also stops listening 10 seconds after content appears, so an update applied
with `reloadAsync()` later in a session is not covered. That last point is from reading the
source; I did not test it.

*Rejected:* a splash spinner; `SafeAreaProvider` with `initialWindowMetrics`, which still failed 2
of 11 trials for a reason I did not find; `reloadAsync()` as soon as an update is downloaded.
`reloadAsync()` is used in one place only, to return to a bundle that already worked.

## 3. Health reports travel on the update request

"Healthy" and "unhealthy" are stored with `setExtraParamAsync`. expo-updates keeps them natively
and sends them with every later update request, next to a random per-install id it already sends.

*Why:* no report endpoint, install id, retry queue or storage library to write. A report made
offline goes out later, and the answer to the same request can carry the fix.

*Rejected:* `POST /health` from JavaScript.

## 4. Roll back by publishing a newer copy of the last good release

The phone launches the newest update it has, so serving the old manifest again does nothing. The
server sends the good release's files under a new id, dated 1 ms after the bad release. With no
good release, it sends the `rollBackToEmbedded` directive. The copy is marked
`extra.rollback`, and the app's guard does not put it on trial.

"Good" means: reached 100%, reported healthy at least once, not halted, failures within the
limit. Being published earlier is not enough.

*Why 1 ms after the bad one:* newer than what the phone must leave, and still older than a fix
published later, so the fix wins.

*Rejected:* dating the copy "now", which would override a fix published before the phone checked
in; waiting for a developer to republish by hand.

## 5. One rollout at a time, by stable hash, with a minimum sample

A phone is in the rollout when `sha256(releaseId:installId) mod 10000 < percent`. A release halts
when more than 20% of its reports are failures and there are at least 10 reports. A failed phone
gets the rollback at once, whatever the totals say.

*Why:* raising 10% to 50% keeps the first group, a new release picks a different first group, and
one unlucky phone cannot stop a release for everyone.

*Rejected:* a random draw on each request, which moves phones in and out; hashing the install id
alone, which makes the same people test every release.
