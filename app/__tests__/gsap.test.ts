import gsap from 'gsap';
import type { SharedValue } from 'react-native-reanimated';
import { tween } from '../src/motion/gsap';

function shared(initial = 0): SharedValue<number> {
  return { value: initial } as SharedValue<number>;
}

describe('GSAP -> Reanimated shared value bridge', () => {
  jest.setTimeout(10_000);

  afterAll(() => {
    gsap.globalTimeline.clear();
    gsap.ticker.sleep();
  });

  test('a GSAP tween writes through to the shared value', async () => {
    const value = shared(0);
    await new Promise<void>(resolve => {
      tween(value, 1, { duration: 60, onComplete: resolve });
    });
    expect(value.value).toBeCloseTo(1, 2);
  });

  test('reduce motion sets the value immediately', () => {
    const value = shared(0);
    let completed = false;
    tween(value, 4, { reduceMotion: true, onComplete: () => (completed = true) });
    expect(value.value).toBe(4);
    expect(completed).toBe(true);
  });

  test('returns a cancel function', () => {
    const value = shared(0);
    const cancel = tween(value, 1, { duration: 60 });
    expect(typeof cancel).toBe('function');
    cancel();
  });
});
