import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, {
  interpolate,
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import {
  DarkTheme,
  DefaultTheme,
  NavigationContainer,
  type Theme as NavigationTheme,
} from '@react-navigation/native';
import {
  createBottomTabNavigator,
  type BottomTabBarProps,
} from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BrandIcon } from '../components/BrandIcon';
import { GlassView } from '../components/ui/GlassView';
import { TransferMiniBar } from '../components/TransferMiniBar';
import { strings } from '../i18n/strings';
import { radius, spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { LaptopScreen } from '../features/connect/LaptopScreen';
import { PairScreen } from '../features/connect/PairScreen';
import { ManualConnectScreen } from '../features/connect/ManualConnectScreen';
import { PhoneScreen } from '../features/browser/PhoneScreen';
import { FileInfoScreen } from '../features/browser/FileInfoScreen';
import { SearchScreen } from '../features/browser/SearchScreen';
import { TrashScreen } from '../features/browser/TrashScreen';
import { TransfersScreen } from '../features/transfers/TransfersScreen';
import { TransferDetailScreen } from '../features/transfers/TransferDetailScreen';
import { SettingsScreen } from '../features/settings/SettingsScreen';
import { IncomingScreen } from '../features/incoming/IncomingScreen';
import { DevicesScreen } from '../features/settings/DevicesScreen';
import { useIncoming } from '../state/incoming';
import { useSettings } from '../state/settings';
import { useReduceMotion } from '../motion/reduceMotion';
import { navigationRef } from './ref';
import type { RootStackParamList, TabParamList } from './types';

const Tab = createBottomTabNavigator<TabParamList>();
const Stack = createNativeStackNavigator<RootStackParamList>();

const tabIcons: Record<keyof TabParamList, React.ComponentProps<typeof BrandIcon>['name']> = {
  Laptop: 'laptop',
  Phone: 'phone',
  Transfers: 'drag',
  Settings: 'sliders',
};

interface DockTabProps {
  label: string;
  icon: React.ComponentProps<typeof BrandIcon>['name'];
  active: boolean;
  expanded: boolean;
  onPress: () => void;
  onLongPress: () => void;
}

function DockTab({ label, icon, active, expanded, onPress, onLongPress }: DockTabProps) {
  const { colors } = useTheme();
  const reduceMotion = useReduceMotion();
  const [labelWidth, setLabelWidth] = useState(44);
  const progress = useSharedValue(active || expanded ? 1 : 0);

  useEffect(() => {
    const target = active || expanded ? 1 : 0;
    progress.value = reduceMotion
      ? target
      : withSpring(target, { damping: 20, stiffness: 260, mass: 0.8 });
  }, [active, expanded, progress, reduceMotion]);

  const wrap = useAnimatedStyle(() => ({
    width: interpolate(progress.value, [0, 1], [52, 57 + labelWidth]),
    backgroundColor: interpolateColor(
      progress.value,
      [0, 1],
      ['rgba(255,138,76,0)', active ? 'rgba(255,138,76,0.17)' : 'rgba(255,255,255,0.06)'],
    ),
    borderColor: interpolateColor(
      progress.value,
      [0, 1],
      ['rgba(255,138,76,0)', active ? 'rgba(255,138,76,0.28)' : 'rgba(255,255,255,0.08)'],
    ),
  }));
  const lab = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateX: interpolate(progress.value, [0, 1], [-6, 0]) }],
  }));

  const tint = active ? colors.accent : colors.textDim;

  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      accessibilityLabel={label}
      onPress={onPress}
      onLongPress={onLongPress}
      hitSlop={4}
    >
      <Animated.View style={[styles.tab, wrap]}>
        <View style={styles.tabIcon}>
          <BrandIcon name={icon} size={22} color={tint} />
        </View>
        <Animated.Text
          onLayout={event => {
            const width = Math.ceil(event.nativeEvent.layout.width);
            if (width > 0 && width !== labelWidth) {
              setLabelWidth(width);
            }
          }}
          style={[styles.tabLabel, { color: tint }, lab]}
          numberOfLines={1}
        >
          {label}
        </Animated.Text>
      </Animated.View>
    </Pressable>
  );
}

function FloatingTabBar({ state, descriptors, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const alwaysShowLabels = useSettings(settings => settings.alwaysShowTabLabels);

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.tabWrap,
        { paddingBottom: Math.max(insets.bottom, spacing.md) },
      ]}
    >
      <GlassView variant="header" radius={radius.tabBar} style={styles.tabPill}>
        {state.routes.map((route, index) => {
          const focused = state.index === index;
          const options = descriptors[route.key]?.options;
          const rawLabel = options?.tabBarLabel ?? options?.title ?? route.name;
          const label = typeof rawLabel === 'string' ? rawLabel : route.name;

          const onPress = () => {
            const event = navigation.emit({
              type: 'tabPress',
              target: route.key,
              canPreventDefault: true,
            });
            if (!focused && !event.defaultPrevented) {
              navigation.navigate(route.name, route.params);
            }
          };

          return (
            <DockTab
              key={route.key}
              label={label}
              icon={tabIcons[route.name as keyof TabParamList]}
              active={focused}
              expanded={alwaysShowLabels}
              onPress={onPress}
              onLongPress={() =>
                navigation.emit({ type: 'tabLongPress', target: route.key })
              }
            />
          );
        })}
      </GlassView>
    </View>
  );
}

function TabBarWithTransfers(props: BottomTabBarProps) {
  return (
    <View style={styles.tabBarOverlay} pointerEvents="box-none">
      <TransferMiniBar onPress={() => props.navigation.navigate('Transfers')} />
      <FloatingTabBar {...props} />
    </View>
  );
}

function Tabs() {
  return (
    <Tab.Navigator
      tabBar={TabBarWithTransfers}
      screenOptions={{ headerShown: false }}
    >
      <Tab.Screen name="Laptop" component={LaptopScreen} options={{ title: strings.tabs.laptop }} />
      <Tab.Screen name="Phone" component={PhoneScreen} options={{ title: strings.tabs.phone }} />
      <Tab.Screen
        name="Transfers"
        component={TransfersScreen}
        options={{ title: strings.tabs.transfers }}
      />
      <Tab.Screen
        name="Settings"
        component={SettingsScreen}
        options={{ title: strings.tabs.settings }}
      />
    </Tab.Navigator>
  );
}

export function RootNavigator() {
  const { scheme, colors } = useTheme();
  const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
  const navigationTheme: NavigationTheme = {
    ...base,
    colors: {
      ...base.colors,
      primary: colors.accent,
      background: colors.bg,
      card: colors.surface,
      text: colors.text,
      border: colors.border,
      notification: colors.danger,
    },
  };

  return (
    <NavigationContainer
      ref={navigationRef}
      theme={navigationTheme}
      onReady={() => {
        const [first] = useIncoming.getState().batches;
        if (first && navigationRef.isReady()) {
          navigationRef.navigate('Incoming', { handleId: first.handleId });
        }
      }}
    >
      <Stack.Navigator
        screenOptions={{
          headerStyle: { backgroundColor: colors.surface },
          headerTintColor: colors.text,
          headerTitleStyle: { fontFamily: typography.family.uiSemibold },
          contentStyle: { backgroundColor: colors.bg },
        }}
      >
        <Stack.Screen
          name="Tabs"
          component={Tabs}
          options={{ headerShown: false }}
        />
        <Stack.Screen name="Pair" component={PairScreen} options={{ title: strings.stack.pair }} />
        <Stack.Screen
          name="ManualConnect"
          component={ManualConnectScreen}
          options={{ title: strings.stack.manualConnect }}
        />
        <Stack.Screen
          name="FileInfo"
          component={FileInfoScreen}
          options={{ title: strings.stack.fileInfo }}
        />
        <Stack.Screen
          name="TransferDetail"
          component={TransferDetailScreen}
          options={{ title: strings.stack.transferDetail }}
        />
        <Stack.Screen name="Search" component={SearchScreen} options={{ title: strings.stack.search }} />
        <Stack.Screen name="Trash" component={TrashScreen} options={{ title: strings.stack.trash }} />
        <Stack.Screen name="Devices" component={DevicesScreen} options={{ title: strings.stack.devices }} />
        <Stack.Screen
          name="Incoming"
          component={IncomingScreen}
          options={{ title: strings.stack.incoming }}
        />
      </Stack.Navigator>
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  tabBarOverlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
  },
  tabWrap: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    backgroundColor: 'transparent',
  },
  tabPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: 64,
    paddingHorizontal: 6,
  },
  tab: {
    height: 52,
    borderRadius: radius.tabBar,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  tabIcon: {
    position: 'absolute',
    left: 15,
    top: 0,
    bottom: 0,
    width: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabLabel: {
    position: 'absolute',
    left: 45,
    fontFamily: typography.family.uiSemibold,
    fontSize: 13,
  },
});
