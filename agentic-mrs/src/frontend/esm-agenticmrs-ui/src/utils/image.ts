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

/**
 * BUG-0211: get a result / record photo under `maxBytes` before upload. A phone camera photo is 2–6 MB (owner's iPhone:
 * 1.9 MB, refused with 413 by the gateway's body limit). JPG/PNG already small enough are sent untouched (full detail).
 * Anything else the browser can decode (a big JPG/PNG, HEIC on iPhone Safari, WebP) is drawn at most `maxPx` on the long
 * side and saved as JPEG, stepping quality and size down until it fits. Re-encoding drops EXIF (GPS, device). When the
 * browser cannot decode it, the original comes back and the normal type / size checks decide.
 */
// SEC[P3|PHI-AT-REST|SEC-1390]: a result / record photo already under the limit is uploaded as taken, EXIF (GPS location, device, time) included, and the camera original stays in the phone gallery / picker cache outside the app; decide with SEC-0472 whether every photo is re-encoded (EXIF stripped) before production
export async function prepareImageForUpload(file: File, opts: { maxBytes: number; maxPx: number }): Promise<File> {
  const small = (file.type === 'image/jpeg' || file.type === 'image/png') && file.size <= opts.maxBytes;
  if (!file.type.startsWith('image/') || small || typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return file;
  }
  let bmp: ImageBitmap | undefined;
  try {
    bmp = await createImageBitmap(file);
    const steps: Array<[number, number]> = [
      [1, 0.85],
      [1, 0.7],
      [0.75, 0.7],
      [0.5, 0.6],
    ];
    const stem = (file.name ?? '').replace(/\.[^.]*$/, '') || 'photo';
    let last: Blob | null = null;
    for (const [scale, quality] of steps) {
      const size = fitWithin(bmp.width, bmp.height, Math.round(opts.maxPx * scale));
      const canvas = document.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return file;
      }
      ctx.drawImage(bmp, 0, 0, size.width, size.height);
      last = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (!last) {
        return file;
      }
      if (last.size <= opts.maxBytes) {
        break;
      }
    }
    return last ? new File([last], `${stem}.jpg`, { type: 'image/jpeg' }) : file;
  } catch {
    return file;
  } finally {
    bmp?.close?.();
  }
}
