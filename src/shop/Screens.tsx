import * as Updates from 'expo-updates';
import { useEffect } from 'react';
import { Pressable, StatusBar, StyleSheet, Text, View } from 'react-native';

import { FAULT, RELEASE } from '../demo/faults.ts';
import type { Health } from '../updates/UpdateGuard.tsx';
import { SAMPLE_CART, total } from './total.ts';

export function Shop({ health }: { health: Health }) {
  // Demo faults: a crash in the first render, and a crash shortly after it.
  if (FAULT === 'crash-at-launch') throw new Error('DEMO crash at launch');
  useEffect(() => {
    if (FAULT !== 'dies-after-first-screen') return;
    const timer = setTimeout(() => {
      throw new Error('DEMO crash after first screen');
    }, 1000);
    return () => clearTimeout(timer);
  }, []);

  const { isUpdatePending } = Updates.useUpdates();
  const cents = total(SAMPLE_CART);

  return (
    <View style={styles.screen}>
      <View style={styles.block}>
        <Text style={styles.version}>Version {RELEASE}</Text>
        <Text style={styles.source}>
          {Updates.isEmbeddedLaunch ? 'Built into the app' : 'Over-the-air update'}
        </Text>
      </View>

      <View style={styles.block}>
        {SAMPLE_CART.map((line) => (
          <Text key={line.name} style={styles.line}>
            {line.qty} × {line.name}
          </Text>
        ))}
        <Text style={styles.total}>Total ${(cents / 100).toFixed(2)}</Text>
      </View>

      <View style={styles.block}>
        <Text style={[styles.badge, health === 'checking' ? styles.amber : styles.green]}>
          {health === 'checking' ? 'Checking this update…' : health === 'passed' ? 'Health check passed' : 'Ready'}
        </Text>
        {isUpdatePending && <Text style={styles.source}>Update downloaded. Applies on next start.</Text>}
      </View>
    </View>
  );
}

export function RollingBack({ reason, stuck, retry }: { reason: string; stuck: boolean; retry: () => void }) {
  return (
    <View style={[styles.screen, styles.alarm]}>
      <Text style={styles.version}>{stuck ? 'Update is broken' : 'Rolling back…'}</Text>
      <Text style={styles.source}>{reason}</Text>
      {stuck && (
        <>
          <Text style={styles.source}>No working version could be fetched. Check the connection.</Text>
          <Pressable accessibilityRole="button" style={styles.button} onPress={retry}>
            <Text style={styles.buttonText}>Try again</Text>
          </Pressable>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#000',
    padding: 24,
    paddingTop: (StatusBar.currentHeight ?? 0) + 24,
    justifyContent: 'space-evenly',
  },
  alarm: { backgroundColor: '#5c0000', justifyContent: 'center', gap: 20 },
  block: { gap: 12 },
  version: { color: '#fff', fontSize: 48, fontWeight: '800' },
  source: { color: '#d0d0d0', fontSize: 22 },
  line: { color: '#fff', fontSize: 22 },
  total: { color: '#fff', fontSize: 40, fontWeight: '700', marginTop: 12 },
  badge: { fontSize: 24, fontWeight: '700', color: '#000', padding: 16, borderRadius: 12, textAlign: 'center' },
  green: { backgroundColor: '#5ee38a' },
  amber: { backgroundColor: '#ffc633' },
  button: { backgroundColor: '#fff', borderRadius: 12, padding: 18, alignItems: 'center' },
  buttonText: { color: '#000', fontSize: 24, fontWeight: '700' },
});
