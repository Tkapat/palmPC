import NativePalmNet from './specs/NativePalmNet';
import { createMockNative } from './mock';
import { createNative } from './real';
import type { NativeApi } from './types';

export const isNativeAvailable = NativePalmNet != null;

/**
 * The single native entry point for the UI.
 *
 * On a device the generated TurboModule is present and every call goes to Kotlin. In Jest (and
 * when running the UI without a device) the mock keeps the same shape, latency and error codes.
 */
export const native: NativeApi = NativePalmNet
  ? createNative(NativePalmNet)
  : createMockNative();

export { createMockNative };
export * from './types';
export * from './events';
