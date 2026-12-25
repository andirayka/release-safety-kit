// Installs the release APK on one device and runs every failure against a fresh update server.
// Assertions read the server's records and the screen. Screenshots go to docs/screenshots.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { offeredTo, request, simulatedIds } from './simulate.ts';

const PKG = 'com.andirayka.releasesafetykit';
const PORT = 4105;
const SERVER = `http://127.0.0.1:${PORT}`;
const APK = 'android/app/build/outputs/apk/release/app-release.apk';
const OUT = process.env.OUT ?? 'docs/evidence';
const SHOTS = 'docs/screenshots';

const device = process.env.DEVICE ?? process.env.ANDROID_SERIAL
  ?? execFileSync('adb', ['devices'], { encoding: 'utf8' }).match(/^(\S+)\tdevice$/m)?.[1];
if (!device) throw new Error('No device found.');
if (!existsSync(APK)) throw new Error('No release APK. Run: npm run build:apk');
if (await fetch(`${SERVER}/admin/state`).then(() => true, () => false)) {
  throw new Error(`Port ${PORT} is in use. Stop that server first.`);
}

mkdirSync(OUT, { recursive: true });
mkdirSync(SHOTS, { recursive: true });
const logFile = join(OUT, 'verify-emulator.log');
writeFileSync(logFile, '');
const say = (line = '') => {
  console.log(line);
  appendFileSync(logFile, `${line}\n`);
};
const check = (ok: unknown, what: string) => {
  if (!ok) throw new Error(`FAILED: ${what}`);
  say(`  ok  ${what}`);
};
const step = (title: string) => say(`\n== ${title}`);

// --- device -------------------------------------------------------------------------------
const adb = (...args: string[]) =>
  execFileSync('adb', ['-s', device, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 2 ** 26 });
const stop = () => adb('shell', 'am', 'force-stop', PKG);
const start = () => adb('shell', 'am', 'start', '-n', `${PKG}/.MainActivity`);
const restart = () => (stop(), start());
const running = () => {
  try {
    return adb('shell', 'pidof', PKG).trim() !== '';
  } catch {
    return false;
  }
};
const installedAt = () => adb('shell', 'dumpsys', 'package', PKG).match(/firstInstallTime=(.+)/)![1].trim();
const prop = (name: string) => adb('shell', 'getprop', name).trim();

function hierarchy(): string {
  try {
    adb('shell', 'uiautomator', 'dump', '/sdcard/rsk.xml');
    return adb('shell', 'cat', '/sdcard/rsk.xml');
  } catch {
    return ''; // the screen is changing; the caller retries
  }
}

async function until<T>(what: string, probe: () => T | Promise<T>, timeoutMs = 45_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`FAILED: timed out waiting for ${what}`);
    await sleep(400);
  }
}

async function see(...texts: string[]) {
  await until(`the screen to show ${texts.join(' + ')}`, () => {
    const xml = hierarchy();
    return texts.every((t) => xml.includes(t));
  });
  say(`  ok  screen shows: ${texts.join(' | ')}`);
}

async function tap(label: string) {
  const [, x1, y1, x2, y2] = (await until(`a "${label}" button`, () =>
    hierarchy().match(new RegExp(`text="${label}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`)))) as string[];
  adb('shell', 'input', 'tap', String((+x1 + +x2) / 2), String((+y1 + +y2) / 2));
}

function screenshot(name: string) {
  writeFileSync(join(SHOTS, `${name}.png`), execFileSync('adb', ['-s', device!, 'exec-out', 'screencap', '-p'], { maxBuffer: 2 ** 25 }));
}

// --- server -------------------------------------------------------------------------------
const dataDir = mkdtempSync(join(tmpdir(), 'rsk-'));
// The server writes straight to this file. The adb calls here are synchronous, so log lines
// arriving through a pipe would not be read in time.
const serverLog = join(OUT, 'verify-server.log');
writeFileSync(serverLog, '');
const serverLines = () => readFileSync(serverLog, 'utf8').split('\n');
let server: ReturnType<typeof spawn> | undefined;

async function startServer() {
  const out = openSync(serverLog, 'a');
  server = spawn('node', ['server/main.ts'], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: join(dataDir, String(Date.now())), TEST_HOOKS: '1' },
    stdio: ['ignore', out, out],
  });
  closeSync(out);
  await until('the server', () => call('/admin/state').then((r) => r.ok, () => false));
}

async function stopServer() {
  if (!server) return;
  const closed = new Promise((done) => server!.once('close', done));
  server.kill();
  await closed;
  server = undefined;
}

type Stats = { served: number; healthy: number; failed: number };
type Summary = {
  releases: { id: string; label: string; halted: { failed: number; reported: number } | null; stats: Stats }[];
  installs: Record<string, { served: string[]; reports: Record<string, { result: string; reason?: string }> }>;
};
// One connection per call: while adb blocks this process, the server closes idle connections,
// and fetch would then reuse a dead one.
const call = (path: string, init?: RequestInit) =>
  fetch(SERVER + path, { ...init, headers: { connection: 'close' } });
const state = (): Promise<Summary> => call('/admin/state').then((r) => r.json() as Promise<Summary>);
const post = async (path: string, body: object) => {
  const response = await call(path, { method: 'POST', body: JSON.stringify(body) });
  return { ok: response.ok, body: (await response.json()) as any };
};
const faults = (body: object) => post('/_test/faults', body);

async function publish(label: string, variant: string, options: { percent?: number; runtimeVersion?: string } = {}) {
  const { ok, body } = await post('/admin/releases', { dir: resolve('dist', variant), label, ...options });
  if (!ok) throw new Error(`publish failed: ${JSON.stringify(body)}`);
  say(`  publish "${label}" at ${options.percent ?? 100}% (runtime ${options.runtimeVersion ?? '1'})`);
  return body as { id: string; launchAsset: { hash: string } };
}

/** Log lines written from now on. */
const mark = () => {
  const from = serverLines().length - 1;
  return () => serverLines().slice(from);
};
let installId = '';
const logged = (lines: () => string[], ...parts: string[]) =>
  lines().find((l) => parts.every((p) => l.includes(p)));
const downloaded = (lines: () => string[], label: string) => logged(lines, `ASSET install=${installId}`, `"${label}"`);

async function reportOf(releaseId: string, result: string) {
  const outcome = await until(`a "${result}" report`, async () => {
    const found = (await state()).installs[installId]?.reports[releaseId];
    return found?.result === result ? found : undefined;
  });
  say(`  ok  server recorded ${result} for this phone${outcome.reason ? `: ${outcome.reason}` : ''}`);
  return outcome;
}

/** The app downloads in the background at launch; the next cold start runs what it got. */
async function fetchOnLaunch() {
  restart();
  await see('Update downloaded. Applies on next start.');
}

async function install() {
  try {
    adb('uninstall', PKG);
  } catch {}
  adb('install', APK);
  adb('reverse', `tcp:${PORT}`, `tcp:${PORT}`);
}

// --- scenarios ----------------------------------------------------------------------------
async function run() {
  say(`date: ${new Date().toISOString()}`);
  say(`device: ${prop('ro.product.model')}, Android ${prop('ro.build.version.release')}, API ${prop('ro.build.version.sdk')}, emulator=${prop('ro.boot.qemu')}`);
  say('build: release APK. Update server: local stand-in. Install ids starting with sim- are simulated clients.');

  await startServer();
  await install();
  const firstInstall = installedAt();

  step('0. Control: nothing published, the bundle inside the APK runs');
  let lines = mark();
  start();
  await see('Version 1.0', 'Built into the app', 'Total $25.00');
  const first = await until('the first update request', () => logged(lines, 'OFFER install=', '-> nothing'));
  installId = first.match(/install=(\S+)/)![1];
  say(`  this phone's install id: ${installId}`);
  screenshot('01-built-in');

  step('1. Control: a good update is downloaded and applied');
  const r20 = await publish('2.0', '2.0-good');
  lines = mark();
  await fetchOnLaunch();
  check(downloaded(lines, '2.0'), 'the phone downloaded the 2.0 bundle');
  restart();
  await see('Version 2.0', 'Over-the-air update', 'Health check passed');
  await reportOf(r20.id, 'healthy');
  screenshot('02-good-update');

  step('a. An update that crashes at launch (recovery is expo-updates, not app code)');
  const r21 = await publish('2.1', '2.1-crash-at-launch');
  await fetchOnLaunch();
  adb('logcat', '-c');
  restart();
  const recovery = /DEMO crash at launch|UpdatesErrorRecovery|ErrorRecovery: exception/;
  const crash = await until('expo-updates to fall back', () => {
    const log = adb('logcat', '-d').split('\n').filter((l) => recovery.test(l)).map((l) => l.slice(0, 240)).join('\n');
    return /launching new update|falling back to older update|could not recover/.test(log) ? log : '';
  });
  writeFileSync(join(OUT, 'logcat-crash-recovery.txt'), `${crash}\n`);
  check(crash.includes('DEMO crash at launch'), 'logcat shows the 2.1 bundle really did crash');
  check(!crash.includes('could not recover'), 'expo-updates fell back to a working update');
  await sleep(6000);
  check(running(), 'the process is still alive');
  // Known upstream bug (expo/expo#53933): the relaunched bundle has no surface to draw into.
  // Recorded rather than asserted, so this run keeps working when it is fixed.
  const visible = hierarchy().includes('Version 2.0');
  say(`  note screen 6 s after the fallback, same process: ${visible ? 'Version 2.0' : 'blank (expo/expo#53933)'}`);
  screenshot('03-after-fallback-same-process');
  restart();
  await see('Version 2.0', 'Total $25.00');
  const native = await reportOf(r21.id, 'failed');
  check(native.reason === 'launch crash (expo-updates)', 'the report came from expo-updates\' own failed-update header');
  check(installedAt() === firstInstall, `no reinstall (firstInstallTime still ${firstInstall})`);
  screenshot('04-recovered-after-reopen');

  step('b. An update that launches but fails its health check, with the server unreachable');
  const r22 = await publish('2.2', '2.2-bad-total');
  await fetchOnLaunch();
  await faults({ offline: true });
  lines = mark();
  restart();
  await see('Version 2.2', 'Total $NaN', 'Checking this update');
  screenshot('05-broken-update');
  await see('Update is broken', 'cart total: wrong result');
  check(logged(lines, `OUTAGE dropped a request from install=${installId}`), 'the outage really happened');
  check(!(await state()).installs[installId].reports[r22.id], 'the server has no report yet');
  screenshot('06-stuck-offline');
  await faults({ offline: false });
  await tap('Try again');
  await see('Version 2.0', 'Total $25.00');
  const unhealthy = await reportOf(r22.id, 'failed');
  check(unhealthy.reason === 'cart total: wrong result', 'the report says which check failed');
  screenshot('07-rolled-back');

  step('b2. An update that renders, then dies (expo-updates counts that launch as a success)');
  const r23 = await publish('2.3', '2.3-dies-after-first-screen');
  await fetchOnLaunch();
  adb('logcat', '-c');
  for (const attempt of [1, 2]) {
    restart();
    await until(`start ${attempt} of 2.3 to appear`, running);
    await until(`start ${attempt} of 2.3 to die`, () => !running(), 30_000);
    say(`  ok  start ${attempt}: the process died`);
  }
  check(adb('logcat', '-d').includes('DEMO crash after first screen'), 'logcat shows why');
  check(!(await state()).installs[installId].reports[r23.id], 'expo-updates reported nothing for it');
  restart();
  await see('Version 2.0', 'Total $25.00');
  const died = await reportOf(r23.id, 'failed');
  check(died.reason === 'did not stay up, 2 starts', 'the third start rolled back without running it');
  stop();

  step('c. Simulated clients push the failure rate over the limit; the server halts');
  const r30 = await publish('3.0', '2.1-crash-at-launch', { percent: 50 });
  const cohort = await offeredTo(SERVER, r30.id, simulatedIds('c', 60));
  say(`  ${cohort.length} of 60 simulated clients are in the 50% rollout`);
  const release30 = async () => (await state()).releases.find((r) => r.id === r30.id)!;
  const send = (id: string, key: 'healthy-update' | 'unhealthy-update') =>
    request(SERVER, id, { currentId: r30.id, extra: { [key]: r30.id, 'unhealthy-reason': 'simulated' } });
  for (const id of cohort.slice(0, 8)) await send(id, 'healthy-update');
  for (const id of cohort.slice(8, 10)) await send(id, 'unhealthy-update');
  check(!(await release30()).halted, '2 failed of 10 is exactly 20%: not halted');
  await send(cohort[10], 'unhealthy-update');
  const halted = (await release30()).halted!;
  check(halted && halted.failed === 3 && halted.reported === 11, `halted at ${halted?.failed} failed of ${halted?.reported} reports`);
  const raise = await post('/admin/rollout', { releaseId: r30.id, percent: 100 });
  check(!raise.ok, `raising a halted rollout is refused: ${raise.body.error}`);
  const back = await request(SERVER, cohort[0], { currentId: r30.id });
  check(back.id !== r30.id && back.launchHash === r20.launchAsset.hash, 'a simulated client on 3.0 is sent the 2.0 bundle again under a new id');
  const fresh = simulatedIds('c-late', 50);
  check((await offeredTo(SERVER, r30.id, fresh)).length === 0, '0 of 50 new simulated clients are offered 3.0');
  lines = mark();
  restart();
  await see('Version 2.0');
  await until('the update request', () => logged(lines, `OFFER install=${installId}`));
  restart();
  await see('Version 2.0', 'Total $25.00');
  check(!(await state()).installs[installId].served.includes(r30.id), 'this phone, which never had 3.0, was never offered it');
  // These quick restarts of a rollback copy once made the guard lock the app.
  check(!hierarchy().includes('Update is broken'), 'quick restarts did not get the rolled-back version judged as broken');
  stop();

  step('d. 10% rollout, then 50% (2000 simulated clients, no phone)');
  const r40 = await publish('4.0', '4.0-good', { percent: 10 });
  const ids = simulatedIds('d', 2000);
  const at10 = await offeredTo(SERVER, r40.id, ids);
  check((await post('/admin/rollout', { releaseId: r40.id, percent: 50 })).ok, 'rollout raised to 50%');
  const at50 = await offeredTo(SERVER, r40.id, ids);
  const kept = at10.filter((id) => at50.includes(id)).length;
  say(`  offered at 10%: ${at10.length} of 2000 (${(at10.length / 20).toFixed(2)}%)`);
  say(`  offered at 50%: ${at50.length} of 2000 (${(at50.length / 20).toFixed(2)}%)`);
  check(at10.length > 160 && at10.length < 240, '10% rollout is within 8-12%');
  check(at50.length > 900 && at50.length < 1100, '50% rollout is within 45-55%');
  check(kept === at10.length, `all ${kept} of the first ${at10.length} are still in`);
  await post('/admin/rollout', { releaseId: r40.id, percent: 0 });

  step('e. An update for another runtime version is refused, by the server and by the app');
  const r50 = await publish('5.0', '5.0-good', { runtimeVersion: '2' });
  lines = mark();
  restart();
  await until('the update request', () => logged(lines, `OFFER install=${installId}`));
  check(!(await state()).installs[installId].served.includes(r50.id), 'the server did not offer it to a runtime 1 phone');
  await faults({ forcedReleaseId: r50.id });
  lines = mark();
  restart();
  await until('the forced offer', () => logged(lines, `OFFER install=${installId}`, '"5.0"'));
  await sleep(4000);
  say(`  server forced to send it anyway; the phone ${downloaded(lines, '5.0') ? 'downloaded it' : 'did not download it'}`);
  for (let i = 0; i < 2; i++) {
    restart();
    await see('Version 2.0');
    await sleep(3000);
    check(!hierarchy().includes('Version 5.0'), 'the phone does not run it');
  }
  await faults({ forcedReleaseId: null });

  step('f. A manifest whose signature does not match is refused');
  const r60 = await publish('6.0', '6.0-good');
  await faults({ badSignature: true });
  adb('logcat', '-c');
  lines = mark();
  restart();
  await until('the tampered offer', () => logged(lines, `OFFER install=${installId}`, '"6.0"'));
  const rejected = await until('the rejection in logcat', () =>
    adb('logcat', '-d').split('\n').filter((l) => l.includes('Code signing verification failed')).join('\n'));
  writeFileSync(join(OUT, 'logcat-bad-signature.txt'), `${rejected}\n`);
  restart();
  await see('Version 2.0');
  check(!downloaded(lines, '6.0'), 'the phone never downloaded the 6.0 bundle');
  await faults({ badSignature: false });
  await fetchOnLaunch();
  restart();
  await see('Version 6.0', 'Health check passed');
  await reportOf(r60.id, 'healthy');
  say('  ok  the same release, correctly signed, was accepted');

  step('g. The phone already runs an update when the server halts it');
  const others = simulatedIds('g', 10);
  check((await offeredTo(SERVER, r60.id, others)).length === 10, '10 simulated clients are offered 6.0');
  for (const id of others) {
    await request(SERVER, id, { currentId: r60.id, failedIds: [r60.id] });
  }
  const stopped = (await state()).releases.find((r) => r.id === r60.id)!.halted!;
  check(stopped, `halted at ${stopped?.failed} failed of ${stopped?.reported} reports (1 healthy report is this phone)`);
  await fetchOnLaunch();
  restart();
  await see('Version 2.0', 'Total $25.00');
  check(installedAt() === firstInstall, 'still no reinstall');
  writeFileSync(join(OUT, 'server-state.json'), `${JSON.stringify((await state()).releases, null, 2)}\n`);

  step('h. A bad first update, with no good release to return to: back to the APK bundle');
  await stopServer();
  await startServer();
  await install();
  const r1 = await publish('2.2', '2.2-bad-total');
  lines = mark();
  start();
  await see('Version 1.0', 'Built into the app');
  installId = (await until('the first request', () => logged(lines, 'OFFER install='))).match(/install=(\S+)/)![1];
  await see('Update downloaded. Applies on next start.');
  restart();
  await see('Version 1.0', 'Built into the app', 'Total $25.00');
  await reportOf(r1.id, 'failed');
  check(logged(lines, 'rollback from "2.2" to the built-in bundle'), 'the server sent the rollBackToEmbedded directive');
  restart();
  await see('Version 1.0', 'Built into the app');

  say('\nPASS: all scenarios');
}

try {
  await run();
} catch (error) {
  say(`\n${error}${(error as Error).cause ? ` (${(error as Error).cause})` : ''}`);
  screenshot('failure');
  const relevant = /ReactNative|ReactHost|expo|Updates|AndroidRuntime.*(FATAL|releasesafety|java)|DEBUG   :|releasesafety/i;
  writeFileSync(join(OUT, 'logcat-failure.txt'), adb('logcat', '-d').split('\n').filter((l) => relevant.test(l)).join('\n'));
  process.exitCode = 1;
} finally {
  await stopServer();
  // Thousands of simulated offers would bury the log; their counts are asserted instead.
  writeFileSync(serverLog, serverLines().filter((l) => !l.startsWith('OFFER install=sim-')).join('\n'));
  try {
    adb('reverse', '--remove', `tcp:${PORT}`);
    adb('uninstall', PKG);
    adb('shell', 'rm', '-f', '/sdcard/rsk.xml');
  } catch {}
  rmSync(dataDir, { recursive: true, force: true });
}
