import { create } from 'zustand';
import type {
  AgentInfo,
  ConnectionState,
  DiscoverySource,
} from '../native/types';

interface ConnectionStateShape {
  state: ConnectionState;
  agent?: AgentInfo;
  source?: DiscoverySource;
  error?: string;
  endpoint?: { host: string; port: number };
  pin?: string;
  lastConnectedAt?: number;
  setState: (state: ConnectionState) => void;
  setConnected: (
    agent: AgentInfo,
    source: DiscoverySource,
    endpoint?: { host: string; port: number },
    pin?: string,
  ) => void;
  setError: (error: string) => void;
  reset: () => void;
}

export const useConnection = create<ConnectionStateShape>(set => ({
  state: 'NO_AGENT',
  setState: state => set({ state }),
  setConnected: (agent, source, endpoint, pin) =>
    set({
      state: 'CONNECTED',
      agent,
      source,
      endpoint,
      pin,
      error: undefined,
      lastConnectedAt: Date.now(),
    }),
  setError: error => set({ state: 'NO_AGENT', error }),
  reset: () =>
    set({
      state: 'NO_AGENT',
      agent: undefined,
      source: undefined,
      error: undefined,
      endpoint: undefined,
      pin: undefined,
    }),
}));
