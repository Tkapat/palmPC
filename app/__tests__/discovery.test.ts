import { onNativeEvent } from '../src/native/events';
import { createMockNative } from '../src/native/mock';
import type { PalmEvent } from '../src/native/types';

function waitForConnected(
  start: () => Promise<unknown>,
  timeoutMs = 2_000,
): Promise<Extract<PalmEvent, { type: 'connection/state' }> | null> {
  return new Promise(resolve => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe: (() => void) | undefined;
    const finish = (event: Extract<PalmEvent, { type: 'connection/state' }> | null) => {
      if (timer) {
        clearTimeout(timer);
      }
      unsubscribe?.();
      resolve(event);
    };
    unsubscribe = onNativeEvent(event => {
      if (event.type === 'connection/state' && event.state === 'CONNECTED') {
        finish(event);
      }
    });
    timer = setTimeout(() => finish(null), timeoutMs);
    start().catch(() => finish(null));
  });
}

describe('mock discovery', () => {
  test('startDiscovery emits CONNECTED with endpoint and pin', async () => {
    const native = createMockNative();
    const event = await waitForConnected(() => native.startDiscovery());
    expect(event).toMatchObject({
      state: 'CONNECTED',
      source: 'mock',
      endpoint: { host: '127.0.0.1', port: 47820 },
      pin: 'mock-pin',
    });
    expect(event?.agent?.agent_id).toBe('0123456789abcdef');
  });

  test('connectManual emits CONNECTED for the given address', async () => {
    const native = createMockNative();
    const event = await waitForConnected(() => native.connectManual('10.0.0.9', 47820));
    expect(event).toMatchObject({
      state: 'CONNECTED',
      source: 'manual',
      endpoint: { host: '10.0.0.9', port: 47820 },
      pin: 'mock-pin',
    });
  });

  test('startDiscovery reports a paired count', async () => {
    const native = createMockNative();
    await expect(native.startDiscovery()).resolves.toEqual({ paired: 1 });
    await native.stopDiscovery();
  });
});
