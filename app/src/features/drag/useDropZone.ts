import { useEffect, useRef, type ComponentRef } from 'react';
import type { View } from 'react-native';
import { useDrag, type DropDestination } from '../../state/drag';

type ViewNode = ComponentRef<typeof View>;

/**
 * Registers a row's window rect as a drop target while a drag is active. The rect is measured
 * when the zone appears (drag start), which is also when the list re-renders with zone props.
 */
export function useDropZone(
  id: string | null | undefined,
  destination: DropDestination | null | undefined,
  enabled: boolean,
) {
  const ref = useRef<ViewNode | null>(null);
  const register = useDrag(state => state.registerZone);
  const unregister = useDrag(state => state.unregisterZone);
  const destinationRef = useRef(destination);
  destinationRef.current = destination;
  const key = destination
    ? `${destination.kind}|${(destination as { root?: string }).root ?? ''}|${destination.path}`
    : '';

  useEffect(() => {
    if (!enabled || !id) {
      return;
    }
    const node = ref.current;
    if (!node) {
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      node.measureInWindow((x, y, width, height) => {
        const current = destinationRef.current;
        if (!alive || !current || width <= 0 || height <= 0) {
          return;
        }
        register({ id, rect: { x, y, width, height }, destination: current });
      });
    }, 0);
    return () => {
      alive = false;
      clearTimeout(timer);
      unregister(id);
    };
  }, [enabled, id, key, register, unregister]);

  return ref;
}
