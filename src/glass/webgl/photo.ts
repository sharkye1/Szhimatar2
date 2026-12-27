import { convertFileSrc } from '@tauri-apps/api/tauri';
import { readBinaryFile } from '@tauri-apps/api/fs';

export async function loadPhoto(path: string) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = convertFileSrc(path);
  try {
    await img.decode();
  } catch {
    // A CSS background can load even when the asset protocol lacks WebGL CORS headers.
    const url = URL.createObjectURL(new Blob([new Uint8Array(await readBinaryFile(path))]));
    try {
      img.src = url;
      await img.decode();
    } finally { URL.revokeObjectURL(url); }
  }
  return createImageBitmap(img);
}
