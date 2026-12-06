<!--
This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can
obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
under the terms of the Healthcare Disclaimer in the LICENSE file.
Copyright (C) AgenticMRS contributors.

prompt: transcribe v1 (TASK-0023). Sent with the audio to the LOCAL audio-capable model (MedGemma 2 via Ollama).
Chosen on 2026-12-04 from synthetic dictation clips: a longer prompt that asked for "digits with units" made MedGemma
invent a whole history ("55-year-old male ..."); this short verbatim prompt did not. Keep it short. Everything above
the PROMPT marker line is stripped; there is no USER part (the audio is the user content).
-->
---PROMPT---
Transcribe this medical dictation verbatim. Use standard spelling for medical terms and medication names. Never add words that were not spoken, and never use placeholders like [PatientName] or [Date]. Output only the transcript.
