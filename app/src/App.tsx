import React, { useEffect } from 'react';
import { AppState, StatusBar, StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RootNavigator } from './navigation/RootNavigator';
import { ToastHost } from './components/ui/Toast';
import { ConflictHost } from './components/ConflictHost';
import { isNativeAvailable, native } from './native';
import { hasLocalNetworkPermission } from './native/permissions';
import { useConnection } from './state/connection';
import { hydrateTransfers, useTransfers } from './state/transfers';
import { useIncoming } from './state/incoming';
import { useDrag } from './state/drag';
import { useBrowsers } from './state/browsers';
import { navigationRef } from './navigation/ref';
import type { IncomingBatch } from './native/types';
import { ThemeProvider, useTheme } from './theme/ThemeProvider';
import { destinationFor } from './features/drag/drop';
import { DropPrompt } from './features/drag/DropPrompt';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, staleTime: 5_000 },
  },
});

function presentIncoming(batch: IncomingBatch) {
  useIncoming.getState().add(batch);
  if (!navigationRef.isReady()) {
    return;
  }
  const current = navigationRef.getCurrentRoute();
  const topHandle = (current?.params as { handleId?: string } | undefined)?.handleId;
  if (current?.name === 'Incoming' && topHandle === batch.handleId) {
    return;
  }
  navigationRef.navigate('Incoming', { handleId: batch.handleId });
}

function EventsBridge() {
  useEffect(() => {
    native.ensureDeviceKey().catch(() => undefined);
    if (isNativeAvailable) {
      hasLocalNetworkPermission()
        .then(granted => (granted ? native.startDiscovery() : undefined))
        .catch(() => undefined);
    }

    native
      .sourcesPending()
      .then(batches => batches.forEach(presentIncoming))
      .catch(() => undefined);

    hydrateTransfers();

    const subscription = native.subscribe(event => {
      if (event.type === 'connection/state') {
        const connection = useConnection.getState();
        if (event.state === 'CONNECTED' && event.agent) {
          connection.setConnected(
            event.agent,
            event.source ?? 'last-known',
            event.endpoint,
            event.pin,
          );
        } else if (event.state === 'NO_AGENT') {
          connection.reset();
        } else {
          connection.setState(event.state);
        }
        if (event.error) {
          useConnection.setState({ error: event.error });
        }
        return;
      }

      if (event.type === 'transfer/batch' || event.type === 'transfer/finished') {
        useTransfers.getState().upsertBatch(event.batch);
        if (event.type === 'transfer/finished') {
          useIncoming.getState().releaseBatch(event.batch.batchId);
          useBrowsers.getState().bumpRefresh();
        }
        return;
      }

      if (event.type === 'transfer/item') {
        useTransfers.getState().upsertItem(event.item);
        return;
      }

      if (event.type === 'transfer/items') {
        useTransfers.getState().setItems(event.batchId, event.items);
        return;
      }

      if (event.type === 'transfer/conflict') {
        useTransfers.getState().addConflict({
          itemId: event.itemId,
          batchId: event.batchId,
          name: event.name,
        });
        return;
      }

      if (event.type === 'transfer/cleared') {
        useTransfers.getState().cleared();
        return;
      }

      if (event.type === 'drag/started') {
        if (!event.internal) {
          useDrag.getState().beginExternal();
        }
        return;
      }

      if (event.type === 'drag/position') {
        useDrag.getState().movePointer(event.x, event.y);
        return;
      }

      if (event.type === 'drag/ended') {
        const drag = useDrag.getState();
        if (!event.dropped) {
          drag.end();
        } else if (!event.internal) {
          // The cache copy finishes after the drag ends; remember where it was released.
          drag.setPending(destinationFor(event.x, event.y));
          drag.end();
        }
        return;
      }

      if (event.type === 'drag/dropped') {
        const drag = useDrag.getState();
        const source = drag.source;
        const destination = destinationFor(event.x, event.y);
        if (source && destination) {
          drag.openPrompt(source, destination);
        } else {
          drag.end();
        }
        return;
      }

      if (event.type === 'share/received' || event.type === 'drop/dropped') {
        const batch: IncomingBatch = {
          handleId: event.handleId,
          source: event.source,
          items: event.items,
        };
        if (event.type === 'drop/dropped') {
          useIncoming.getState().add(batch);
          const destination =
            useDrag.getState().takePending() ?? destinationFor(event.x, event.y);
          if (destination) {
            useDrag.getState().openPrompt(
              {
                kind: 'incoming',
                handleId: batch.handleId,
                items: batch.items,
                label:
                  batch.items.length === 1
                    ? batch.items[0].name
                    : `${batch.items.length} items`,
              },
              destination,
            );
            return;
          }
        }
        presentIncoming(batch);
      }
    });
    const unsubscribe = () => subscription();
    const appState = AppState.addEventListener('change', state => {
      if (state === 'active') {
        hydrateTransfers();
      }
    });
    return () => {
      unsubscribe();
      appState.remove();
    };
  }, []);

  return null;
}

function ThemedStatusBar() {
  const { scheme } = useTheme();
  return (
    <StatusBar barStyle={scheme === 'dark' ? 'light-content' : 'dark-content'} />
  );
}

export default function App() {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <ThemeProvider>
            <EventsBridge />
            <ThemedStatusBar />
            <RootNavigator />
            <DropPrompt />
            <ConflictHost />
            <ToastHost />
          </ThemeProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});
