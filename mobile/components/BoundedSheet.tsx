// mobile/components/BoundedSheet.tsx
// A bottom sheet (transparent Modal) that always fits on the screen.
//
// Why: the app runs edge-to-edge (app.json), so a Modal draws under the status
// bar, and a sheet pinned to the bottom grows upward with its content. A long
// pasted list made the "Paste a list" sheet taller than the screen: the top
// went under the clock and the keyboard covered the rest, Add included.
//
// Here:
//   - the sheet never goes above the top safe area (status bar, notch);
//   - it sits above the keyboard (lib/use-keyboard-inset measures the overlap
//     in window coordinates; works with or without the window resizing);
//   - the body shrinks and scrolls when space runs out, and `footer` (the
//     Cancel / Save buttons) stays visible below it;
//   - the home indicator / navigation bar keeps its bottom padding.
//
// scrollBody={false}: the body doesn't scroll as a whole, for a sheet that has
// its own scrolling list (give that list flexShrink: 1 so it gives way).

import type { ReactNode } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useKeyboardInset } from "../lib/use-keyboard-inset";
import { colors as C } from "../lib/theme";

const TOP_GAP = 8; // space kept between the status bar and the sheet

type Props = {
  visible: boolean;
  onClose: () => void;
  children: ReactNode;
  /** Pinned below the body: always visible. */
  footer?: ReactNode;
  /** Space between the body's items. */
  gap?: number;
  scrollBody?: boolean;
  sheetStyle?: StyleProp<ViewStyle>;
};

export function BoundedSheet({ visible, onClose, children, footer, gap = 12, scrollBody = true, sheetStyle }: Props) {
  const insets = useSafeAreaInsets();
  const kb = useKeyboardInset();
  // With the keyboard up, the keyboard covers the bottom inset already
  const bottomPad = kb.inset > 0 ? 16 : Math.max(insets.bottom, 16) + 16;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close" />
      {/* box-none: taps above the sheet reach the backdrop */}
      <View
        ref={kb.containerRef}
        pointerEvents="box-none"
        style={[styles.overlay, { paddingTop: insets.top + TOP_GAP, paddingBottom: kb.inset }]}
      >
        <View style={[styles.sheet, { gap, paddingBottom: bottomPad }, sheetStyle]}>
          <View style={styles.handle} />
          {scrollBody ? (
            <ScrollView
              style={styles.body}
              contentContainerStyle={{ gap }}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator
            >
              {children}
            </ScrollView>
          ) : (
            <View style={[styles.body, { gap }]}>{children}</View>
          )}
          {footer}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: "flex-end" },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(0,0,0,0.45)" },
  sheet: {
    flexShrink: 1, // never taller than the space between the status bar and the keyboard
    backgroundColor: C.white,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
  },
  // The body gives way first, so the footer is never pushed off the sheet
  body: { flexGrow: 0, flexShrink: 1 },
  handle: { width: 40, height: 4, borderRadius: 2, backgroundColor: C.border, alignSelf: "center" },
});
