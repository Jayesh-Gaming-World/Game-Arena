import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { angles, menuColumns, type Angle } from "./camera";

const web = Platform.OS === "web";
// React Native types omit this ARIA role, but both renderers pass it through.
const itemRole = "menuitemradio" as "menuitem";

// The lane's camera angles, tucked behind one button beside Maximize. `stage` is the lane's
// measured size: the lane clips its contents, so a shorter lane gets a wider, shorter menu.
export function CameraMenu({ angle, onChange, stage, compact, blocked }: {
  angle: Angle; onChange: (angle: Angle) => void; stage: { width: number; height: number };
  compact: boolean; blocked: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<ComponentRef<typeof View>>(null);
  const trigger = useRef<ComponentRef<typeof View>>(null);
  const usedKeyboard = useRef(false);
  const columns = menuColumns(stage.width, stage.height);

  function close() {
    setOpen(false);
    if (!web) return;
    const button = trigger.current as unknown as HTMLElement | null;
    // Keyboard players carry on from the button. Otherwise drop focus so Space keeps rolling.
    if (usedKeyboard.current) button?.focus({ preventScroll: true });
    else button?.blur();
  }
  function choose(option: Angle) {
    onChange(option);
    close();
  }

  useEffect(() => { if (blocked) setOpen(false); }, [blocked]);

  useEffect(() => {
    if (!open || !web) return;
    const node = root.current as unknown as HTMLElement;
    const items = [...node.querySelectorAll<HTMLElement>(`[role="${itemRole}"]`)];
    items.find(item => item.getAttribute("aria-checked") === "true")?.focus({ preventScroll: true });
    const onPointer = (event: PointerEvent) => {
      usedKeyboard.current = false;
      if (!node.contains(event.target as Node)) setOpen(false);
    };
    // Capture first: the game aims with arrows, rolls with Space and leaves Maximize with Escape.
    const onKey = (event: KeyboardEvent) => {
      usedKeyboard.current = true;
      if (event.key === "Tab") return close();
      const at = items.indexOf(document.activeElement as HTMLElement);
      const step = ({ ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns } as Record<string, number>)[event.key];
      if (event.key === "Escape") close();
      else if (at < 0) return;
      else if (step) items[(at + step + items.length) % items.length].focus();
      else if (event.key === "Home") items[0].focus();
      else if (event.key === "End") items[items.length - 1].focus();
      else if (event.code === "Space") { if (!event.repeat) choose(angles[at]); }
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, columns]);

  return <>
    {open && !web && <Pressable accessibilityLabel="Close camera menu" onPress={close} style={styles.backdrop} />}
    <View ref={root} pointerEvents="box-none" style={styles.root}>
      <Pressable ref={trigger} nativeID="bowling-camera" accessibilityRole="button" accessibilityLabel={"Camera: " + angle}
        aria-expanded={open} disabled={blocked} onPress={() => open ? close() : setOpen(true)}
        style={[styles.trigger, { width: compact ? 38 : 112 }, open && styles.triggerOpen]}
        {...(web ? { title: "Camera angle", "aria-haspopup": "menu" } as object : {})}>
        <Svg width={20} height={20} viewBox="0 0 24 24">
          <Path d="M3 7h11v10H3zM14 11l7-4v10l-7-4" stroke="#ffe2a8" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </Svg>
        {!compact && <Text numberOfLines={1} style={styles.current}>{angle}</Text>}
        {!compact && <Svg width={12} height={12} viewBox="0 0 24 24">
          <Path d={open ? "M5 15l7-7 7 7" : "M5 9l7 7 7-7"} stroke="#ffe2a8" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </Svg>}
      </Pressable>
      {open && <View role="menu" aria-label="Camera angle" style={[styles.menu,
        { width: Math.min(stage.width - 20, [0, 148, 208, 0, 296][columns]), maxHeight: stage.height - 66 },
        web && ({ overflowY: "auto" } as object)]}>
        {angles.map(option => <Pressable key={option} role={itemRole} aria-checked={angle === option}
          onPress={() => choose(option)} style={[styles.item, { width: `${100 / columns}%` }]}>
          <View style={[styles.itemFace, angle === option && styles.selected]}>
            <Text style={[styles.label, angle === option && styles.selectedLabel]}>{option}</Text>
          </View>
        </Pressable>)}
      </View>}
    </View>
  </>;
}

const styles = StyleSheet.create({
  backdrop: { position: "absolute", zIndex: 5, top: 0, left: 0, right: 0, bottom: 0 },
  root: { position: "absolute", zIndex: 6, top: 10, right: web ? 60 : 10 },
  trigger: { height: 38, borderRadius: 10, flexDirection: "row", gap: 6, alignItems: "center", justifyContent: "center",
    backgroundColor: "rgba(8, 12, 24, 0.82)", borderWidth: 1, borderColor: "rgba(255, 207, 107, 0.7)" },
  triggerOpen: { backgroundColor: "#33234a", borderColor: "#ffe2a8" },
  current: { color: "#ffe2a8", fontSize: 13, fontWeight: "800", width: 50 },
  // Lines up with the lane's right edge, under Maximize.
  menu: { position: "absolute", top: 48, right: web ? -50 : 0, flexDirection: "row", flexWrap: "wrap", padding: 4, borderRadius: 14,
    backgroundColor: "rgba(22, 16, 40, 0.96)", borderWidth: 1, borderColor: "rgba(255, 207, 107, 0.55)",
    boxShadow: "0 12px 28px rgba(0,0,0,0.55)" },
  item: { height: 42, padding: 1 },
  itemFace: { flex: 1, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  selected: { backgroundColor: "#82e5ed" },
  label: { color: "#e5ddfa", fontSize: 13, fontWeight: "800", letterSpacing: .3 },
  selectedLabel: { color: "#19132a" },
});
