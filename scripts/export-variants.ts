// Builds every update bundle the verification publishes. The names are what the screen shows.
import { exportUpdate } from './export.ts';

exportUpdate('2.0');
exportUpdate('2.1', 'crash-at-launch');
exportUpdate('2.2', 'bad-total');
exportUpdate('2.3', 'dies-after-first-screen');
exportUpdate('4.0');
exportUpdate('5.0');
exportUpdate('6.0');
