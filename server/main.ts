// Run the stand-in update server: `npm run server`.
import { readFileSync } from 'node:fs';

import { createUpdateServer } from './app.ts';

const port = Number(process.env.PORT ?? 4105);
const { server } = createUpdateServer({
  dataDir: process.env.DATA_DIR ?? 'server/data',
  privateKey: readFileSync('keys/private-key.pem', 'utf8'),
  testHooks: process.env.TEST_HOOKS === '1',
  log: (line) => console.log(line),
});
server.listen(port, '127.0.0.1', () => console.log(`update server on http://127.0.0.1:${port}`));
