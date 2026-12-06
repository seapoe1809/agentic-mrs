# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Synthetic dictation clip for e2e (TASK-0023 review): text -> 16-bit mono WAV with the system libespeak-ng
(ctypes; no CLI or pip package needed). Synthetic text only, never patient data.
Usage: python3 -I tts_wav.py OUT.wav "text" """
import array
import ctypes
import ctypes.util
import sys
import wave

lib = ctypes.CDLL(ctypes.util.find_library("espeak-ng") or "libespeak-ng.so.1")
CB = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.POINTER(ctypes.c_short), ctypes.c_int, ctypes.c_void_p)
buf = array.array("h")


def _cb(wav, n, _events):
    if wav and n > 0:
        buf.extend(wav[:n])
    return 0


cbf = CB(_cb)
rate = lib.espeak_Initialize(1, 500, None, 0)  # AUDIO_OUTPUT_RETRIEVAL
if rate <= 0:
    sys.exit("espeak-ng init failed")
lib.espeak_SetSynthCallback(cbf)
lib.espeak_SetVoiceByName(b"en-us")
lib.espeak_SetParameter(1, 140, 0)  # espeakRATE, words per minute
text = sys.argv[2].encode()
lib.espeak_Synth(text, len(text) + 1, 0, 1, 0, 0, None, None)
lib.espeak_Synchronize()
silence = array.array("h", [0] * (rate // 2))
with wave.open(sys.argv[1], "wb") as w:
    w.setnchannels(1)
    w.setsampwidth(2)
    w.setframerate(rate)
    w.writeframes((silence + buf + silence).tobytes())
print(f"{rate} Hz, {(len(buf) + rate) / rate:.1f} s")
