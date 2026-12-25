// Export the JavaScript as it is now and publish it to the running server.
//   npm run publish:update -- 2.0 [percent]
//   npm run publish:update -- --rollout <releaseId> <percent>
import { resolve } from 'node:path';

import { exportUpdate } from './export.ts';

const server = process.env.SERVER ?? 'http://127.0.0.1:4105';
const post = async (path: string, body: object) => {
  const response = await fetch(server + path, { method: 'POST', body: JSON.stringify(body) });
  console.log(await response.json());
  if (!response.ok) process.exit(1);
};

const [first, second, third] = process.argv.slice(2);
if (first === '--rollout') {
  await post('/admin/rollout', { releaseId: second, percent: Number(third) });
} else if (first) {
  const dir = resolve(exportUpdate(first));
  await post('/admin/releases', { dir, label: first, percent: Number(second ?? 100) });
} else {
  console.log('usage: publish:update -- <label> [percent] | --rollout <releaseId> <percent>');
}
