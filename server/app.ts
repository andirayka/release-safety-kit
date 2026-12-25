// A local stand-in for an update service such as EAS Update. No authentication, one process,
// state in a JSON file.
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join } from 'node:path';

import { multipart, parseStringDict, parseStringList } from './protocol.ts';
import {
  DEFAULT_POLICY, markServed, offer, report, setPercent, stats,
  type Outcome, type Policy, type Release, type State,
} from './releases.ts';

type File = { key: string; hash: string; path: string; ext?: string };
type Stored = Release & { launchAsset: File; assets: File[] };
type Data = Omit<State, 'releases'> & { releases: Stored[] };

export type Options = {
  dataDir: string;
  privateKey?: string;
  policy?: Policy;
  /** Enables /_test/*, which lets the verification script inject faults. */
  testHooks?: boolean;
  log?: (line: string) => void;
};

export function createUpdateServer({ dataDir, privateKey, policy = DEFAULT_POLICY, testHooks, log = () => {} }: Options) {
  const stateFile = join(dataDir, 'state.json');
  mkdirSync(join(dataDir, 'releases'), { recursive: true });
  const data: Data = existsSync(stateFile)
    ? JSON.parse(readFileSync(stateFile, 'utf8'))
    : { releases: [], installs: {} };
  const faults = { badSignature: false, offline: false, forcedReleaseId: null as string | null };

  const save = () => {
    writeFileSync(`${stateFile}.tmp`, JSON.stringify(data));
    renameSync(`${stateFile}.tmp`, stateFile);
  };
  const labelOf = (id: string) => data.releases.find((r) => r.id === id)?.label ?? id;

  /** Copies an `expo export` directory into the store as a new release. */
  function publish(input: { dir: string; label: string; percent?: number; runtimeVersion?: string }) {
    const { dir, label, percent = 100, runtimeVersion = '1' } = input;
    if (!(percent >= 0 && percent <= 100)) throw new Error('percent must be from 0 to 100');
    const exported = JSON.parse(readFileSync(join(dir, 'metadata.json'), 'utf8')).fileMetadata.android;
    const id = randomUUID();
    const store = join(dataDir, 'releases', id);
    mkdirSync(store);
    const add = (source: string, name: string, ext?: string): File => {
      const bytes = readFileSync(join(dir, source));
      const hash = createHash('sha256').update(bytes).digest('base64url');
      copyFileSync(join(dir, source), join(store, name));
      return { key: createHash('md5').update(bytes).digest('hex'), hash, path: `${id}/${name}`, ext };
    };
    // Strictly increasing, with room for the rollback copy that is dated 1 ms later.
    const last = Date.parse(data.releases.at(-1)?.createdAt ?? new Date(0).toISOString());
    const release: Stored = {
      id,
      label,
      runtimeVersion,
      percent,
      createdAt: new Date(Math.max(Date.now(), last + 2)).toISOString(),
      launchAsset: add(exported.bundle, 'bundle.hbc'),
      assets: exported.assets.map((a: { path: string; ext: string }, i: number) =>
        add(a.path, `asset-${i}.${a.ext}`, `.${a.ext}`)),
    };
    data.releases.push(release);
    save();
    log(`PUBLISH "${label}" ${id} runtime=${runtimeVersion} percent=${percent}`);
    return release;
  }

  function manifest(id: string, createdAt: string, content: Stored, baseUrl: string, extra: object = {}) {
    const asset = (f: File, contentType: string) => ({
      key: f.key, hash: f.hash, contentType, fileExtension: f.ext, url: `${baseUrl}/assets/${f.path}`,
    });
    return {
      id,
      createdAt,
      runtimeVersion: content.runtimeVersion,
      launchAsset: asset(content.launchAsset, 'application/javascript'),
      assets: content.assets.map((f) => asset(f, CONTENT_TYPES[extname(f.path)] ?? 'application/octet-stream')),
      metadata: {},
      extra,
    };
  }

  function handleManifest(req: IncomingMessage, res: ServerResponse) {
    const header = (name: string) => req.headers[name] as string | undefined;
    if (faults.offline) {
      log(`OUTAGE dropped a request from install=${header('eas-client-id')}`);
      return void req.socket.destroy();
    }
    const installId = header('eas-client-id');
    const runtimeVersion = header('expo-runtime-version');
    if (header('expo-platform') !== 'android' || !installId || !runtimeVersion) {
      return send(res, 400, { error: 'expo-platform: android, eas-client-id and expo-runtime-version are required' });
    }

    // 1. Health reports ride on the request the updater makes anyway.
    const extra = parseStringDict(header('expo-extra-params'));
    const reports: [string | undefined, Outcome][] = [
      // Sent by expo-updates itself after a launch crash. No app code involved.
      ...parseStringList(header('expo-recent-failed-update-ids'))
        .map((id): [string, Outcome] => [id, { result: 'failed', reason: 'launch crash (expo-updates)' }]),
      // Set by the app's update guard.
      [extra['unhealthy-update'], { result: 'failed', reason: extra['unhealthy-reason'] }],
      [extra['healthy-update'], { result: 'healthy' }],
    ];
    for (const [releaseId, outcome] of reports) {
      if (!releaseId) continue;
      const release = data.releases.find((r) => r.id === releaseId);
      const halted = release?.halted;
      if (!report(data, policy, installId, releaseId, outcome, new Date().toISOString())) continue;
      log(`REPORT install=${installId} "${release!.label}" ${outcome.result} ${outcome.reason ?? ''}`.trim());
      if (!halted && release!.halted) {
        log(`HALT "${release!.label}": ${release!.halted.failed} of ${release!.halted.reported} reports failed`);
      }
    }

    // 2. Choose.
    const client = { installId, runtimeVersion, currentId: header('expo-current-update-id') };
    const forced = data.releases.find((r) => r.id === faults.forcedReleaseId);
    const chosen = forced ? { type: 'release' as const, release: forced } : offer(data, policy, client);
    const baseUrl = `http://${req.headers.host}`;
    const reply = (part: 'manifest' | 'directive', body: object) => {
      const out = multipart(part, body, privateKey && header('expo-expect-signature') ? privateKey : undefined);
      // Test hook: change the body after signing, so the signature no longer matches.
      const text = faults.badSignature ? out.body.replace('"createdAt":"2', '"createdAt":"3') : out.body;
      res.writeHead(200, {
        'content-type': out.contentType,
        'expo-protocol-version': '1',
        'expo-sfv-version': '0',
        'cache-control': 'private, max-age=0',
      });
      res.end(text);
    };

    let served: string;
    if (chosen.type === 'release') {
      const stored = chosen.release as Stored;
      markServed(data, installId, stored.id);
      served = `"${stored.label}"`;
      reply('manifest', manifest(stored.id, stored.createdAt, stored, baseUrl));
    } else if (chosen.type === 'copy') {
      served = `rollback from "${chosen.bad.label}" to "${chosen.good.label}"`;
      // Tells the app's guard that this is proven code going back out, not something to try.
      reply('manifest', manifest(chosen.id, chosen.createdAt, chosen.good as Stored, baseUrl, { rollback: true }));
    } else if (chosen.type === 'embedded') {
      served = `rollback from "${chosen.bad.label}" to the built-in bundle`;
      reply('directive', { type: 'rollBackToEmbedded', parameters: { commitTime: chosen.commitTime } });
    } else {
      served = 'nothing';
      reply('directive', { type: 'noUpdateAvailable' });
    }
    save();
    const current = !client.currentId ? '-'
      : client.currentId === header('expo-embedded-update-id') ? 'built-in'
      : labelOf(client.currentId);
    log(`OFFER install=${installId} runtime=${runtimeVersion} current=${current} -> ${served}`);
  }

  function handleAsset(req: IncomingMessage, res: ServerResponse, path: string) {
    const [releaseId, name] = path.split('/');
    const release = data.releases.find((r) => r.id === releaseId);
    const file = release && [release.launchAsset, ...release.assets].find((f) => f.path === `${releaseId}/${name}`);
    if (!release || !file) return send(res, 404, { error: 'no such asset' });
    log(`ASSET install=${req.headers['eas-client-id']} "${release.label}" ${name}`);
    res.writeHead(200, { 'content-type': CONTENT_TYPES[extname(name)] ?? 'application/octet-stream' });
    res.end(readFileSync(join(dataDir, 'releases', file.path)));
  }

  const summary = () => ({
    releases: data.releases.map((r) => ({
      id: r.id, label: r.label, runtimeVersion: r.runtimeVersion, createdAt: r.createdAt,
      percent: r.percent, halted: r.halted ?? null, stats: stats(data, r.id),
    })),
    installs: data.installs,
  });

  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url!, 'http://localhost').pathname;
      if (req.method === 'GET' && path === '/api/manifest') return handleManifest(req, res);
      if (req.method === 'GET' && path.startsWith('/assets/')) return handleAsset(req, res, path.slice(8));
      if (req.method === 'GET' && path === '/admin/state') return send(res, 200, summary());
      if (req.method !== 'POST') return send(res, 404, { error: 'not found' });

      // The phone reaches this port too through `adb reverse`; a real service needs auth here.
      const body = await readJson(req);
      if (path === '/admin/releases') return send(res, 200, publish(body));
      if (path === '/admin/rollout') {
        const release = setPercent(data, body.releaseId, body.percent);
        save();
        log(`ROLLOUT "${release.label}" percent=${release.percent}`);
        return send(res, 200, release);
      }
      if (testHooks && path === '/_test/faults') {
        Object.assign(faults, body);
        log(`TEST-FAULT ${JSON.stringify(faults)}`);
        return send(res, 200, faults);
      }
      return send(res, 404, { error: 'not found' });
    } catch (error) {
      send(res, 400, { error: String(error) });
    }
  });

  return { server, publish, summary };
}

const CONTENT_TYPES: Record<string, string> = {
  '.hbc': 'application/javascript',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
};

function send(res: ServerResponse, status: number, body: object) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString() || '{}');
}
