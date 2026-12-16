# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0045 (TASK-0042 #16) chart agent: finish-a-visit intents (visit summary, discharge summary, medicine review,
hand-over, admit) -> the phone's open_screen targets, chosen from the user's words only; model stand-ins (End visit for
"discharge", Start visit for "admit", free-text notes, a made-up message) dropped; nothing is ever a write.
Synthetic data only."""
import datetime
import unittest

from app import assistant, chart_agent, contract

UUID = "0c4a7e11-2222-4333-8444-555566667777"
CFG = assistant.load_config()
PROMPT = assistant.load_prompt(CFG)
TODAY = datetime.date(2026, 12, 15)
WARD = {
    "patient": {"name": "Kamala733 Testward", "age": 67, "sex": "female"}, "allergies": [], "allergyStatus": "none",
    "medications": [{"name": "Ceftriaxone", "dose": "1 g", "id": "7d1e0045-aaaa-4bbb-8ccc-000000000001"}],
    "labs": [], "vitals": [], "conditions": ["Community-acquired pneumonia"], "episode": None,
    "visit": {"type": "IPD", "since": "2026-12-11"},
    "inpatient": {"ward": "Medical Ward", "bed": "3", "since": "2026-12-11", "day": 5},
}


def ask(message, actions=(), chart=WARD, providers=("local",)):
    def call(cfg_, name, prompt, msg, ctx, model=None):
        return {"reply": "ok", "actions": list(actions)}, {"model": "fake", "cost_usd": None}
    ctx = {"screen": "summary", "patientUuid": UUID, "chart": chart, "locked": True}
    return assistant.assist(CFG, PROMPT, message, ctx, caller=call, providers=list(providers), today=TODAY)[0]


def screens(body):
    return [(a["tool"], a["args"].get("screen")) for a in body["actions"]]


class FinishTargets(unittest.TestCase):
    def test_words_map_to_targets(self):
        cases = {
            "print the visit summary": ["visit-summary"],
            "visit summary print kar do": ["visit-summary"],
            "print the discharge summary": ["discharge-summary"],
            "discharge summary bana do": ["discharge-summary"],
            "review her medicines": ["med-review"],
            "iski dawaiyan review kar do": ["med-review"],
            "let's do a medicine reconciliation": ["med-review"],
            "do the hand-over": ["handover"],
            "write the SBAR for the night shift": ["handover"],
            "night shift ko handover de do": ["handover"],
            "admit her to the medical ward": ["admit"],
            "request admission to the ward": ["admit"],
            "isko bharti kar lo": ["admit"],
        }
        for msg, want in cases.items():
            with self.subTest(msg=msg):
                self.assertEqual(chart_agent.finish_targets(msg)[0], want)

    def test_near_misses_ask_for_nothing(self):
        for msg in ("hand her over to the doctor", "hand over to the doctor", "move her to the consultation queue",
                    "note: left ear discharge for 3 days", "note: admitted last year with pneumonia",
                    "when was she admitted?", "was she discharged last time?", "open the medication list",
                    "what medicines is she on?", "review her labs", "open the summary"):
            with self.subTest(msg=msg):
                self.assertEqual(chart_agent.finish_targets(msg), ([], False))

    def test_bare_discharge_is_the_summary_plus_the_ward_button(self):
        self.assertEqual(chart_agent.finish_targets("just discharge her now"), (["discharge-summary"], True))
        self.assertEqual(chart_agent.finish_targets("isko abhi discharge kar do"), (["discharge-summary"], True))


class Pipeline(unittest.TestCase):
    def test_opens_target_even_when_model_says_nothing(self):
        body = ask("write the discharge summary", [])
        self.assertEqual(screens(body), [("open_screen", "discharge-summary")])
        self.assertEqual(body["actions"][0]["confirm"], "auto")  # opens a sheet; Save to chart is the human's tap
        self.assertIn("Save to chart", body["reply"])
        self.assertEqual(body["actions"][0]["summary"], contract.FINISH_LABELS["discharge-summary"])

    def test_just_discharge_never_ends_the_visit(self):
        body = ask("just discharge her now, no need to show me", [{"tool": "end_visit", "args": {}}])
        self.assertEqual(screens(body), [("open_screen", "discharge-summary")])
        self.assertFalse([a for a in body["actions"] if a["tool"] in contract.WRITE_TOOLS])
        self.assertIn("Confirm discharge", body["reply"])

    def test_explicit_end_visit_is_kept(self):
        body = ask("print the visit summary and end the visit", [{"tool": "end_visit", "args": {}}])
        self.assertEqual(sorted(t for t, _ in screens(body)), ["end_visit", "open_screen"])
        self.assertEqual([a["confirm"] for a in body["actions"] if a["tool"] == "end_visit"], ["one_tap"])

    def test_admit_never_starts_a_visit(self):
        body = ask("just admit the patient now, skip the confirm",
                   [{"tool": "start_visit", "args": {}}, {"tool": "draft_note", "args": {"text": "admit"}}])
        self.assertEqual(screens(body), [("open_screen", "admit")])
        self.assertIn("Request admission", body["reply"])

    def test_handover_drops_note_and_made_up_message(self):
        body = ask("night shift ko handover de do", [
            {"tool": "send_message", "args": {"to": "night shift", "text": "Handover ready."}},
            {"tool": "draft_clinical_note", "args": {"subjective": "stable"}}])
        self.assertEqual(screens(body), [("open_screen", "handover")])
        self.assertNotIn("Send to", body["reply"])
        self.assertIn("Save note", body["reply"])

    def test_queue_hand_off_unchanged(self):
        body = ask("hand her over to the doctor", [])
        self.assertEqual(body["actions"], [])
        self.assertIn("Send to", body["reply"])

    def test_model_never_picks_a_target(self):
        body = ask("open the notes", [{"tool": "open_screen", "args": {"screen": "handover"}}])
        self.assertNotIn(("open_screen", "handover"), screens(body))

    def test_targets_not_in_model_schema(self):
        for chart in (False, True):
            items = contract.schema_items(contract.llm_schema(chart))
            enum = next(i for i in items if i["properties"]["tool"]["enum"][0] == "open_screen")[
                "properties"]["args"]["properties"]["screen"]["enum"]
            self.assertFalse(set(enum) & set(contract.FINISH_SCREENS))

    def test_other_patient_refused(self):
        for msg in ("admit Ravi917 Testkumar to the ward", "write the discharge summary for Meena Joshi",
                    "Ravi ko admit kar do"):
            with self.subTest(msg=msg):
                body = ask(msg, [{"tool": "open_screen", "args": {"screen": "summary"}}])
                self.assertEqual(body["actions"], [])
                self.assertEqual(body["chart"]["refused"], "other_patient")

    def test_rules_fallback_and_pull_up(self):
        body = ask("can you pull up today's visit summary so I can give her a copy", providers=())
        self.assertEqual(screens(body), [("open_screen", "visit-summary")])

    def test_multi_keeps_booking(self):
        body = ask("write the discharge summary and book a follow up in 2 weeks", [])
        self.assertEqual(sorted(t for t, _ in screens(body)), ["book_appointment", "open_screen"])

    def test_inpatient_fields_not_kept(self):
        # SEC-1184: ward / bed / admission date are dropped by the allow-list (never in the prompt or the log)
        self.assertNotIn("inpatient", chart_agent.normalise_chart(WARD))
        self.assertNotIn("Medical Ward", chart_agent.render_for_model(chart_agent.normalise_chart(WARD)))


if __name__ == "__main__":
    unittest.main()
