import { createMockNative } from '../src/native/mock';

const FP = 'a'.repeat(43);
const SEC = 'b'.repeat(43);

function link(overrides: { exp?: number } = {}): string {
  const exp = overrides.exp ?? Math.floor(Date.now() / 1000) + 120;
  return [
    'palmpc://pair?v=1',
    'ip=10.0.0.2',
    'port=47822',
    `fp=${FP}`,
    `sec=${SEC}`,
    'name=Fedora%20Laptop',
    `exp=${exp}`,
  ].join('&');
}

describe('mock pairing', () => {
  test('prepare returns the SAS and link endpoint', async () => {
    const native = createMockNative();
    await expect(native.preparePairing(link())).resolves.toEqual({
      sas: '482913',
      sas_display: '482 913',
      server_fp: FP,
      host: '10.0.0.2',
      port: 47822,
      agent_name: 'Fedora Laptop',
    });
  });

  test('complete returns the paired agent with the pinned fp', async () => {
    const native = createMockNative();
    await native.preparePairing(link());
    await expect(native.completePairing('Pixel')).resolves.toEqual({
      agent_id: '0123456789abcdef',
      agent_name: 'Fedora Laptop',
      proto: '1',
      fp: FP,
      host: '10.0.0.2',
      port: 47820,
    });
  });

  test('complete without prepare is rejected', async () => {
    const native = createMockNative();
    await expect(native.completePairing('Pixel')).rejects.toMatchObject({
      code: 'invalid_request',
    });
  });

  test('an expired link is rejected before any network call', async () => {
    const native = createMockNative();
    await expect(
      native.preparePairing(link({ exp: Math.floor(Date.now() / 1000) - 1 })),
    ).rejects.toMatchObject({ code: 'pairing_expired' });
  });

  test('a non-palmPC link is rejected', async () => {
    const native = createMockNative();
    await expect(native.preparePairing('https://example.com')).rejects.toMatchObject({
      code: 'invalid_request',
    });
  });
});
