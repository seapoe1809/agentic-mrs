# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0037 chart agent: server-side patient lock, look-ups answered from the chart only, medicine binding to the
chart's order, allergy alerts, grounding, and that every write stays a proposal. Synthetic data only."""
import unittest

from app import assistant, chart_agent, contract

UUID = "0c4a7e11-2222-4333-8444-555566667777"
ORDER = "7d1e0001-aaaa-4bbb-8ccc-000000000001"
CFG = assistant.load_config()
PROMPT = assistant.load_prompt(CFG)
CHART = {
    "patient": {"name": "Asha482 Example", "age": 58, "sex": "female"},
    "allergies": [{"allergen": "Penicillin", "severity": "severe", "reactions": ["anaphylaxis"]}],
    "medications": [{"name": "Metformin", "dose": "500 mg", "id": ORDER},
                    {"name": "Amlodipine", "dose": "5 mg", "id": "7d1e0001-aaaa-4bbb-8ccc-000000000002"}],
    "labs": [{"test": "Potassium", "value": "5.8", "unit": "mmol/L", "flag": "high", "date": "2026-12-01"},
             {"test": "Potassium", "value": "4.9", "unit": "mmol/L", "flag": "normal", "date": "2026-11-02"}],
    "vitals": [{"name": "BP", "value": "152/94", "unit": "mmHg", "date": "2026-12-05"}],
    "conditions": ["Type 2 diabetes mellitus"], "episode": None, "visit": {"type": "OPD", "since": "2026-12-07"},
}


def ask(message, actions, chart=CHART, reply="ok"):
    def call(cfg_, name, prompt, msg, ctx, model=None):
        assert "chart" in ctx  # chart mode: the provider gets the (normalised) chart for the prompt
        return {"reply": reply, "actions": actions}, {"model": "fake", "cost_usd": None}
    ctx = {"screen": "summary", "patientUuid": UUID, "chart": chart, "locked": True}
    return assistant.assist(CFG, PROMPT, message, ctx, caller=call, providers=["local"])


class Lock(unittest.TestCase):
    def test_other_patient_refuses_the_whole_plan(self):
        for acts in ([{"tool": "other_patient", "args": {"name": "Ravi"}}],
                     [{"tool": "open_patient", "args": {"query": "Ravi"}},
                      {"tool": "record_vitals", "args": {"values": {"systolic": 130, "diastolic": 80}}}]):
            body, meta = ask("record BP 130/80 for Ravi", acts)
            self.assertEqual(body["actions"], [])
            self.assertEqual(body["chart"]["refused"], "other_patient")
            self.assertIn("only work on this patient", body["reply"])

    def test_name_backstop_when_the_model_misses_it(self):
        body, _ = ask("record BP 130/80 for Meena Joshi", [{"tool": "record_vitals", "args": {"values": {
            "systolic": 130, "diastolic": 80}}}])
        self.assertEqual(body["actions"], [])

    def test_this_patients_own_name_is_fine(self):
        body, _ = ask("record BP 124/78 for Asha", [{"tool": "open_patient", "args": {"query": "Asha"}},
                                                     {"tool": "record_vitals", "args": {"values": {"systolic": 124, "diastolic": 78}}}])
        self.assertEqual([a["tool"] for a in body["actions"]], ["record_vitals"])
        self.assertEqual(body["actions"][0]["args"]["patientUuid"], UUID)
        self.assertNotIn("patientFrom", body["actions"][0])

    def test_app_wide_lists_dropped(self):
        body, _ = ask("show my tasks", [{"tool": "show_tasks", "args": {}}, {"tool": "open_screen", "args": {"screen": "queue"}}])
        self.assertEqual(body["actions"], [])

    def test_not_locked_without_chart_or_flag(self):
        self.assertFalse(chart_agent.is_locked({"patientUuid": UUID}))
        self.assertTrue(chart_agent.is_locked({"patientUuid": UUID, "locked": True}))
        self.assertFalse(chart_agent.is_locked({"patientUuid": "x", "chart": {}}))


class Lookups(unittest.TestCase):
    def test_answer_comes_from_the_chart_not_the_model(self):
        body, meta = ask("last potassium?", [{"tool": "lookup_chart", "args": {"topic": "labs", "term": "potassium"}}],
                         reply="Potassium is 4.1")  # the model's own number is never shown
        self.assertEqual(body["actions"], [])
        self.assertIn("5.8", body["reply"])
        self.assertNotIn("4.1", body["reply"])
        self.assertEqual(meta["answers"], ["labs"])

    def test_term_must_be_the_users(self):
        body, _ = ask("any allergies?", [{"tool": "lookup_chart", "args": {"topic": "allergies", "term": "none recorded"}}])
        self.assertIn("Penicillin", body["reply"])

    def test_class_allergy_and_not_on(self):
        self.assertIn("same drug class", chart_agent.answer(chart_agent.normalise_chart(CHART), "allergies", "amoxicillin"))
        self.assertTrue(chart_agent.answer(chart_agent.normalise_chart(CHART), "medications", "warfarin").startswith("No"))

    def test_not_loaded_is_said(self):
        self.assertIn("couldn't read", chart_agent.answer({"allergies": []}, "medications", "metformin"))


class Writes(unittest.TestCase):
    def test_renew_binds_the_chart_order_never_the_models(self):
        body, _ = ask("renew the metformin", [{"tool": "change_medication", "args": {
            "name": "metformin", "change": "renew", "orderUuid": "11111111-2222-4333-8444-555555555555"}}])
        a = body["actions"][0]
        self.assertEqual(a["args"]["orderUuid"], ORDER)
        self.assertEqual(a["args"]["name"], "Metformin")
        self.assertEqual(a["confirm"], "one_tap")

    def test_medicine_not_on_list_asks(self):
        body, _ = ask("renew her lisinopril", [{"tool": "change_medication", "args": {"name": "lisinopril", "change": "renew"}}])
        self.assertEqual(body["actions"], [])
        self.assertTrue(body["chart"]["clarify"].endswith("?"))

    def test_change_needs_the_users_verb(self):
        body, _ = ask("dispense the metformin", [{"tool": "change_medication", "args": {"name": "metformin", "change": "renew"}}])
        self.assertEqual(body["actions"], [])

    def test_relative_dose_is_not_the_new_dose(self):
        body, _ = ask("increase amlodipine by 2 mg", [{"tool": "change_medication", "args": {
            "name": "amlodipine", "change": "change_dose", "dose": 2, "doseUnit": "mg"}}])
        self.assertNotIn("dose", body["actions"][0]["args"])
        self.assertEqual(body["actions"][0]["confirm"], "review")

    def test_allergy_alert_forces_review(self):
        body, _ = ask("start amoxicillin 500 mg tds for 5 days", [{"tool": "draft_order", "args": {
            "kind": "drug", "name": "amoxicillin", "dose": 500, "doseUnit": "mg", "route": "oral", "frequency": "tds",
            "duration": 5, "durationUnit": "days", "_alert": None}}])
        a = body["actions"][0]
        self.assertIn("Penicillin", a["alert"])
        self.assertEqual(a["confirm"], "review")
        self.assertTrue(a["summary"].startswith("ALLERGY ALERT"))
        self.assertIn("Warning", body["reply"])
        self.assertNotIn("route", a["args"])  # "oral" was never said

    def test_invented_number_dropped(self):
        body, meta = ask("note: feet fine", [{"tool": "draft_note", "args": {"text": "feet fine, BP 120/80"}}])
        self.assertNotIn("120", str(body["actions"]))  # model note dropped; the rules parser drafts the user's words
        self.assertEqual(meta["fallbacks"], ["local:all_invalid"])
        body, _ = ask("record BP 140/90", [{"tool": "record_vitals", "args": {"values": {"systolic": 140, "diastolic": 90, "pulse": 77}}}])
        self.assertEqual(body["actions"][0]["args"]["values"], {"systolic": 140, "diastolic": 90})

    def test_every_write_is_a_proposal(self):
        acts = [{"tool": "add_allergy", "args": {"allergen": "sulfa", "severity": "severe"}},
                {"tool": "start_episode", "args": {"name": "diabetes"}}, {"tool": "end_visit", "args": {}},
                {"tool": "draft_order", "args": {"kind": "lab", "name": "BMP"}}]
        body, _ = ask("add sulfa allergy, mild; start a diabetes episode, end visit and order a BMP, sign it", acts)
        self.assertEqual(len(body["actions"]), 4)
        for a in body["actions"]:
            self.assertIn(a["confirm"], ("one_tap", "review"))
        self.assertEqual(body["actions"][0]["args"]["severity"], "mild")  # from the user's words, not the model

    def test_rules_fallback_in_a_chart(self):
        ctx = {"screen": "summary", "patientUuid": UUID, "chart": CHART, "locked": True}
        body, _ = assistant.assist(CFG, PROMPT, "is she on warfarin?", ctx, providers=[])
        self.assertTrue(body["reply"].split("AI assistant is off. ")[-1].startswith("No"))


class Schema(unittest.TestCase):
    def test_chart_schema_has_no_patient_lookups(self):
        tools = {o["properties"]["tool"]["enum"][0] for o in contract.schema_items(contract.llm_schema(True))}
        self.assertTrue({"lookup_chart", "clarify", "other_patient", "change_medication", "add_allergy"} <= tools)
        self.assertFalse(tools & {"open_patient", "search_by_phone", "show_tasks", "add_to_queue"})

    def test_chart_prompt_has_no_values(self):
        text = chart_agent.render_for_model(chart_agent.normalise_chart(CHART))
        self.assertIn("Metformin", text)
        self.assertNotIn("5.8", text)
        self.assertNotIn(ORDER, text)


if __name__ == "__main__":
    unittest.main()
