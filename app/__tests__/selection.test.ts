import { useSelection } from '../src/state/selection';

const file = (id: string) => ({ id, name: id, kind: 'file' as const });

describe('selection store', () => {
  beforeEach(() => {
    useSelection.getState().clear('laptop');
    useSelection.getState().clear('phone');
  });

  test('long-press enters selection with one item', () => {
    useSelection.getState().enter('laptop', file('a'));
    const state = useSelection.getState().browsers.laptop;
    expect(state.mode).toBe('selecting');
    expect(Object.keys(state.selected)).toEqual(['a']);
  });

  test('toggle removes the last item and returns to idle', () => {
    useSelection.getState().enter('laptop', file('a'));
    useSelection.getState().toggle('laptop', file('a'));
    const state = useSelection.getState().browsers.laptop;
    expect(state.mode).toBe('idle');
    expect(state.selected).toEqual({});
  });

  test('browsers are independent', () => {
    useSelection.getState().enter('laptop', file('a'));
    useSelection.getState().enter('phone', file('b'));
    expect(Object.keys(useSelection.getState().browsers.laptop.selected)).toEqual(['a']);
    expect(Object.keys(useSelection.getState().browsers.phone.selected)).toEqual(['b']);
  });

  test('select all and clear', () => {
    useSelection.getState().selectAll('laptop', [file('a'), file('b')]);
    expect(Object.keys(useSelection.getState().browsers.laptop.selected)).toHaveLength(2);
    useSelection.getState().clear('laptop');
    expect(useSelection.getState().browsers.laptop.mode).toBe('idle');
  });
});
