import type { ComponentRef, RefObject } from "react";
import type { View } from "react-native";

/** Browser preview of the app: the Excel file is downloaded; pictures and PDFs need the phone. */
export async function shareExcel(data: Uint8Array, name: string) {
  const url = URL.createObjectURL(new Blob([data as BlobPart]));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const phoneOnly = async () => {
  throw new Error("This works in the phone app.");
};
export const sharePdf: (html: string, width: number, height: number, name: string) => Promise<void> = phoneOnly;
export const sharePicture: (view: RefObject<ComponentRef<typeof View> | null>, name: string) => Promise<void> = phoneOnly;
