require('react-native-gesture-handler/jestSetup');

// Reanimated 4's published mock pulls in react-native-worklets, which needs native
// initialisation and crashes under Jest. We only use a small surface in the app, so a
// lightweight manual mock keeps component tests hermetic.
jest.mock('react-native-reanimated', () => {
  const React = require('react');
  const { View, Text, ScrollView, Image } = require('react-native');
  const Animated = {
    View,
    Text,
    ScrollView,
    Image,
    createAnimatedComponent: component => component,
  };

  return {
    __esModule: true,
    default: Animated,
    useSharedValue: initial => ({ value: initial }),
    useAnimatedStyle: () => ({}),
    withTiming: value => value,
    withSpring: value => value,
  };
});
