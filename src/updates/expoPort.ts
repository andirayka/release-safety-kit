import * as Updates from 'expo-updates';

import { onTrial, type Port } from './session.ts';

export const expoPort: Port = {
  updateId: onTrial(Updates),
  getExtras: Updates.getExtraParamsAsync,
  setExtra: (key, value) => Updates.setExtraParamAsync(key, value),
  async fetchUpdate() {
    if (!Updates.isEnabled) return false;
    const result = await Updates.fetchUpdateAsync();
    return result.isNew || result.isRollBackToEmbedded;
  },
  reload: () => Updates.reloadAsync(),
};
