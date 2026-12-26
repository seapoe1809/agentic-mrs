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
import contextlib, copy, io, json, os, sys, unittest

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


class ButtonCatalogue(unittest.TestCase):
    """TASK-0060: ui/buttons.json is the full button catalogue (screen / location / function) and covers BUTTON_IDS."""
    BTN = "ui/buttons.json"

    def assert_fails(self, mutate, needle):
        rc, errs = run_check(self.BTN, mutate)
        self.assertEqual(rc, 1, "bad value must fail kb-check")
        self.assertTrue(any(needle in e for e in errs), errs)

    @staticmethod
    def entry(d, bid):
        for group in ("buttons", "catalogue", "nav"):
            for e in d.get(group, []):
                if e["id"] == bid:
                    return e
        raise AssertionError(f"{bid} not in the catalogue (test data moved?)")

    def test_code_button_ids_parse(self):
        code = kb_sync.code_button_ids()
        self.assertIsNotNone(code, "shell/buttons.ts BUTTON_IDS not parsed")
        self.assertIn("patient.register", code)
        self.assertEqual(len(code), len(set(code)))

    def test_every_gated_code_id_is_a_switch_in_the_json(self):
        doc = REAL_LOAD(self.BTN)
        switches = {e["id"] for e in doc["buttons"]}
        self.assertEqual(sorted(set(kb_sync.code_button_ids()) - switches), [])
        self.assertTrue(all(e["gated"] is True for e in doc["buttons"]))
        self.assertTrue(all(e["gated"] is False for e in doc["catalogue"]))

    def test_per_switch_default(self):
        # TASK-0059: queue admin switches carry default 0 (admin-only for users matching no persona); bad values fail
        doc = REAL_LOAD(self.BTN)
        cfg = kb_sync.buttons_config(doc)
        for bid in ("queue.create", "queue.edit", "queue.retire"):
            self.assertEqual(cfg["defaults"].get(bid), 0)
        self.assertNotIn("queue.add", cfg["defaults"])
        self.assert_fails(lambda d: self.entry(d, "queue.create").__setitem__("default", 2), "default must be 0 or 1")

    def test_gated_id_missing_from_json_fails(self):
        # a button gated in code (BUTTON_IDS) but dropped from the JSON must fail kb-check
        def drop(d):
            d["buttons"] = [e for e in d["buttons"] if e["id"] != "order.sign"]
        self.assert_fails(drop, "missing from 'buttons'")

    def test_gated_id_moved_to_catalogue_fails(self):
        def move(d):
            e = self.entry(d, "vitals.save")
            d["buttons"].remove(e)
            d["catalogue"].append(dict(e, gated=False))
        self.assert_fails(move, "missing from 'buttons'")

    def test_new_code_id_without_json_entry_fails(self):
        kb_sync.errors.clear(); kb_sync.warnings.clear()
        kb_sync.check_buttons(REAL_LOAD(self.BTN), code_ids=kb_sync.code_button_ids() + ["lab.newThing"])
        self.assertTrue(any("lab.newThing" in e for e in kb_sync.errors), kb_sync.errors)

    def test_missing_structured_field_fails(self):
        for field in ("screen", "location", "function", "writes", "endpoint", "privileges", "sources"):
            with self.subTest(field=field):
                self.assert_fails(lambda d, f=field: self.entry(d, "queue.done").pop(f), f"missing '{field}'")
        self.assert_fails(lambda d: self.entry(d, "medicine.renew").update(function=" "), "missing 'function'")

    def test_duplicate_id_across_groups_fails(self):
        self.assert_fails(lambda d: d["catalogue"].append(dict(self.entry(d, "order.sign"), gated=False)), "more than once")

    def test_wrong_gated_flag_fails(self):
        self.assert_fails(lambda d: self.entry(d, "medicine.renew").update(gated=True), "gated must be false")

    def test_gated_by_must_be_a_switch(self):
        self.assert_fails(lambda d: self.entry(d, "medicine.renew").update(gated_by="medicine.renew"), "gated_by")

    def test_privileges_shape(self):
        self.assert_fails(lambda d: self.entry(d, "queue.done").update(privileges=["Manage Queue Entries"]), "privileges must be")

    def test_queue_admin_buttons_admin_only(self):
        doc = REAL_LOAD(self.BTN)
        for bid in ("queue.create", "queue.edit", "queue.retire"):
            e = self.entry(doc, bid)
            self.assertTrue(e["gated"])
            self.assertEqual(e["privileges"], [["Manage Queues"]])
            for p in kb_sync.load_personas():
                self.assertEqual(p["show"][bid], 1 if p["id"] == "admin" else 0, (p["id"], bid))

    def test_markdown_view_is_current(self):
        import gen_button_catalogue
        self.assertTrue(gen_button_catalogue.is_current(), "docs/design/button-catalogue.md out of date: run make kb-sync")


class PersonaFiles(unittest.TestCase):
    """TASK-0062: ui/<persona>.json (one per file) -> buttons config `personas`; each PERSONAS.md 2-3 check fails kb-check."""
    DOC = "ui/doctor.json"

    def assert_fails(self, mutate, needle, rel=None):
        rc, errs = run_check(rel or self.DOC, mutate)
        self.assertEqual(rc, 1, "bad value must fail kb-check")
        self.assertTrue(any(needle in e for e in errs), errs)

    def test_files_load_in_personas_md_order(self):
        self.assertEqual([p["id"] for p in kb_sync.load_personas()],
                         ["doctor", "nurse", "midlevel", "pharmacist", "lab_tech", "clerk", "admin", "credentialer"])  # TASK-0086: unknown to PERSONA_ORDER = last
        self.assertNotIn("ui/buttons.json", kb_sync.persona_files())
        self.assertNotIn("ui/proposed-buttons.json", kb_sync.persona_files())

    def test_config_carries_policies(self):
        cfg = kb_sync.buttons_config(REAL_LOAD("ui/buttons.json"), kb_sync.load_personas())
        clerk = next(p for p in cfg["personas"] if p["id"] == "clerk")
        self.assertEqual(sorted(clerk), ["acknowledge_scope", "acknowledge_scope_keys", "id", "label", "note_policy", "order_policy", "roles", "show"])
        self.assertEqual(clerk["order_policy"]["sign"], "none")
        self.assertEqual(clerk["note_policy"], {"note_types": ["admin"], "visit_diagnoses": False})
        self.assertIn("referral.save", cfg["ids"])

    def test_inline_personas_in_buttons_json_fail(self):
        self.assert_fails(lambda d: d.__setitem__("personas", [{"id": "admin", "roles": ["x"], "show": {}}]),
                          "inline 'personas'", rel="ui/buttons.json")

    def test_show_key_not_a_button_fails(self):
        self.assert_fails(lambda d: d["show"].__setitem__("order.madeUp", 1), "not buttons / BUTTON_IDS")

    def test_button_missing_from_show_fails(self):
        self.assert_fails(lambda d: d["show"].pop("vitals.save"), "missing 1/0 for ['vitals.save']")

    def test_value_not_0_or_1_fails(self):
        self.assert_fails(lambda d: d["show"].__setitem__("vitals.save", 2), "1 or 0")
        self.assert_fails(lambda d: d["show"].__setitem__("vitals.save", True), "1 or 0")

    def test_duplicate_id_fails(self):
        self.assert_fails(lambda d: d.__setitem__("id", "nurse"), "bad or duplicate id")

    def test_empty_roles_fail(self):
        self.assert_fails(lambda d: d.__setitem__("roles", []), "roles (existing O3 role names) required")

    def test_proposed_show_key_not_proposed_fails(self):
        self.assert_fails(lambda d: d["proposed_show"].__setitem__("referral.save", 1), "not in proposed-buttons.json")

    def test_proposed_show_missing_id_fails(self):
        # TASK-0074 built the last proposed button (medicine.administer): run this only while one is left
        with open(os.path.join(kb_sync.KB, "ui", "proposed-buttons.json"), encoding="utf-8") as f:
            ids = [b["id"] for b in json.load(f).get("buttons", [])]
        if not ids:
            self.skipTest("no proposed buttons left")
        self.assert_fails(lambda d: d["proposed_show"].pop(ids[0]), "proposed_show is missing")

    def test_bad_sign_fails(self):
        self.assert_fails(lambda d: d["order_policy"].__setitem__("sign", "maybe"), "order_policy.sign must be one of")

    def test_bad_order_type_fails(self):
        self.assert_fails(lambda d: d["order_policy"]["order_types"].append("imaging"), "order_types must be from")

    def test_sign_none_with_order_types_fails(self):
        self.assert_fails(lambda d: d["order_policy"]["order_types"].append("lab"), "sign none with order_types", rel="ui/clerk.json")

    def test_cosign_for_unknown_persona_fails(self):
        self.assert_fails(lambda d: d["order_policy"]["can_cosign_for"].append("porter"), "can_cosign_for must list persona ids")

    def test_bad_note_type_fails(self):
        self.assert_fails(lambda d: d["note_policy"]["note_types"].append("diary"), "note_types must be from")

    def test_visit_diagnoses_must_be_bool(self):
        self.assert_fails(lambda d: d["note_policy"].__setitem__("visit_diagnoses", "no"), "visit_diagnoses must be true/false")

    def test_acknowledge_scope_must_be_text_list(self):
        self.assert_fails(lambda d: d.__setitem__("acknowledge_scope", "all"), "acknowledge_scope must be a list")

    def test_referral_save_promoted(self):
        doc = REAL_LOAD("ui/buttons.json")
        self.assertTrue(next(e for e in doc["buttons"] if e["id"] == "referral.save")["gated"])
        self.assertEqual(next(e for e in doc["catalogue"] if e["id"] == "referral.print")["gated_by"], "referral.save")
        self.assertNotIn("referral.save", kb_sync.proposed_ids())
        self.assertEqual({p["id"]: p["show"]["referral.save"] for p in kb_sync.load_personas()},
                         {"doctor": 1, "nurse": 0, "midlevel": 1, "pharmacist": 0, "lab_tech": 0, "clerk": 0, "admin": 1, "credentialer": 0})


class OrderAcknowledge(unittest.TestCase):
    """TASK-0066: order.acknowledge is a switch; persona scope keys (acknowledge_scope_keys) are validated."""
    DOC = "ui/nurse.json"

    def assert_fails(self, mutate, needle, rel=None):
        rc, errs = run_check(rel or self.DOC, mutate)
        self.assertEqual(rc, 1, "bad value must fail kb-check")
        self.assertTrue(any(needle in e for e in errs), errs)

    def test_switch_moved_out_of_proposed(self):
        doc = REAL_LOAD("ui/buttons.json")
        e = next(e for e in doc["buttons"] if e["id"] == "order.acknowledge")
        self.assertTrue(e["gated"])
        self.assertEqual(e["privileges"], [["Get Orders", "AgenticMRS: Acknowledge Orders"]])
        self.assertEqual(e["default"], 0)
        self.assertNotIn("order.acknowledge", kb_sync.proposed_ids())
        self.assertIn("order.acknowledge", kb_sync.code_button_ids())
        self.assertEqual(kb_sync.code_button_privileges()["order.acknowledge"], [["Get Orders", "AgenticMRS: Acknowledge Orders"]])
        ps = {p["id"]: p for p in kb_sync.load_personas()}
        # orchestrator 2026-12-18 (SEC-REVIEW-2026-12-18 R1): clerk off until a ReferralOrder type exists; key kept
        self.assertEqual({k: p["show"]["order.acknowledge"] for k, p in ps.items()},
                         {"doctor": 0, "nurse": 1, "midlevel": 0, "pharmacist": 1, "lab_tech": 1, "clerk": 0, "admin": 1, "credentialer": 0})
        self.assertEqual({k: p["acknowledge_scope_keys"] for k, p in ps.items()},
                         {"doctor": [], "nurse": ["nurse"], "midlevel": [], "pharmacist": ["pharmacist"], "lab_tech": ["lab"],
                          "clerk": ["clerk"], "admin": ["nurse", "pharmacist", "lab", "clerk"], "credentialer": []})
        for p in ps.values():
            self.assertNotIn("order.acknowledge", p["proposed_show"])

    def test_config_carries_scope_keys(self):
        cfg = kb_sync.buttons_config(REAL_LOAD("ui/buttons.json"), kb_sync.load_personas())
        self.assertEqual(next(p for p in cfg["personas"] if p["id"] == "lab_tech")["acknowledge_scope_keys"], ["lab"])
        self.assertEqual(cfg["defaults"]["order.acknowledge"], 0)

    def test_unknown_scope_key_fails(self):
        self.assert_fails(lambda d: d.__setitem__("acknowledge_scope_keys", ["ward"]), "acknowledge_scope_keys must be a list")

    def test_duplicate_scope_key_fails(self):
        self.assert_fails(lambda d: d.__setitem__("acknowledge_scope_keys", ["nurse", "nurse"]), "acknowledge_scope_keys must be a list")

    def test_missing_scope_keys_fails(self):
        self.assert_fails(lambda d: d.pop("acknowledge_scope_keys"), "acknowledge_scope_keys must be a list")

    def test_switch_on_without_scope_fails(self):
        self.assert_fails(lambda d: d.__setitem__("acknowledge_scope_keys", []), "acknowledge_scope_keys must name its scope")

    def test_keys_without_meaning_fail(self):
        self.assert_fails(lambda d: d.__setitem__("acknowledge_scope", []), "acknowledge_scope (what it means) is empty")


class ConsultServices(unittest.TestCase):
    """TASK-0072 / ADR 0017: consult services set, membership attribute type, urgency labels."""
    REL = "clinical/consult-services.json"

    def assert_fails(self, mutate, needle):
        rc, errs = run_check(self.REL, mutate)
        self.assertEqual(rc, 1, "bad value must fail kb-check")
        self.assertTrue(any(needle in e for e in errs), errs)

    def test_config_and_attribute_row(self):
        c = REAL_LOAD(self.REL)
        self.assertEqual([u["id"] for u in kb_sync.consult_config(c)["urgencies"]], ["ROUTINE", "URGENT", "EMERGENCY"])
        rows = kb_sync.consult_attribute_rows(c)
        self.assertEqual(rows[0][0], c["membership_attribute_type"]["uuid"])
        self.assertEqual(rows[0][7], kb_sync.CONCEPT_DATATYPE)
        self.assertEqual(kb_sync.gp_default("agenticmrsepisodes.consult.serviceConceptSetUuid"), c["concept_set"])

    def test_service_not_in_concepts_file_fails(self):
        self.assert_fails(lambda d: d["services"].append({"id": "new-one", "uuid": "a9e1c072-0000-4000-8000-0000000000ff", "label": "New"}),
                          "uuid not in")

    def test_inactive_service_still_a_set_member_fails(self):
        self.assert_fails(lambda d: d["services"][0].update(active=False), "concept row Void/Retire")

    def test_urgency_ids_are_the_server_enum(self):
        self.assert_fails(lambda d: d["urgencies"].append({"id": "STAT", "label": "Stat"}), "server enum")

    def test_set_uuid_must_match_config_xml_default(self):
        self.assert_fails(lambda d: d.__setitem__("concept_set", "a9e1c072-0000-4000-8000-000000000011"), "config.xml default of agenticmrsepisodes.consult.serviceConceptSetUuid")


class MedicationAdministration(unittest.TestCase):
    """TASK-0074 / TASK-0075, ADR 0018: MAR rules (CMS windows, ward times, lists, second_check.mode, label check)."""
    REL = "clinical/medication-administration.json"

    def assert_fails(self, mutate, needle):
        rc, errs = run_check(self.REL, mutate)
        self.assertEqual(rc, 1, "bad value must fail kb-check")
        self.assertTrue(any(needle in e for e in errs), errs)

    def test_real_file_passes_and_gp_is_generated(self):
        rc, errs = run_check()
        self.assertEqual(rc, 0, errs)
        c, cross = REAL_LOAD(self.REL), REAL_LOAD("clinical/allergy-cross-reactivity.json")
        v = json.loads(kb_sync.mar_gp_value(c, cross))
        self.assertNotIn("description", v); self.assertNotIn("sources", v)
        self.assertEqual(v["windows_minutes"]["time_critical"], 30)       # CMS 2011
        self.assertEqual(v["windows_minutes"]["more_than_daily"], 60)
        self.assertEqual(v["windows_minutes"]["daily_or_less"], 120)
        self.assertEqual(v["second_check"]["mode"], "ai_label")           # owner 2026-12-19 + TASK-0075 default
        self.assertTrue(any(k["name"] == "penicillins" for k in v["allergy_classes"]))
        xml = kb_sync.mar_gp_xml(c, cross)
        self.assertIn("<property>agenticmrsepisodes.mar.config</property>", xml)
        import xml.etree.ElementTree as ET
        val = ET.fromstring(xml).find("./globalProperties/globalProperty/value").text
        self.assertEqual(json.loads(val), v)                               # escaping round-trips

    def test_cms_windows_must_widen(self):
        self.assert_fails(lambda d: d["windows_minutes"].update(time_critical=90), "windows must widen")

    def test_qnh_times_must_be_evenly_spaced(self):
        self.assert_fails(lambda d: d["standard_times"].__setitem__("q6h", ["00:00", "06:00", "12:00", "19:00"]), "must be every 6 h")

    def test_named_key_count(self):
        self.assert_fails(lambda d: d["standard_times"].__setitem__("TDS", ["08:00", "20:00"]), "standard_times.TDS must have 3 times")

    def test_frequency_map_to_unknown_key_fails(self):
        self.assert_fails(lambda d: d["frequency_map"].__setitem__("every five hours", "q5h"), "is not a standard_times or one_time key")

    def test_second_check_mode_must_be_known(self):
        self.assert_fails(lambda d: d["second_check"].__setitem__("mode", "two_nurses"), "second_check.mode must be one of")

    def test_class_route_group_must_exist(self):
        self.assert_fails(lambda d: d["high_alert"]["classes"][0].__setitem__("routes", ["epidural"]), "unknown route group")

    def test_words_must_be_lower_case(self):
        self.assert_fails(lambda d: d["high_alert"]["classes"][0].__setitem__("words", ["Insulin"]), "lower-case words required")

    def test_iv_route_group_required(self):
        self.assert_fails(lambda d: d["routes"].pop("intravenous"), "routes.intravenous required")

    def test_bad_timezone(self):
        self.assert_fails(lambda d: d.__setitem__("timezone", "India"), "timezone must be an IANA zone")


class Credentialing(unittest.TestCase):
    """TASK-0077, ADR 0019: credential types, alert thresholds and the reference mail template."""
    TYPES, ALERTS = "credentialing/credential-types.json", "credentialing/alerts.json"

    def assert_fails(self, rel, mutate, needle):
        rc, errs = run_check(rel, mutate)
        self.assertEqual(rc, 1, "bad value must fail kb-check")
        self.assertTrue(any(needle in e for e in errs), errs)

    def test_real_files_pass_and_gp_is_generated(self):
        rc, errs = run_check()
        self.assertEqual(rc, 0, errs)
        t, a, att = REAL_LOAD(self.TYPES), REAL_LOAD(self.ALERTS), REAL_LOAD("credentialing/attribute-types.json")
        v = json.loads(kb_sync.cred_gp_value(t, a, att))
        self.assertNotIn("description", v["types"]); self.assertNotIn("sources", v["alerts"])
        self.assertEqual(v["alerts"]["thresholds_days"], [90, 60, 30])
        self.assertEqual(v["provider_attributes"]["license_expiry"], "a9e1c005-0000-4000-8000-000000000006")
        self.assertEqual(sorted(v["provider_attributes"]), sorted(kb_sync.CRED_ATTRS))
        self.assertIn("dea", {x["id"] for x in v["types"]["types"]})
        xml = kb_sync.cred_gp_xml(t, a, att)
        import xml.etree.ElementTree as ET
        val = ET.fromstring(xml).find("./globalProperties/globalProperty/value").text
        self.assertEqual(json.loads(val), v)

    def test_thresholds_largest_first(self):
        self.assert_fails(self.ALERTS, lambda d: d.__setitem__("thresholds_days", [30, 60, 90]), "largest first")

    def test_unknown_placeholder(self):
        self.assert_fails(self.ALERTS, lambda d: d["reference_request"].__setitem__("body", "Hi {patient}"), "unknown placeholders")

    def test_subject_one_line(self):
        self.assert_fails(self.ALERTS, lambda d: d["reference_request"].__setitem__("subject", "a\nBcc: x@y"), "one line")

    def test_server_status_list_fixed(self):
        self.assert_fails(self.TYPES, lambda d: d["statuses"].append("lapsed"), "statuses must be exactly")

    def test_unknown_number_check(self):
        self.assert_fails(self.TYPES, lambda d: d["types"][0].__setitem__("number_check", "luhn"), "number_check must be one of")

    def test_document_cap(self):
        self.assert_fails(self.TYPES, lambda d: d["documents"].__setitem__("max_bytes", 20 * 1024 * 1024), "server cap 10 MB")

    def test_mime_only_narrows(self):
        self.assert_fails(self.TYPES, lambda d: d["documents"]["mime_types"].append("image/gif"), "mime_types must be")

    def test_duplicate_type_id(self):
        self.assert_fails(self.TYPES, lambda d: d["types"].append(dict(d["types"][0])), "ids must be unique")

    def test_recredentialing_at_most_36(self):
        self.assert_fails(self.TYPES, lambda d: d.__setitem__("recredentialing_months", 48), "recredentialing_months")


class LargeCountNotice(unittest.TestCase):
    """TASK-0089: a bad limit would silently switch the large-count dose notice off on the phone."""
    F = "clinical/order-defaults.json"

    def fails(self, change, word):
        rc, errs = run_check(self.F, change)
        self.assertNotEqual(rc, 0)
        self.assertTrue(any(word in e for e in errs), errs)

    def test_as_shipped(self):
        self.assertEqual(run_check()[1], [])

    def test_bad_limits(self):
        for v in (0, -1, "10", None, True, float("nan"), float("inf")):
            with self.subTest(v=v):
                self.fails(lambda d: d["large_count_notice"].__setitem__("max_per_dose", v), "max_per_dose")

    def test_bad_forms(self):
        for v in ([], None, "Tablet", ["Tablet", " "]):
            with self.subTest(v=v):
                self.fails(lambda d: d["large_count_notice"].__setitem__("forms", v), "forms must list")

    def test_absent_is_allowed(self):
        self.assertEqual(run_check(self.F, lambda d: d.pop("large_count_notice"))[1], [])


if __name__ == "__main__":
    unittest.main(verbosity=1)
