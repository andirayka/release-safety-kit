import { StatusBar } from 'expo-status-bar';

import { RollingBack, Shop } from './src/shop/Screens.tsx';
import { expoPort } from './src/updates/expoPort.ts';
import { UpdateGuard } from './src/updates/UpdateGuard.tsx';

export default function App() {
  // The guard is outermost, and nothing below it may put a native view on screen before the
  // screen itself has rendered. `SafeAreaProvider` without initial metrics does exactly that,
  // and then a crash in the screen is not rolled back. See docs/decisions.md.
  return (
    <UpdateGuard port={expoPort} fallback={(state) => <RollingBack {...state} />}>
      {(health) => (
        <>
          <StatusBar style="light" />
          <Shop health={health} />
        </>
      )}
    </UpdateGuard>
  );
}
