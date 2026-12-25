# Interview notes

**1. What does expo-updates already do about a bad update?**
It verifies asset hashes (and signatures when configured), never picks an update with another
runtime version, and recovers from a fatal error that happens before the first view appears: it
marks the update failed, launches a working one and reports the id in a request header. It does
nothing about an update that renders and is wrong. I added only that (`src/updates/session.ts`).

**2. Why does the guard render nothing instead of a spinner?**
The first view that appears is what expo-updates counts as a successful launch. A spinner would
switch off native rollback before the app's real first screen had run. I hit this with
`SafeAreaProvider`, which draws its own view first
(`docs/evidence/first-render-crash-trials.md`). A second catch: after a native rollback the screen
stays blank until reopened, an open bug I found in my run and matched to expo/expo#53933.

**3. What if the update dies before your health check runs?**
The guard writes "started, attempt n" to native storage before it mounts the app. After two
unconfirmed starts it does not mount the app at all and rolls back (`plan` in `session.ts`).
The cost: two visible crashes, and someone who kills the app twice within 3 seconds gets a
false rollback.

**4. What if the bug is in the guard itself?**
Then the guard cannot help: it ships inside the bundle it judges. A crash before the first view
is still caught natively. Anything else needs a fixed update, which the native updater downloads
on launch without JavaScript, or a store release. So the guard is small and has no dependency
on app code except the checks (`src/updates/health.ts`).

**5. Why not roll back by serving the previous manifest again?**
The phone launches the newest update on its disk, so an older one is ignored. The server sends
the old files under a new id dated just after the bad release (`offer` in
`server/releases.ts`).

**6. What cannot be fixed over the air?**
Anything in the APK: native code and native modules, the React Native and Expo SDK versions,
permissions, the manifest, the update URL and the signing certificate. Those need a new build
and a new runtime version; the old runtime keeps getting only updates built for it. See "What an
update cannot fix" in the README.

**7. What does code signing protect against here?**
A manifest or directive that someone without the private key changed or made, even if they
control the server or the connection. It does not help if the key leaks, and it says nothing
about whether the signed code works. The signature covers the asset hashes, so it covers the
bundle (`server/protocol.ts`).

**8. What is weak about this halt rule?**
The health reports are not authenticated, so anyone can halt a rollout with invented ones.
Phones that crash so early that they never reach the server are missing from the count. Ten
reports and 20% are demo values, not a statistical test. A real service would authenticate
reports, compare against the previous release's failure rate and alert a person
(`DEFAULT_POLICY` in `server/releases.ts`).
