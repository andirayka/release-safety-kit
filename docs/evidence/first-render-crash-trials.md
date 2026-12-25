# A crash in the first screen: when does expo-updates roll it back?

Emulator only, release APKs, 2026-12-25, expo-updates 58.0.25, React Native 0.88.2. Each trial
published an update that throws while rendering the first screen, then started it from a cold
start. "Rolled back" means the log showed `launching new update` or `falling back to older
update`; "crashed" means `could not recover from error, crashing`. The counts were read from
logcat during development, not produced by `verify:emulator`.

| What sits above the screen | Rolled back | Crashed |
| --- | --- | --- |
| `<SafeAreaProvider>` | 0 | 6 |
| `<SafeAreaProvider initialMetrics={initialWindowMetrics}>` | 9 | 2 |
| nothing | 3 | 0 |

`SafeAreaProvider` without initial metrics renders its own native view first and its children
after a native event. expo-updates has counted the launch as successful by then. I did not find
out why two trials with initial metrics crashed, so this app does not use the provider.

A crash while the bundle loads (a `throw` at module scope) was tried once and rolled back.

In every trial that rolled back and whose screen was checked, the screen was blank until the app
was reopened. That is [expo/expo#53933](https://github.com/expo/expo/issues/53933), open when
this was written.
