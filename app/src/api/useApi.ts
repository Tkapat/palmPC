import { useMemo } from 'react';
import { native } from '../native';
import { useConnection } from '../state/connection';
import { createApi, type PalmApi } from './client';

const MOCK_ENDPOINT = { host: '127.0.0.1', port: 47820, pin: 'mock-pin' };

export function useApi(): PalmApi | null {
  const state = useConnection(value => value.state);
  const endpoint = useConnection(value => value.endpoint);
  const pin = useConnection(value => value.pin);
  const source = useConnection(value => value.source);

  return useMemo(() => {
    if (state !== 'CONNECTED') {
      return null;
    }
    const host = endpoint?.host ?? (source === 'mock' ? MOCK_ENDPOINT.host : undefined);
    const port = endpoint?.port ?? (source === 'mock' ? MOCK_ENDPOINT.port : undefined);
    const effectivePin = pin ?? (source === 'mock' ? MOCK_ENDPOINT.pin : undefined);
    if (!host || !port || !effectivePin) {
      return null;
    }
    return createApi(native, { host, port, pin: effectivePin });
  }, [endpoint, pin, source, state]);
}
