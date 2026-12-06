# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0020 clinician tools: review_labs (read), draft_clinical_note and draft_order (drafts; the phone form's own
Save note / Sign order tap is the only write). Synthetic data only."""
import unittest

from app import assistant, contract

UUID = "0a1b2c3d-1111-4222-8333-444455556666"
CFG = assistant.load_config()
PROMPT = assistant.load_prompt(CFG)


def fake_caller(out):
    def call(cfg_, name, prompt, message, ctx, model=None):
        return out, {"model": "fake-" + name, "cost_usd": None}
    return call


def plan(proposed, patient=UUID, allowed=None):
    return contract.build_plan(proposed, patient, allowed)


class ReviewLabs(unittest.TestCase):
    def test_read_auto_and_patient_bound(self):
        p = plan([{"tool": "review_labs", "args": {}}])
        self.assertEqual(p["actions"][0]["confirm"], "auto")
        self.assertEqual(p["actions"][0]["args"], {"patientUuid": UUID})

    def test_needs_a_patient_and_takes_no_args(self):
        self.assertEqual(plan([{"tool": "review_labs", "args": {}}], patient=None)["no_patient"], ["review_labs"])
        self.assertEqual(plan([{"tool": "review_labs", "args": {"abnormal": True}}])["dropped"], 1)


class DraftClinicalNote(unittest.TestCase):
    def test_sections_kept_newlines_kept_never_auto(self):
        a = plan([{"tool": "draft_clinical_note", "args": {"subjective": "cough\n3 days", "reasoning": "viral vs bacterial"}}])["actions"][0]
        self.assertEqual(a["confirm"], "one_tap")
        self.assertEqual(a["args"]["subjective"], "cough\n3 days")
        self.assertIn("Clinician note", a["summary"])

    def test_invalid(self):
        for args in ({}, {"subjective": ""}, {"diagnosis": "x"}, {"plan": 5}, {"plan": "x" * 2001},
                     {"subjective": "x", "patientUuid": UUID}):
            self.assertEqual(plan([{"tool": "draft_clinical_note", "args": args}])["actions"], [], args)


class DraftOrder(unittest.TestCase):
    def test_lab_one_tap_and_urgency_enum(self):
        a = plan([{"tool": "draft_order", "args": {"kind": "lab", "name": "CBC", "urgency": "STAT"}}])["actions"][0]
        self.assertEqual((a["confirm"], a["args"]["urgency"]), ("one_tap", "stat"))
        self.assertEqual(a["summary"], "Lab order to sign: CBC (STAT)")

    def test_routine_is_the_default_not_a_choice(self):
        a = plan([{"tool": "draft_order", "args": {"kind": "lab", "name": "CBC", "urgency": "routine"}}])["actions"][0]
        self.assertEqual(a["args"], {"kind": "lab", "name": "CBC", "patientUuid": UUID})

    def test_drug_complete_is_one_tap_incomplete_is_review(self):
        full = {"kind": "drug", "name": "amoxicillin", "dose": 500, "doseUnit": "mg", "route": "oral",
                "frequency": "tds", "duration": 5, "durationUnit": "days"}
        self.assertEqual(plan([{"tool": "draft_order", "args": full}])["actions"][0]["confirm"], "one_tap")
        part = {"kind": "drug", "name": "amoxicillin", "dose": 500, "doseUnit": "mg"}
        self.assertEqual(plan([{"tool": "draft_order", "args": part}])["actions"][0]["confirm"], "review")

    def test_invalid(self):
        bad = [{"kind": "imaging", "name": "CXR"}, {"kind": "lab"}, {"name": "CBC"},
               {"kind": "lab", "name": "CBC", "dose": 5},               # drug field on a lab order
               {"kind": "lab", "name": "CBC", "urgency": "asap"},
               {"kind": "drug", "name": "x", "dose": -1}, {"kind": "drug", "name": "x", "dose": True},
               {"kind": "drug", "name": "x", "duration": 1e9}, {"kind": "drug", "name": "x", "orderer": "me"}]
        for args in bad:
            self.assertEqual(plan([{"tool": "draft_order", "args": args}])["actions"], [], args)

    def test_tier_is_policy_and_never_auto(self):
        for tool in ("draft_order", "draft_clinical_note"):
            self.assertNotEqual(contract.TIERS[tool], "auto")
            self.assertIn(tool, contract.WRITE_TOOLS)


class PersonaAndSchema(unittest.TestCase):
    def test_privileges_are_existing_names_and_fail_closed(self):
        tp = CFG["persona"]["tool_privileges"]
        self.assertEqual(tp["draft_order"], ["Add Encounters", "Add Orders"])
        self.assertEqual(tp["review_labs"], ["Get Observations"])
        self.assertNotIn("draft_order", contract.allowed_tools(tp, ["Add Encounters", "Add Observations"]))
        self.assertIn("draft_order", contract.allowed_tools(tp, ["Add Encounters", "Add Orders"]))
        d = plan([{"tool": "draft_order", "args": {"kind": "lab", "name": "CBC"}}], allowed=frozenset({"review_labs"}))
        self.assertEqual(d["denied"], ["draft_order"])

    def test_schema_is_tight(self):
        items = {t["properties"]["tool"]["enum"][0]: t["properties"]["args"]
                 for t in contract.llm_schema()["properties"]["actions"]["items"]["anyOf"]}
        self.assertEqual(items["review_labs"]["properties"], {})
        self.assertEqual(items["draft_order"]["required"], ["kind", "name"])
        self.assertEqual(items["draft_order"]["properties"]["kind"]["enum"], ["lab", "drug"])
        self.assertFalse(items["draft_order"]["additionalProperties"])
        self.assertNotIn("patientUuid", items["draft_clinical_note"]["properties"])

    def test_prompt_lists_the_tools(self):
        for tool in ("review_labs", "draft_clinical_note", "draft_order"):
            self.assertIn(tool, PROMPT["system"] if isinstance(PROMPT, dict) else str(PROMPT))


class Pipeline(unittest.TestCase):
    def test_llm_plan_drafts_never_saved(self):
        out = {"reply": "Order drafted.", "actions": [
            {"tool": "review_labs", "args": {}},
            {"tool": "draft_order", "args": {"kind": "lab", "name": "Serum potassium", "urgency": "stat"}}]}
        body, _ = assistant.assist(CFG, PROMPT, "check labs and order a stat potassium", {"screen": "summary", "patientUuid": UUID},
                                   caller=fake_caller(out), providers=["fake"])
        self.assertEqual([a["tool"] for a in body["actions"]], ["review_labs", "draft_order"])
        self.assertEqual([a["confirm"] for a in body["actions"]], ["auto", "one_tap"])
        self.assertNotIn("signed", body["reply"].lower())


if __name__ == "__main__":
    unittest.main()
