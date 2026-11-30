import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, Platform, type LayoutChangeEvent } from "react-native";

type Measurable = { measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void };

/**
 * Keeps content above the on-screen keyboard on Android.
 *
 * The app draws edge to edge (behind the status and navigation bars), and in that mode
 * Android no longer shrinks the window when the keyboard opens, so a composer at the
 * bottom of the screen ends up underneath the keyboard.
 *
 * React Native reports the keyboard's height *without* the navigation bar
 * (ime inset - system bar inset), but our screen extends behind the navigation bar, so
 * padding by that height leaves the composer partly hidden (by exactly the navigation
 * bar's height - most visible with 3-button navigation). Instead we measure the real
 * overlap: where the bottom of this screen is (measured while the keyboard is closed)
 * minus where the keyboard's top edge is (endCoordinates.screenY). That is right for any
 * navigation style, keyboard app or device.
 *
 * If a device does shrink the window itself (the view's height drops by about the
 * keyboard's height), no padding is added, so the space is never doubled. iOS is handled
 * by KeyboardAvoidingView and gets 0 here.
 *
 * `bottomInset` (the safe-area bottom) is only used as a fallback if the screen can't be
 * measured.
 */
export function useKeyboardInset(bottomInset = 0) {
  const [kb, setKb] = useState<{ height: number; top: number } | null>(null);
  const [heights, setHeights] = useState({ closed: 0, now: 0 });
  const [closedBottom, setClosedBottom] = useState<number | null>(null);
  const open = useRef(false);

  useEffect(() => {
    if (Platform.OS !== "android") return;
    // Re-sent while the keyboard stays open if its height changes (emoji panel, toolbar).
    const show = Keyboard.addListener("keyboardDidShow", (e) => {
      open.current = true;
      setKb({ height: Math.max(0, e.endCoordinates.height), top: e.endCoordinates.screenY });
    });
    const hide = Keyboard.addListener("keyboardDidHide", () => {
      open.current = false;
      setKb(null);
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    const wasOpen = open.current;
    setHeights((prev) => ({ closed: wasOpen ? prev.closed : h, now: h }));
    // Where this screen's bottom edge is on screen, measured while the keyboard is closed
    // (padding is added inside the view, so its outer frame doesn't move afterwards).
    const target = e.currentTarget as unknown as Measurable;
    if (!wasOpen && Platform.OS === "android" && typeof target?.measureInWindow === "function") {
      target.measureInWindow((_x, y, _w, height) => {
        if (!open.current && height > 0) setClosedBottom(y + height);
      });
    }
  }, []);

  let padding = 0;
  if (kb && kb.height > 0) {
    const systemResized = heights.closed > 0 && heights.now < heights.closed - kb.height * 0.5;
    if (!systemResized) {
      const measured = closedBottom !== null && kb.top > 0 ? closedBottom - kb.top : NaN;
      // Sanity check the measurement; otherwise fall back to height + navigation bar.
      padding = Number.isFinite(measured) && measured > 0 && measured < kb.height + 200 ? measured : kb.height + bottomInset;
    }
  }
  return { padding: Math.round(padding), keyboardOpen: !!kb, onLayout };
}
