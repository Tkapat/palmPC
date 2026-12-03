import { DeviceEventEmitter } from 'react-native';
import type { PalmEvent } from './types';

export const NATIVE_EVENT = 'palmpc/event';

export function emitNativeEvent(event: PalmEvent): void {
  DeviceEventEmitter.emit(NATIVE_EVENT, event);
}

export function onNativeEvent(listener: (event: PalmEvent) => void): () => void {
  const subscription = DeviceEventEmitter.addListener(NATIVE_EVENT, listener);
  return () => subscription.remove();
}
