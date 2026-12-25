import { File, Paths } from "expo-file-system";

/**
 * What the app shows the moment it opens (lists, names, my profile), kept in
 * the app's private cache folder: other apps can't read it, and it is not part
 * of the phone's cloud backup.
 */
const NAME = "app-start.json";
let queue: Promise<unknown> = Promise.resolve();

export function readSaved(): string | null {
  try {
    const f = new File(Paths.cache, NAME);
    return f.exists ? f.textSync() : null;
  } catch {
    return null;
  }
}

/** Writes and deletes run one after another, so a sign-out always wins over an earlier save. */
export function writeSaved(text: string) {
  queue = queue.then(() => new File(Paths.cache, NAME).write(text)).catch(() => undefined);
}

export function clearSaved() {
  const remove = () => {
    const f = new File(Paths.cache, NAME);
    if (f.exists) f.delete();
  };
  try {
    remove();
  } catch {
    // tried again below
  }
  queue = queue.then(remove).catch(() => undefined);
}
