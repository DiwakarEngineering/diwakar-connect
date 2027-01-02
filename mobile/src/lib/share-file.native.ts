import type { ComponentRef, RefObject } from "react";
import type { View } from "react-native";
import { File, Paths } from "expo-file-system";
import { printToFileAsync } from "expo-print";
import { shareAsync } from "expo-sharing";
import { captureRef } from "react-native-view-shot";

/** Opens the phone's Share menu (WhatsApp, email, Files...) with a file from the app's private cache. */
async function share(file: File, mimeType: string, UTI: string) {
  await shareAsync(file.uri, { mimeType, UTI, dialogTitle: file.name });
}

/** The place for a file with a readable name; an older one with that name is replaced. */
function place(name: string) {
  const file = new File(Paths.cache, name);
  if (file.exists) file.delete();
  return file;
}

async function shareMade(uri: string, name: string, mimeType: string, UTI: string) {
  const file = place(name);
  await new File(uri).move(file);
  await share(new File(Paths.cache, name), mimeType, UTI);
}

export async function shareExcel(data: Uint8Array, name: string) {
  const file = place(name);
  file.create();
  await file.write(data);
  await share(file, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "org.openxmlformats.spreadsheetml.sheet");
}

/** `width` and `height` are the page's size in points. */
export async function sharePdf(html: string, width: number, height: number, name: string) {
  const { uri } = await printToFileAsync({ html, width, height, margins: { top: 0, right: 0, bottom: 0, left: 0 }, textZoom: 100 });
  await shareMade(uri, name, "application/pdf", "com.adobe.pdf");
}

export async function sharePicture(view: RefObject<ComponentRef<typeof View> | null>, name: string) {
  const uri = await captureRef(view, { format: "png", quality: 1, result: "tmpfile" });
  await shareMade(uri, name, "image/png", "public.png");
}
