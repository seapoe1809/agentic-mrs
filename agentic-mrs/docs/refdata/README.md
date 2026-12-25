# Reference data (owner: setup agent)

Licensed sets are loaded from `refdata-local/` (git-ignored) — never committed. Plan §4.1.

| Data set | Version | Source | License | Loader | Checksum | Refresh |
|---|---|---|---|---|---|---|
| CIEL | | OCL | free | Initializer | | quarterly |
| ICD-10-CM | | CMS/CDC | public domain | | | annual (Oct 1) |
| LOINC | | Regenstrief | free, registration | | | semi-annual |
| RxNorm | | NLM | UMLS license | | | monthly |
| SNOMED CT US | | NLM | UMLS license | | | semi-annual |
| CPT | | AMA | **paid — operator supplies** | | | annual |
| HCPCS II | | CMS | public domain | | | quarterly |
| CVX/MVX | | CDC | public domain | | | as released |
| NUCC taxonomy | | NUCC | free | | | semi-annual |
| CARC/RARC | | X12/WPC | public lists | | | 3×/year |
| NCCI / MUE | | CMS | public | | | quarterly |
| Synthea | v3.3.0 (`synthea-with-dependencies.jar`; 200 pts, `-s 42 -cs 42 -r 20260101 -e 20261203`, MA, 5 y history) | MITRE (GitHub release) | Apache-2.0 | `make seed-patients` (`docker/seed/`) | sha256 `8ba04f7d73abadd5a377e41edf24c5c83935a1cb07c6d982cd5db731ef1cf445` | on demand |
| Synthea long history (TASK-0047) | same jar + sha; 7 pts in 4 cohorts, seeds 4701-4704, `-r 20261215 -e 20261214`, `-a` age band, `-k docker/seed/synthea-keep/*.json`, MA, 20 y history | same | Apache-2.0 | `make seed-long-history` | same sha256 | on demand |
| Whisper speech model (BUG-0395, not reference data: ASR weights for `/v1/transcribe`) | faster-whisper `small.en` (CTranslate2 int8 at load), HF `Systran/faster-whisper-small.en` revision `d1d751a5f8271d482d14ca55d9e2deeebbae577f`; runtime faster-whisper 1.2.1 / ctranslate2 4.9.5 | Hugging Face (public) | MIT | `make asr-setup` (`docker/ai-gateway/host.sh asr-setup` -> `docker/data/asr-models`, then offline) | `model.bin` sha256 `62b2a45b05ee59acb4a5341b33ee35e041395d378d418a18acfe4c9e768ee37a` | on model change (`make ai-eval-transcribe` first) |

## Synthea seed notes
- Generated on demand into `docker/data/synthea/` (git-ignored); nothing generated is committed.
- Loaded: Patient, Condition, AllergyIntolerance via fhir2; vitals + basic labs (last 4 encounters/patient) as REST visits/encounters.
- LOINC -> CIEL for vitals/labs is a static table in `docker/seed/load_synthea.py` (the reference CIEL subset has almost no LOINC maps); only exact-unit matches load, nothing is converted.
- SNOMED conditions/allergens without a CIEL mapping are skipped (about 2/3 of Synthea conditions on 2026-12-03); medications and procedures not loaded yet.
- Long history (`make seed-long-history`, TASK-0047): `load_synthea.py --visits 0 --since-years 20 --immunizations` loads every encounter with mapped vitals/labs in the last 20 years, plus CVX vaccines via a static CVX -> CIEL table (answers of CIEL 984 only; influenza, varicella, hepatitis A, HPV, MCV4, zoster, COVID-19 have no answer and are skipped and counted). Extra exact-unit labs: creatinine mg/dL (CIEL 164364), eGFR (161133), calcium, CO2, urine ACR, WBC, haematocrit, MCV; head circumference. Keep-modules (`docker/seed/synthea-keep/`) select DM2+HTN, CKD stage 1-5, asthma; the child cohort has no filter.

## Workflow seed (`make seed-workflow`, TASK-0016)
- `docker/seed/seed_workflow.py` (stdlib, REST/FHIR only) puts a synthetic clinic day on 12 adult Synthea patients (+4 with appointments tomorrow): visits today at Outpatient Clinic, queue entries (Waiting / In Service / Finished), appointments today (3 checked in) and tomorrow, bills (6 PENDING, 4 PAID), 8 active drug orders, a demo patient flag, 6 Visit Notes, 120 lab results today with 3 outside the knowledgebase critical limits (backend sets HH/LL).
- Bill lines are knowledgebase work units + outpatient modifiers; prices are read back from the KB-generated cashier item prices on the server. Lab values derive from the KB reference ranges. Notes, flags and comments say "synthetic"/"DEMO".
- Phone numbers `555-0100`..`555-0115` (reserved fictional range) as the "Telephone Number" person attribute; made searchable by `docker/initializer/personattributetypes/` (W-11), so `GET /patient?q=<phone>` finds them.
- "Today" = the local day of the machine running it. Idempotent the same day; on a later day it closes the previous day's open seeded visits/queue entries and seeds a fresh day. PENDING bills from earlier days stay.
- Billing only accepts payments from a user who is a provider, so the seed gives the dev `admin` person a provider record (`DEV-ADMIN-CASHIER`, fictitious credential attributes, SEC-0151).
