/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */

/** Target size for a photo whose long side is at most `maxPx` (never enlarged). */
export function fitWithin(width: number, height: number, maxPx: number): { width: number; height: number } {
  const long = Math.max(width, height);
  if (!long || long <= maxPx) {
    return { width, height };
  }
  const k = maxPx / long;
  return { width: Math.round(width * k), height: Math.round(height * k) };
}

/**
 * Shrink a camera photo on the phone before upload (a 12 MP photo is 3–6 MB; the server limit is 5 MB). Re-encodes as
 * JPEG, which also drops the camera's EXIF metadata (location, device). Returns the original file when the browser
 * cannot decode it (old WebView, tests) or when it is already small enough.
 */
export async function shrinkImage(file: File, maxPx: number, quality = 0.85): Promise<Blob & { type: string; name?: string }> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return file;
  }
  try {
    const bmp = await createImageBitmap(file);
    const size = fitWithin(bmp.width, bmp.height, maxPx);
    if (size.width === bmp.width && file.type === 'image/jpeg') {
      bmp.close?.();
      return file;
    }
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return file;
    }
    ctx.drawImage(bmp, 0, 0, size.width, size.height);
    bmp.close?.();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    return blob ? Object.assign(blob, { name: 'patient-photo.jpg' }) : file;
  } catch {
    return file;
  }
}
