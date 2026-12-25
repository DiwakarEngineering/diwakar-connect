/** Browser preview of the app: the same as saved.native.ts, in this tab only. */
const NAME = "dc-app-start";

export function readSaved(): string | null {
  try {
    return sessionStorage.getItem(NAME);
  } catch {
    return null;
  }
}

export function writeSaved(text: string) {
  try {
    sessionStorage.setItem(NAME, text);
  } catch {
    // storage unavailable
  }
}

export function clearSaved() {
  try {
    sessionStorage.removeItem(NAME);
  } catch {
    // storage unavailable
  }
}
