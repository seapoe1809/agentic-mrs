#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""kb_sync validator tests (TASK-0043): immunization `uuids` / `record` / `record_after`, reference-range
`concept_uuid` + per-row draft status. Each negative case runs the real `kb_sync.main(check_only=True)` on the
knowledgebase with ONE value changed in memory (files are never written) and expects it to fail.

  python3 -I knowledgebase/sync/test_kb_sync.py      (part of `make kb-check`; offline, no server needed)
"""
import contextlib, copy, io, os, sys, unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # -I drops the script dir from sys.path
os.environ["KB_OFFLINE"] = "1"                                     # no live concept lookups in unit tests
import kb_sync  # noqa: E402

REAL_LOAD = kb_sync.load
IMM, RANGES = "clinical/immunization-schedule.json", "labs/reference-ranges.json"


def run_check(rel=None, mutate=None):
    """kb_sync.main(--check) with `mutate(doc)` applied to the loaded `rel`; returns (exit code, error lines)."""
    def load(r):
        d = REAL_LOAD(r)
        if r == rel:
            d = copy.deepcopy(d)
            mutate(d)
        return d
    kb_sync.errors.clear(); kb_sync.warnings.clear()
    kb_sync.load = load
    try:
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            rc = kb_sync.main(True)
    finally:
        kb_sync.load = REAL_LOAD
    return rc, list(kb_sync.errors)


def series(doc, sid):
    for sch in doc["schedules"].values():
        for se in sch.get("series", []):
            if se.get("id") == sid:
                return se
    raise AssertionError(f"series {sid} not in the schedule (test data moved?)")


class Immunizations(unittest.TestCase):
    def test_knowledgebase_as_is_passes(self):
        rc, errs = run_check()
        self.assertEqual((rc, errs), (0, []))

    def assert_fails(self, mutate, needle):
        rc, errs = run_check(IMM, mutate)
        self.assertEqual(rc, 1, "bad value must fail kb-check")
        self.assertTrue(any(needle in e for e in errs), errs)

    def test_record_not_in_series_fails(self):
        self.assert_fails(lambda d: series(d, "penta-dpt")["doses"][0].update(record="886"), "record: '886' must be one of")

    def test_record_after_record_not_in_series_fails(self):
        self.assert_fails(lambda d: series(d, "penta-dpt")["doses"][0]["record_after"].update(record="99999"), "record_after.record")

    def test_record_after_bad_age_fails(self):
        self.assert_fails(lambda d: series(d, "penta-dpt")["doses"][0]["record_after"].update(age="one year"), "age 'one year'")

    def test_record_after_wrong_shape_fails(self):
        self.assert_fails(lambda d: series(d, "penta-dpt")["doses"][0].update(record_after="781"), "record_after must be")

    def test_record_must_be_string(self):
        self.assert_fails(lambda d: series(d, "penta-dpt")["doses"][3].update(record=781), "must be one of")

    def test_bad_uuid_in_uuids_fails(self):
        self.assert_fails(lambda d: series(d, "je").update(uuids=["not-a-uuid"]), "uuids must be a list of concept uuids")

    def test_uuids_not_a_list_fails(self):
        self.assert_fails(lambda d: series(d, "je").update(uuids="496c0c4c-d7fb-448e-b3d6-f7fca89cf4f7"), "uuids must be a list")

    def test_record_may_name_a_uuid_of_the_series(self):
        uid = "496c0c4c-d7fb-448e-b3d6-f7fca89cf4f7"
        rc, errs = run_check(IMM, lambda d: series(d, "je")["doses"][0].update(record=uid))
        self.assertEqual((rc, errs), (0, []))

    def test_record_may_name_the_ciel_uuid_form(self):
        rc, errs = run_check(IMM, lambda d: series(d, "penta-dpt")["doses"][3].update(record=kb_sync.ciel_uuid(781)))
        self.assertEqual((rc, errs), (0, []))


class ReferenceRanges(unittest.TestCase):
    def test_draft_rows_are_not_synced(self):
        labs = REAL_LOAD(RANGES)
        drafts = [r for r in labs["ranges"] if r.get("status") == "draft"]
        self.assertTrue(drafts, "expected the draft urine ACR row (TASK-0043)")
        synced = kb_sync.synced_ranges(labs)
        self.assertFalse(any(r.get("status") == "draft" for r in synced))
        self.assertEqual(len(synced), len(labs["ranges"]) - len(drafts))

    def test_concept_uuid_row_keys_by_its_uuid(self):
        self.assertEqual(kb_sync.range_concept({"concept_uuid": "8530eea9-f3c8-44d5-a560-b7314d878232"}), "8530eea9-f3c8-44d5-a560-b7314d878232")
        self.assertEqual(kb_sync.range_concept({"ciel": 1133}), kb_sync.ciel_uuid(1133))

    def test_both_keys_fail(self):
        rc, errs = run_check(RANGES, lambda d: d["ranges"][-1].update(ciel=164948))
        self.assertEqual(rc, 1)
        self.assertTrue(any("exactly one of ciel / concept_uuid" in e for e in errs), errs)

    def test_bad_concept_uuid_fails(self):
        rc, errs = run_check(RANGES, lambda d: d["ranges"][-1].update(concept_uuid="8530eea9"))
        self.assertEqual(rc, 1)
        self.assertTrue(any("bad concept_uuid" in e for e in errs), errs)

    def test_bad_row_status_fails(self):
        rc, errs = run_check(RANGES, lambda d: d["ranges"][-1].update(status="ready"))
        self.assertEqual(rc, 1)
        self.assertTrue(any("status must be draft|approved" in e for e in errs), errs)


CRIT = "labs/critical-notification.json"


class CriticalNotification(unittest.TestCase):
    """TASK-0046 / ADR 0010: the record's concepts must exist in the Initializer CSV with the right datatypes."""

    def assert_fails(self, mutate, needle):
        rc, errs = run_check(CRIT, mutate)
        self.assertEqual(rc, 1, "bad value must fail kb-check")
        self.assertTrue(any(needle in e for e in errs), errs)

    def test_config_lists_concepts_and_methods(self):
        cfg = kb_sync.critical_notification_config(REAL_LOAD(CRIT))
        self.assertEqual(cfg["groupConcept"], "c7e1a046-0000-4000-8000-000000000020")
        self.assertEqual([m["id"] for m in cfg["methods"]], ["telephone", "in-person", "secure-message", "other"])
        self.assertEqual(cfg["defaultMethod"], "telephone")
        self.assertEqual(cfg["status"], "draft")

    def test_unknown_concept_fails(self):
        self.assert_fails(lambda d: d["record"].update(person="c7e1a046-0000-4000-8000-0000000000ff"), "record.person")

    def test_wrong_datatype_fails(self):
        self.assert_fails(lambda d: d["record"].update(read_back=d["record"]["note"]), "expected Boolean")

    def test_method_not_an_answer_fails(self):
        self.assert_fails(lambda d: d["methods"][0].update(uuid=d["record"]["note"]), "not an answer of the method concept")

    def test_default_method_must_exist(self):
        self.assert_fails(lambda d: d.update(default_method="fax"), "default_method")

    def test_verbal_must_be_bool(self):
        self.assert_fails(lambda d: d["methods"][1].update(verbal="yes"), "verbal must be true|false")


GUARD = "clinical/guardian-consent.json"


class GuardianConsent(unittest.TestCase):
    """TASK-0048 / ADR 0012: consent record concepts, answer lists and guardian relationship types."""

    def assert_fails(self, mutate, needle):
        rc, errs = run_check(GUARD, mutate)
        self.assertEqual(rc, 1, "bad value must fail kb-check")
        self.assertTrue(any(needle in e for e in errs), errs)

    def test_real_file_passes(self):
        rc, errs = run_check()
        self.assertFalse([e for e in errs if "guardian-consent" in e], errs)

    def test_config_lists_types_and_consent(self):
        cfg = kb_sync.guardian_config(REAL_LOAD(GUARD))
        self.assertEqual(cfg["childUnderYears"], 18)
        self.assertEqual([t["uuid"] for t in cfg["relationshipTypes"]],
                         ["2b8aaf80-1057-42a0-ac07-939d01f56837", "8d91a210-c2cc-11de-8d13-0010c6dffd0f"])
        self.assertTrue(all(t["guardianSide"] == "A" for t in cfg["relationshipTypes"]))
        self.assertEqual(cfg["consent"]["groupConcept"], "6a1d9e70-0000-4000-8000-000000000020")
        self.assertEqual([s["id"] for s in cfg["consent"]["scopes"]], ["care", "messages", "sharing", "research-ai"])
        self.assertEqual(cfg["status"], "draft")

    def test_unknown_concept_fails(self):
        self.assert_fails(lambda d: d["record"].update(note="6a1d9e70-0000-4000-8000-0000000000ff"), "record.note")

    def test_wrong_datatype_fails(self):
        self.assert_fails(lambda d: d["record"].update(given_by=d["record"]["decision"]), "expected Text")

    def test_scope_not_an_answer_fails(self):
        self.assert_fails(lambda d: d["scopes"][0].update(uuid=d["decisions"][0]["uuid"]), "not an answer of the scope concept")

    def test_bad_guardian_side_fails(self):
        self.assert_fails(lambda d: d["relationship_types"][0].update(guardian_side="X"), "guardian_side")

    def test_child_age_bounds(self):
        self.assert_fails(lambda d: d.update(child_under_years=40), "child_under_years")

    def test_default_verification_must_exist(self):
        self.assert_fails(lambda d: d.update(default_verification="fax"), "default_verification")


class PaymentModesRetire(unittest.TestCase):
    """BUG-0081: billing-module stock payment modes are retired via `retire_stock`, never as active knowledgebase modes."""
    PM = "billing/payment-modes.json"

    def assert_fails(self, mutate, needle):
        rc, errs = run_check(self.PM, mutate)
        self.assertEqual(rc, 1, "bad value must fail kb-check")
        self.assertTrue(any(needle in e for e in errs), errs)

    def test_retire_uuid_may_not_be_a_knowledgebase_mode(self):
        self.assert_fails(lambda d: d["retire_stock"]["modes"][0].update(uuid=d["modes"][0]["uuid"]), "duplicate uuid")

    def test_retire_bad_uuid_fails(self):
        self.assert_fails(lambda d: d["retire_stock"]["modes"][0].update(uuid="nope"), "bad uuid")

    def test_retire_status_must_be_draft_or_approved(self):
        self.assert_fails(lambda d: d["retire_stock"].update(status="maybe"), "retire_stock.status")

    def test_stock_cash_is_listed_for_retirement(self):
        retired = {m["uuid"] for m in REAL_LOAD(self.PM)["retire_stock"]["modes"]}
        self.assertIn("526bf278-ba81-4436-b867-c2f6641d060a", retired)


if __name__ == "__main__":
    unittest.main(verbosity=1)
