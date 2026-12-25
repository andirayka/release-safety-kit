// SIMULATED CLIENTS. Not phones: plain HTTP requests with the headers expo-updates sends,
// under install ids that start with "sim-". They download no bundle and run no code.

export type Reply = { id?: string; launchHash?: string; directive?: string };

export async function request(
  server: string,
  installId: string,
  state: { currentId?: string; extra?: Record<string, string>; failedIds?: string[]; runtimeVersion?: string } = {},
): Promise<Reply> {
  if (!installId.startsWith('sim-')) throw new Error('simulated install ids must start with sim-');
  const quote = (s: string) => `"${s.replace(/["\\]/g, '\\$&')}"`;
  const headers: Record<string, string> = {
    'expo-platform': 'android',
    'expo-runtime-version': state.runtimeVersion ?? '1',
    'expo-protocol-version': '1',
    'eas-client-id': installId,
  };
  if (state.currentId) headers['expo-current-update-id'] = state.currentId;
  if (state.extra) {
    headers['expo-extra-params'] = Object.entries(state.extra).map(([k, v]) => `${k}=${quote(v)}`).join(', ');
  }
  if (state.failedIds) headers['expo-recent-failed-update-ids'] = state.failedIds.map(quote).join(', ');
  const response = await fetch(`${server}/api/manifest`, { headers });
  if (!response.ok) throw new Error(`manifest request failed: ${response.status}`);
  const json = JSON.parse((await response.text()).split('\r\n\r\n')[1].split('\r\n--')[0]);
  return json.launchAsset ? { id: json.id, launchHash: json.launchAsset.hash } : { directive: json.type };
}

export const simulatedIds = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `sim-${prefix}-${String(i + 1).padStart(4, '0')}`);

/** Which of these installs are offered `releaseId`, asking 50 at a time. */
export async function offeredTo(server: string, releaseId: string, ids: string[]): Promise<string[]> {
  const hits: string[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    await Promise.all(ids.slice(i, i + 50).map(async (id) => {
      if ((await request(server, id)).id === releaseId) hits.push(id);
    }));
  }
  return hits.sort();
}
