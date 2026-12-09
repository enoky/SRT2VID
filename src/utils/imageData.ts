import type { AskImage } from '../types';

/**
 * A picture made small enough to send to Gemini: at most maxSide pixels on its long side, as JPEG in base64. A frame
 * at 1280x704 or a sheet at 1024x1536 is a few megabytes as PNG; at 1024 pixels it is about 150 KB, which keeps a
 * call with eight references well under the server's request limit and costs fewer tokens. Browser only.
 */
export async function toAskImage(blob: Blob, maxSide = 1024): Promise<AskImage> {
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser cannot draw pictures to send.');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    return { mimeType: 'image/jpeg', data: dataUrl.slice(dataUrl.indexOf(',') + 1) };
  } finally {
    bitmap.close();
  }
}
