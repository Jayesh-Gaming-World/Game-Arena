import { StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Path, Text as SvgText } from "react-native-svg";
import { CURRENCY_CODE, CURRENCY_NAME } from "./wallet";

export function ArenaCoin({ size = 22 }: { size?: number }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      accessibilityLabel={`${CURRENCY_NAME} coin`}
    >
      <Circle cx="16" cy="16" r="15" fill="#8a5a12" />
      <Circle cx="16" cy="16" r="13.2" fill="#f0c36a" />
      <Circle cx="16" cy="16" r="10.4" fill="#d79a2b" />
      <Circle cx="16" cy="16" r="9.2" fill="#ffd98a" />
      <Path
        d="M8.2 11.2c2.2-3.4 6.4-5 10.2-3.8"
        stroke="#fff4cf"
        strokeWidth="1.6"
        strokeLinecap="round"
        fill="none"
      />
      <SvgText
        x="16"
        y="19.4"
        fill="#6a3d0c"
        fontSize="8.4"
        fontWeight="700"
        textAnchor="middle"
      >
        AC
      </SvgText>
    </Svg>
  );
}

export function ArenaCurrencyAmount({
  amount,
  size = 22,
  textStyle,
  prefix = "",
}: {
  amount: number | string;
  size?: number;
  textStyle?: object;
  prefix?: string;
}) {
  return (
    <View
      style={styles.row}
      accessibilityRole="text"
      accessibilityLabel={`${prefix}${amount} ${CURRENCY_NAME}`}
    >
      <ArenaCoin size={size} />
      <Text style={[styles.amount, textStyle]}>
        {prefix}
        {amount} {CURRENCY_CODE}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 6 },
  amount: { color: "#ffd27a", fontWeight: "700", fontSize: 16 },
});
