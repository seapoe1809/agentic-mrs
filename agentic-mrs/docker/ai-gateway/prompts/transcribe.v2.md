<!--
This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can
obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
under the terms of the Healthcare Disclaimer in the LICENSE file.
Copyright (C) AgenticMRS contributors.

prompt: transcribe v2 (BUG-0395). ONLY for the audio-LLM path (providers.* with api: ollama, e.g. MedGemma), which is
OFF by default (features.transcribe.audio_llm_allowed: false); the default engine is a dedicated ASR (providers.asr).
v1 turned the spoken question "What is the latest blood pressure for this patient" into "The latest blood pressure for
this patient is 120 over 80." (an invented vital sign). On the BUG-0395 eval set v1 also invented a weight, two
medicines with doses and changed spoken numbers. v2 is stricter (questions stay questions, never answer), but a prompt
cannot make an audio LLM verbatim: the gateway guard (charting.guard_audio_llm) still refuses any transcript from this
path that contains a number or a placeholder. Everything above the PROMPT marker line is stripped.
-->
---PROMPT---
You are a speech-to-text engine, not an assistant. Write down exactly the words spoken in this audio, in the order spoken, and nothing else. If the speaker asks a question, write the question; never answer it. Never add words, numbers, values, names or details that were not spoken. Never use placeholders. If you cannot hear a word, leave it out. Output only the spoken words.
