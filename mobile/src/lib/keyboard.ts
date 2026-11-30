import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, Platform, type LayoutChangeEvent } from "react-native";

/**
 * Keeps content above the on-screen keyboard on Android.
 *
 * The app draws edge to edge (behind the status and navigation bars), and in that mode
 * Android no longer shrinks the window when the keyboard opens - so a composer at the
 * bottom of the screen ends up underneath the keyboard. This measures the keyboard and
 * returns the padding to add at the bottom. If a device does still shrink the window
 * (the view's height drops by about the keyboard's height), no padding is added, so the
 * space is never doubled. iOS is handled by KeyboardAvoidingView and gets 0 here.
 */
export function useKeyboardInset() {
  const [keyboard, setKeyboard] = useState(0);
  const [heights, setHeights] = useState({ closed: 0, now: 0 });
  const open = useRef(false);

  useEffect(() => {
    if (Platform.OS !== "android") return;
    const show = Keyboard.addListener("keyboardDidShow", (e) => {
      open.current = true;
      setKeyboard(Math.max(0, Math.round(e.endCoordinates.height)));
    });
    const hide = Keyboard.addListener("keyboardDidHide", () => {
      open.current = false;
      setKeyboard(0);
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    setHeights((prev) => ({ closed: open.current ? prev.closed : h, now: h }));
  }, []);

  const systemResized = keyboard > 0 && heights.closed > 0 && heights.now < heights.closed - keyboard * 0.5;
  return { padding: keyboard > 0 && !systemResized ? keyboard : 0, keyboardOpen: keyboard > 0, onLayout };
}
