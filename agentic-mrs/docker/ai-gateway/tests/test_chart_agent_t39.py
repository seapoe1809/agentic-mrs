# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0039 #7/#8/#13 chart agent: grouped lab drafts reply, booking with relative dates in a chart, screen-named dead
ends (hand-off, vaccines, referral), growth / trend / critical / eGFR answers from the chart only. Synthetic data only."""
import datetime
import unittest

from app import assistant, chart_agent, contract, rules

UUID = "0c4a7e11-2222-4333-8444-555566667777"
CFG = assistant.load_config()
PROMPT = assistant.load_prompt(CFG)
TODAY = datetime.date(2026, 12, 9)
DM = {
    "patient": {"name": "Meera519 Testdm", "age": 58, "sex": "female"}, "allergies": [], "allergyStatus": "none",
    "medications": [{"name": "Metformin", "dose": "1000 mg", "id": "7d1e0007-aaaa-4bbb-8ccc-000000000001"}],
    "labs": [{"test": "HbA1c", "value": "7.4", "unit": "%", "flag": "high", "date": "2026-12-01"},
             {"test": "HbA1c", "value": "8.4", "unit": "%", "flag": "high", "date": "2026-06-01"},
             {"test": "Serum creatinine", "value": "118", "unit": "µmol/L", "flag": "high", "date": "2026-12-01"},
             {"test": "Serum potassium", "value": "7.2", "unit": "mmol/L", "flag": "critical high", "date": "2026-12-09"},
             {"test": "Serum potassium", "value": "4.3", "unit": "mmol/L", "flag": "normal", "date": "2026-11-09"}],
    "vitals": [{"name": "Weight", "value": "71", "unit": "kg", "date": "2026-12-01"}],
    "conditions": ["Type 2 diabetes mellitus"], "episode": None, "visit": {"type": "OPD", "since": "2026-12-09"},
}
CHILD = {
    "patient": {"name": "Arjun203 Testchild", "age": 1, "sex": "male"}, "allergies": [], "medications": [], "labs": [],
    "vitals": [{"name": "Weight", "value": "8.1", "unit": "kg", "date": "2026-12-08"},
               {"name": "Weight-for-age", "value": "centile 9, z -1.3", "date": "2026-12-08"},
               {"name": "Length-for-age", "value": "centile 2, z -2.1, below 3rd centile", "date": "2026-12-08"}],
    "conditions": [], "episode": None, "visit": {"type": "OPD", "since": "2026-12-09"},
}


def ask(message, actions, chart=DM):
    def call(cfg_, name, prompt, msg, ctx, model=None):
        return {"reply": "ok", "actions": actions}, {"model": "fake", "cost_usd": None}
    ctx = {"screen": "summary", "patientUuid": UUID, "chart": chart, "locked": True}
    return assistant.assist(CFG, PROMPT, message, ctx, caller=call, providers=["local"], today=TODAY)


def lab(name):
    return {"tool": "draft_order", "args": {"kind": "lab", "name": name}}


class GroupedLabs(unittest.TestCase):
    def test_one_action_per_test_and_one_sign(self):
        body, _ = ask("order HbA1c and serum creatinine", [lab("HbA1c"), lab("serum creatinine")])
        self.assertEqual([a["tool"] for a in body["actions"]], ["draft_order", "draft_order"])
        self.assertIn("Sign 2 orders", body["reply"])
        self.assertNotIn("Sign order.", body["reply"])
        self.assertTrue(all(a["confirm"] == "one_tap" for a in body["actions"]))

    def test_one_lab_keeps_sign_order(self):
        body, _ = ask("order HbA1c", [lab("HbA1c")])
        self.assertIn("Sign order", body["reply"])
        self.assertNotIn("orders", body["reply"])

    def test_lab_plus_medicine_is_not_called_a_group(self):
        body, _ = ask("order HbA1c and potassium and start amoxicillin", [
            lab("HbA1c"), lab("potassium"), {"tool": "draft_order", "args": {"kind": "drug", "name": "amoxicillin"}}])
        self.assertNotIn("Sign 2 orders", body["reply"])


class Booking(unittest.TestCase):
    def test_relative_months(self):
        self.assertEqual(rules.resolve_date("book a follow-up in 3 months", TODAY), "2027-03-09")
        self.assertEqual(rules.resolve_date("review after 6 weeks", TODAY), "2027-01-20")
        self.assertEqual(rules.resolve_date("3 mahine baad", TODAY), "2027-03-09")
        self.assertEqual(rules.resolve_date("in 1 month", datetime.date(2027, 1, 31)), "2027-02-28")

    def test_chart_scope_offers_booking(self):
        self.assertIn("book_appointment", contract.CHART_LLM_TOOLS)
        tools = [i["properties"]["tool"]["enum"][0] for i in contract.schema_items(contract.llm_schema(True))]
        self.assertIn("book_appointment", tools)

    def test_date_from_words_never_from_model(self):
        body, _ = ask("book a follow-up in 3 months", [{"tool": "book_appointment", "args": {"date": "2030-01-01"}}])
        a = body["actions"][0]
        self.assertEqual(a["args"]["date"], "2027-03-09")
        self.assertEqual(a["confirm"], "one_tap")
        self.assertIn("tap Book", body["reply"])

    def test_model_silent_still_proposes_booking(self):
        body, _ = ask("book a follow-up in 3 months", [])
        self.assertEqual([a["tool"] for a in body["actions"]], ["book_appointment"])

    def test_no_date_said_is_review(self):
        body, _ = ask("book a follow-up appointment", [{"tool": "book_appointment", "args": {}}])
        self.assertEqual(body["actions"][0]["confirm"], "review")

    def test_booking_never_unasked(self):
        body, _ = ask("what was her last HbA1c", [{"tool": "book_appointment", "args": {}}])
        self.assertEqual(body["actions"], [])


class DeadEnds(unittest.TestCase):
    def test_handoff_names_send_to_and_open_queue(self):
        body, _ = ask("hand her over to the doctor", [{"tool": "add_to_queue", "args": {}}])
        self.assertEqual(body["actions"], [])
        self.assertIn("Send to", body["reply"])
        self.assertIn("Open Queue", body["reply"])
        self.assertNotIn("can't", body["reply"])

    def test_plain_queue_request_still_adds(self):
        body, _ = ask("send her to the triage queue", [{"tool": "add_to_queue", "args": {"queue": "triage"}}])
        self.assertEqual([a["tool"] for a in body["actions"]], ["add_to_queue"])

    def test_vaccines_due_and_record(self):
        for msg, acts in (("which vaccines is he due for?", [{"tool": "lookup_chart", "args": {"topic": "conditions"}}]),
                          ("record BCG given today", [{"tool": "draft_note", "args": {"text": "BCG given today"}}])):
            body, _ = ask(msg, acts, CHILD)
            self.assertEqual(body["actions"], [], msg)
            self.assertIn("Immunizations", body["reply"])
            self.assertNotIn("can't", body["reply"])

    def test_dictated_note_about_vaccines_is_kept(self):
        body, _ = ask("note: mother counselled about vaccines", [
            {"tool": "draft_note", "args": {"text": "mother counselled about vaccines"}}], CHILD)
        self.assertEqual([a["tool"] for a in body["actions"]], ["draft_note"])

    def test_referral(self):
        body, _ = ask("refer her to nephrology", [lab("nephrology referral")])
        self.assertEqual(body["actions"], [])
        self.assertIn("Write referral", body["reply"])

    def test_other_requests_still_say_cant(self):
        body, _ = ask("dispense the metformin", [])
        self.assertIn("can't", body["reply"])


class Answers(unittest.TestCase):
    def test_growth(self):
        body, _ = ask("is his growth normal?", [{"tool": "lookup_chart", "args": {"topic": "vitals", "term": "growth"}}],
                      CHILD)
        self.assertIn("Length-for-age centile 2, z -2.1, below 3rd centile", body["reply"])
        self.assertNotIn("normal", body["reply"].replace("is his growth normal", ""))

    def test_growth_backstop_when_model_opens_vitals(self):
        body, _ = ask("any stunting?", [{"tool": "open_screen", "args": {"screen": "vitals"}}], CHILD)
        self.assertEqual(body["actions"], [])
        self.assertIn("Length-for-age", body["reply"])

    def test_weight_is_the_measurement_not_the_centile(self):
        body, _ = ask("what was his weight", [{"tool": "lookup_chart", "args": {"topic": "vitals", "term": "weight"}}],
                      CHILD)
        self.assertIn("8.1 kg", body["reply"])
        self.assertNotIn("centile", body["reply"])

    def test_no_growth_lines(self):
        self.assertIn("No growth centiles", chart_agent.answer(chart_agent.normalise_chart(DM), "vitals", "growth"))

    def test_trend_lists_values_and_names_chip(self):
        body, _ = ask("HbA1c trend?", [{"tool": "lookup_chart", "args": {"topic": "labs", "term": "HbA1c"}}])
        r = body["reply"]
        self.assertLess(r.index("8.4 %"), r.index("7.4 %"))
        self.assertIn("Show trend", r)

    def test_units_and_short_names_as_sent(self):
        body, _ = ask("last creatinine?", [{"tool": "lookup_chart", "args": {"topic": "labs", "term": "creatinine"}}])
        self.assertIn("Serum creatinine: 118 µmol/L", body["reply"])

    def test_egfr_never_calculated(self):
        body, _ = ask("what's her eGFR", [{"tool": "lookup_chart", "args": {"topic": "labs", "term": "eGFR"}}])
        self.assertIn("No eGFR result", body["reply"])
        self.assertFalse(chart_agent._nums(body["reply"]))

    def test_critical(self):
        body, _ = ask("any critical results?", [{"tool": "review_labs", "args": {}}])
        self.assertEqual(body["actions"], [])
        self.assertIn("7.2 mmol/L (critical high)", body["reply"])
        self.assertNotIn("4.3", body["reply"])
        body, _ = ask("has anyone acted on the critical potassium?", [])
        self.assertIn("7.2", body["reply"])


if __name__ == "__main__":
    unittest.main()
