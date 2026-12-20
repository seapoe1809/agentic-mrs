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

// ---------------- TASK-0075: the medicine label photo (med-label.v1) ----------------

/** JPEG markers kept by stripJpegMetadata: APP0 (JFIF), APP2 (ICC colour), APP14 (Adobe colour transform). */
const KEEP_APP = new Set([0xe0, 0xe2, 0xee]);

/**
 * Drop the metadata segments of a JPEG byte stream: APP1 (EXIF: GPS, device, time; XMP), APP3-APP13 (IPTC captions
 * and the like), APP15 and comments. The image data is copied as it is (no decode, no quality loss). Returns null when
 * the bytes are not a well-formed JPEG, so the caller never sends something it could not clean.
 */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null;
  }
  const out: Array<Uint8Array> = [bytes.subarray(0, 2)];
  let i = 2;
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) {
      return null;
    }
    let m = bytes[i + 1];
    while (m === 0xff && i + 2 < bytes.length) {
      i++; // fill bytes
      m = bytes[i + 1];
    }
    if (m === undefined) {
      return null;
    }
    if (m === 0xda) {
      out.push(bytes.subarray(i)); // start of scan: the rest is image data (+ EOI)
      break;
    }
    if (m === 0xd9) {
      out.push(bytes.subarray(i, i + 2));
      break;
    }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      out.push(bytes.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (i + 3 >= bytes.length) {
      return null;
    }
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (len < 2 || i + 2 + len > bytes.length) {
      return null;
    }
    const isApp = m >= 0xe0 && m <= 0xef;
    if (!(m === 0xfe || (isApp && !KEEP_APP.has(m)))) {
      out.push(bytes.subarray(i, i + 2 + len));
    }
    i += 2 + len;
  }
  const total = out.reduce((n, p) => n + p.length, 0);
  const joined = new Uint8Array(total);
  let at = 0;
  for (const p of out) {
    joined.set(p, at);
    at += p.length;
  }
  return joined;
}

async function bytesOf(blob: Blob): Promise<Uint8Array> {
  if (typeof (blob as { arrayBuffer?: () => Promise<ArrayBuffer> }).arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(blob);
  });
}

export type LabelPhoto = { kind: 'ready'; blob: Blob } | { kind: 'tooLarge' } | { kind: 'unusable' };

/**
 * TASK-0075 §1: the label photo as the gateway takes it: JPEG, at most `maxPx` (1600) on the long side, at most
 * `maxBytes` (the gateway's 1 MB), and NEVER with the camera's metadata. Unlike prepareImageForUpload, a photo that is
 * already small is still re-encoded (that is what drops EXIF). When the browser cannot decode the photo, a JPEG is
 * cleaned byte-wise (stripJpegMetadata) and sent at its own size if it fits; anything else is refused ('unusable').
 * Nothing is stored: the caller sends the blob once and lets it go.
 */
export async function prepareLabelPhoto(file: Blob, opts: { maxPx: number; maxBytes: number }): Promise<LabelPhoto> {
  if (typeof createImageBitmap === 'function' && typeof document !== 'undefined') {
    let bmp: ImageBitmap | undefined;
    try {
      bmp = await createImageBitmap(file);
      for (const [scale, quality] of [
        [1, 0.85],
        [1, 0.7],
        [0.75, 0.7],
        [0.5, 0.6],
      ] as Array<[number, number]>) {
        const size = fitWithin(bmp.width, bmp.height, Math.round(opts.maxPx * scale));
        const canvas = document.createElement('canvas');
        canvas.width = size.width;
        canvas.height = size.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          break;
        }
        ctx.drawImage(bmp, 0, 0, size.width, size.height);
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (!blob) {
          break;
        }
        if (blob.size <= opts.maxBytes) {
          return { kind: 'ready', blob };
        }
      }
    } catch {
      // not decodable here: the byte-wise path below
    } finally {
      bmp?.close?.();
    }
  }
  if (file.type !== 'image/jpeg') {
    return { kind: 'unusable' };
  }
  let clean: Uint8Array | null = null;
  try {
    clean = stripJpegMetadata(await bytesOf(file));
  } catch {
    clean = null;
  }
  if (!clean) {
    return { kind: 'unusable' };
  }
  if (clean.length > opts.maxBytes) {
    return { kind: 'tooLarge' };
  }
  return { kind: 'ready', blob: new Blob([clean as BlobPart], { type: 'image/jpeg' }) };
}
