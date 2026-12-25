import { Asset } from "expo-asset";
import { Platform, StyleSheet, View } from "react-native";

/**
 * Game art painted behind the WebGL canvas. A CSS background shows as soon as the stage mounts,
 * unlike an Image which React Native Web keeps transparent until it has decoded.
 */
export function StagePoster({ source }: { source: number }) {
  if (Platform.OS !== "web") {
    return null;
  }
  const uri = Asset.fromModule(source).uri;
  return (
    <View
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        {
          backgroundImage: `url(${uri})`,
          backgroundSize: "cover",
          backgroundPosition: "center",
          zIndex: 0,
          pointerEvents: "none",
        } as object,
      ]}
    />
  );
}
