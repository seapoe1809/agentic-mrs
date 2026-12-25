<!--
This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can
obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
under the terms of the Healthcare Disclaimer in the LICENSE file.
Copyright (C) AgenticMRS contributors.

prompt: transcribe ASR spelling hint v1 (BUG-0395). Passed to a dedicated speech recogniser (faster-whisper
initial_prompt / OpenAI-compatible `prompt` field) as PRECEDING TEXT, not as an instruction: it biases spelling of
medical words only. Keep it a plain word list (Whisper reads at most ~224 tokens of it). Generic common primary-care
drug names (India + US) and lab words; NOT tuned to the eval clips (tests/transcribe_eval/cases.json). No numbers or
values here: anything here could be echoed on noise, and the gateway guard flags numbers that look added.
Everything above the PROMPT marker line is stripped.
-->
---PROMPT---
Clinic dictation. Paracetamol, ibuprofen, aspirin, amoxicillin, azithromycin, ciprofloxacin, doxycycline, cefixime, metronidazole, metformin, glimepiride, insulin, sitagliptin, amlodipine, losartan, telmisartan, lisinopril, enalapril, metoprolol, atenolol, hydrochlorothiazide, furosemide, spironolactone, atorvastatin, rosuvastatin, clopidogrel, warfarin, omeprazole, pantoprazole, ondansetron, salbutamol, montelukast, prednisolone, levothyroxine, cetirizine, sertraline, hemoglobin A1C, creatinine, potassium, sodium, dysuria, milligrams.
