import { Text, type StyleProp, type TextStyle } from "react-native";

// The lane's live status pill. It stays mounted when there is nothing to say, so screen
// readers hear the next message, but it must not paint an empty capsule over the lane.
export function StageNote({ text, style }: { text: string; style: StyleProp<TextStyle> }) {
  return (
    <Text accessibilityLiveRegion="polite" style={[style, !text && { opacity: 0 }]}>
      {text}
    </Text>
  );
}
