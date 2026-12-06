---
name: synthea-fixtures
description: How to generate and load synthetic patients (Synthea) for dev/test in AgenticMRS. Use when seeding data, writing fixtures, or needing realistic test patients. Never use real PHI.
---
# Synthea fixtures

1. Generate (Apache-2.0 Synthea, Java): `java -jar synthea-with-dependencies.jar -p 200 -s 42 Massachusetts` — fixed seed `-s 42` for reproducibility. Output: FHIR R4 bundles in `output/fhir/`.
2. Store generated bundles under `fixtures/synthea/` only if small; otherwise generate on `make seed`.
3. Load through the `fhir2` module REST API (Patient, Encounter, Observation, Condition, MedicationRequest, AllergyIntolerance); map codes to CIEL concepts where needed. (Loader script: to be built in TASK-0002/0003.)
4. Hand-written fixtures must look obviously fake: names like `Test Patient-0001`, SSNs in `000-xx-xxxx` / `999-xx-xxxx` reserved ranges, phone `555-01xx`, addresses on `Example St`.
5. `harness/gates/phi-scan.sh` will reject realistic SSNs/MRNs/emails in fixtures.
