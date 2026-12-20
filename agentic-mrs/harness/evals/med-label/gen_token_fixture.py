# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Writes fixtures/token-v2.json: med-label tokens signed by the gateway's own sign() with a FIXED, PUBLIC TEST KEY, for
the MAR module's verifier tests (TASK-0075 "Token bound to order + patient", SEC-1563). Synthetic data only. The test
key is published in the fixture on purpose and is never the real K (docker/data/secrets/med-label-hmac.key).

    python3 harness/evals/med-label/gen_token_fixture.py   # deterministic: same output every run
"""
import hashlib
import hmac
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "..", "docker", "ai-gateway"))
from app import medlabel  # noqa: E402

TEST_KEY = b"agenticmrs-TEST-ONLY-medlabel-k2"  # 32 bytes, public, test only
assert len(TEST_KEY) == medlabel.KEY_BYTES
USER = "a1b2c3d4-0075-4000-8000-000000000001"
ORDER = "0d7e0075-5a1e-4b0b-9d3e-00000000a001"
PATIENT = "9a7c0075-3f2b-4c1d-8e5f-00000000b001"
OTHER_ORDER = "0d7e0075-5a1e-4b0b-9d3e-00000000a002"
OTHER_PATIENT = "9a7c0075-3f2b-4c1d-8e5f-00000000b002"
IAT = 1797724800  # 2026-12-20T00:00:00Z: the module test must inject its clock (max age check)
IMAGE = b"synthetic-label-photo-0075"  # stands in for the photo bytes: only its sha256 is signed
LABEL = {"drug_name": "hydrOXYzine HCl", "generic_name": None, "strength": {"value": 25, "unit": "mg"},
         "form": "Tablet", "route": "Oral", "patient_name": "Testa Kumari", "patient_identifier": "AMRS-100231",
         "expiry": "2027-06-30", "expiry_text": None}


def mint(payload):
    body = medlabel.canonical(payload)
    return medlabel._b64u(body) + "." + medlabel._b64u(hmac.new(TEST_KEY, body, hashlib.sha256).digest())


def main():
    tok = medlabel.sign(TEST_KEY, LABEL, True, "medgemma", "medgemma-test", USER, IMAGE, ORDER, PATIENT, now=IAT,
                        nonce="00750075" * 4)
    payload = medlabel.verify(TEST_KEY, tok)
    assert payload and payload["v"] == 2
    v1 = {k: v for k, v in payload.items() if k not in ("order", "patient")}
    v1.update(v=1, nonce="00750001" * 4)
    out = {
        "_comment": "SYNTHETIC test fixture (TASK-0075, SEC-1563). test_key is PUBLIC and TEST-ONLY; never the real K. "
                    "Regenerate: python3 harness/evals/med-label/gen_token_fixture.py",
        "test_key_utf8": TEST_KEY.decode("ascii"),
        "test_key_hex": TEST_KEY.hex(),
        "iat": IAT,
        "image_sha256": hashlib.sha256(IMAGE).hexdigest(),
        "context": {"user": USER, "order": ORDER, "patient": PATIENT},
        "valid": {"token": tok, "payload": payload, "expect": "accept when order == dose order and patient == "
                                                              "encounter patient"},
        "cases": [
            {"name": "other_order", "token": tok, "dose_order": OTHER_ORDER, "encounter_patient": PATIENT,
             "expect": "not_done LABEL_TOKEN_CONTEXT"},
            {"name": "other_patient", "token": tok, "dose_order": ORDER, "encounter_patient": OTHER_PATIENT,
             "expect": "not_done LABEL_TOKEN_CONTEXT"},
            {"name": "v1_token", "token": mint(v1), "dose_order": ORDER, "encounter_patient": PATIENT,
             "expect": "not_done LABEL_TOKEN_INVALID"},
            {"name": "order_tampered", "token": medlabel._b64u(medlabel.canonical({**payload, "order": OTHER_ORDER}))
             + "." + tok.split(".")[1], "dose_order": OTHER_ORDER, "encounter_patient": PATIENT,
             "expect": "not_done LABEL_TOKEN_INVALID"},
            {"name": "patient_tampered", "token": medlabel._b64u(medlabel.canonical({**payload, "patient": OTHER_PATIENT}))
             + "." + tok.split(".")[1], "dose_order": ORDER, "encounter_patient": OTHER_PATIENT,
             "expect": "not_done LABEL_TOKEN_INVALID"},
        ],
    }
    os.makedirs(os.path.join(HERE, "fixtures"), exist_ok=True)
    path = os.path.join(HERE, "fixtures", "token-v2.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(out, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    print(path)


if __name__ == "__main__":
    main()
