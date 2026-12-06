/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */

// Dictation audio -> 16 kHz mono 16-bit PCM WAV, in the browser (TASK-0023). MediaRecorder gives webm/opus (Chrome,
// Android) or mp4/aac (Safari, iOS); the ai-gateway takes only WAV so it needs no decoder (it runs on the stdlib).
// The audio stays in memory: never stored on the phone.

export const TARGET_RATE = 16000;

/** PCM16 little-endian WAV from mono float samples in [-1, 1]. */
export function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

type AudioCtxCtor = new (opts?: { sampleRate?: number }) => AudioContext;
type OfflineCtxCtor = new (channels: number, length: number, sampleRate: number) => OfflineAudioContext;

/** Decode whatever MediaRecorder produced and resample to 16 kHz mono (Web Audio, no library). */
export async function toWav16k(recording: Blob): Promise<Blob> {
  const w = window as unknown as { AudioContext?: AudioCtxCtor; webkitAudioContext?: AudioCtxCtor; OfflineAudioContext?: OfflineCtxCtor };
  const Ctx = w.AudioContext ?? w.webkitAudioContext;
  if (!Ctx || !w.OfflineAudioContext) {
    throw new Error('web-audio-unsupported');
  }
  const ctx = new Ctx();
  try {
    const decoded = await ctx.decodeAudioData(await recording.arrayBuffer());
    const length = Math.max(1, Math.ceil(decoded.duration * TARGET_RATE));
    const off = new w.OfflineAudioContext(1, length, TARGET_RATE);
    const src = off.createBufferSource();
    src.buffer = decoded; // multi-channel input is down-mixed to the 1-channel destination
    src.connect(off.destination);
    src.start();
    const rendered = await off.startRendering();
    return encodeWav(rendered.getChannelData(0), TARGET_RATE);
  } finally {
    void ctx.close?.();
  }
}
