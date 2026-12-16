# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0039 #4 / #6 chart agent: hand-off with the patient's queue state (queue_transition send vs add_to_queue) and
add_immunization (only vaccines the user named; dose / date only when said). Proposals only. Synthetic data only."""
import datetime
import unittest

from app import assistant, chart_agent, contract

UUID = "0c4a7e11-2222-4333-8444-555566667777"
CFG = assistant.load_config()
PROMPT = assistant.load_prompt(CFG)
TODAY = datetime.date(2026, 12, 10)
BASE = {"patient": {"name": "Nisha305 Demo", "age": 34, "sex": "female"}, "allergies": [], "medications": [],
        "visit": {"type": "OPD", "since": "2026-12-10"}}
QUEUED = {**BASE, "queue": {"queue": "Outpatient Triage", "priority": "Not Urgent", "status": "Waiting"}}
NOT_QUEUED = {**BASE, "queue": None}
CHILD = {"patient": {"name": "Arjun203 Testchild", "age": 1, "sex": "male"}, "allergies": [], "medications": [],
         "visit": {"type": "OPD", "since": "2026-12-10"},
         "immunizations": [{"vaccine": "BCG", "date": "2025-10-08", "dose": "1"}]}
PENTA, OPV, JE = "1686AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "783AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", \
    "496c0c4c-d7fb-448e-b3d6-f7fca89cf4f7"


def ask(message, chart, actions=()):
    def call(cfg_, name, prompt, msg, ctx, model=None):
        return {"reply": "ok", "actions": list(actions)}, {"model": "fake", "cost_usd": None}
    ctx = {"screen": "summary", "patientUuid": UUID, "chart": chart, "locked": True}
    body, _ = assistant.assist(CFG, PROMPT, message, ctx, caller=call, providers=["local"], today=TODAY)
    return body


def only(body):
    assert len(body["actions"]) == 1, body
    return body["actions"][0]


class QueueState(unittest.TestCase):
    def test_normalise_shapes(self):
        n = chart_agent.normalise_chart
        self.assertEqual(n({**BASE, "queue": None})["queue"], None)
        self.assertEqual(n({**BASE, "queue": {"queued": False}})["queue"], None)
        self.assertEqual(n({**BASE, "queue": []})["queue"], None)
        self.assertEqual(n(QUEUED)["queue"], {"queue": "Outpatient Triage", "priority": "normal", "status": "Waiting"})
        self.assertEqual(n({**BASE, "queue": [{"queue": {"display": "Consultation"}, "priority": {"display": "Urgent"}}]})
                         ["queue"], {"queue": "Consultation", "priority": "urgent"})
        self.assertNotIn("queue", n(BASE))  # not sent = unknown (older phone)
        self.assertNotIn("queue", n({**BASE, "queue": "garbage"}))

    def test_queued_send_to_doctor_is_queue_transition(self):
        a = only(ask("send her to the doctor", QUEUED, [{"tool": "add_to_queue", "args": {}}]))
        self.assertEqual((a["tool"], a["args"]["action"], a["args"]["queue"]), ("queue_transition", "send", "Consultation"))
        self.assertNotIn("priority", a["args"])  # kept
        self.assertIn(a["confirm"], ("one_tap", "review"))
        self.assertEqual(a["args"]["patientUuid"], UUID)

    def test_reply_names_the_send_button(self):
        body = ask("hand her over to the doctor", QUEUED)
        self.assertIn("Send to", body["reply"])
        self.assertIn("tap Send", body["reply"])
        self.assertNotIn("can't", body["reply"])

    def test_raise_priority_only(self):
        a = only(ask("send her to consultation, urgent", QUEUED))
        self.assertEqual(a["args"].get("priority"), "urgent")
        urgent = {**BASE, "queue": {"queue": "Outpatient Triage", "priority": "Emergency"}}
        a = only(ask("hand her over to the doctor, urgent", urgent))
        self.assertNotIn("priority", a["args"])  # never lowered: emergency kept

    def test_no_destination_hand_off_uses_sheet_default(self):
        a = only(ask("hand her over", QUEUED))
        self.assertEqual(a["args"], {"action": "send", "patientUuid": UUID})

    def test_already_there_asks(self):
        body = ask("send her to the triage queue", QUEUED, [{"tool": "add_to_queue", "args": {"queue": "triage"}}])
        self.assertEqual(body["actions"], [])
        self.assertIn("already in Outpatient Triage", body["chart"]["clarify"])
        body = ask("add her to the queue", QUEUED, [{"tool": "add_to_queue", "args": {}}])
        self.assertEqual(body["actions"], [])
        self.assertTrue(body["chart"]["clarify"])

    def test_not_queued_is_add_to_queue(self):
        a = only(ask("send her to the doctor", NOT_QUEUED))
        self.assertEqual((a["tool"], a["args"].get("queue")), ("add_to_queue", "Consultation"))

    def test_older_phone_keeps_dead_end_text(self):
        body = ask("hand her over to the doctor", BASE, [{"tool": "add_to_queue", "args": {}}])
        self.assertEqual(body["actions"], [])
        self.assertIn("Open Queue", body["reply"])

    def test_model_send_is_ignored_without_hand_off_words(self):
        body = ask("what is her BP?", QUEUED, [{"tool": "queue_transition", "args": {"action": "send", "queue": "Lab"}}])
        self.assertFalse([a for a in body["actions"] if a["tool"] == "queue_transition"])

    def test_contract_send_args(self):
        with self.assertRaises(contract.Invalid):
            contract.validate_args("queue_transition", {"action": "call", "queue": "Lab"})
        self.assertEqual(contract.validate_args("queue_transition", {"action": "send", "priority": "urgent"}),
                         {"action": "send", "priority": "urgent"})
        for chart in (False, True):  # never offered to a model
            qt = [i for i in contract.schema_items(contract.llm_schema(chart))
                  if i["properties"]["tool"]["enum"] == ["queue_transition"]]
            self.assertFalse(qt and "send" in qt[0]["properties"]["args"]["properties"]["action"]["enum"])


class Immunizations(unittest.TestCase):
    def test_named_vaccines_with_doses(self):
        a = only(ask("give penta 3 and OPV 3 today", CHILD, [{"tool": "draft_note", "args": {"text": "vaccines"}}]))
        self.assertEqual(a["tool"], "add_immunization")
        self.assertEqual(a["confirm"], "review")
        self.assertEqual([(v["concept"], v.get("doseNumber")) for v in a["args"]["vaccines"]], [(PENTA, 3), (OPV, 3)])
        self.assertEqual(a["args"]["date"], "2026-12-10")

    def test_no_dose_or_date_unless_said(self):
        a = only(ask("record JE and pentavalent", CHILD))
        self.assertEqual([v["concept"] for v in a["args"]["vaccines"]], [JE, PENTA])
        self.assertFalse(any("doseNumber" in v for v in a["args"]["vaccines"]))
        self.assertNotIn("date", a["args"])

    def test_yesterday_and_never_future(self):
        self.assertEqual(only(ask("BCG given yesterday", CHILD))["args"]["date"], "2026-12-09")
        self.assertNotIn("date", only(ask("give MR tomorrow", CHILD))["args"])

    def test_names(self):
        f = chart_agent.named_vaccines
        self.assertEqual([v["name"] for v in f("measles rubella and MMR")], ["MR (measles-rubella)", "MMR"])
        self.assertEqual([v["name"] for v in f("measles")], ["Measles"])
        self.assertEqual(f("Mr Gopal came today"), [])
        self.assertEqual([v["name"] for v in f("fIPV, rota and PCV")],
                         ["fIPV / IPV (injectable polio)", "Rotavirus", "PCV (pneumococcal)"])
        self.assertEqual(f("OPV 0 at birth")[0].get("doseNumber"), None)
        self.assertEqual(f("penta 2 at 10 weeks")[0].get("doseNumber"), 2)
        self.assertEqual(f("rota at 6 weeks")[0].get("doseNumber"), None)
        self.assertEqual(f("second dose of hep b")[0].get("doseNumber"), 2)

    def test_questions_and_unnamed_stay_screen_text(self):
        for msg in ("which vaccines is he due for?", "has he had BCG?", "give his vaccines today"):
            body = ask(msg, CHILD)
            self.assertEqual(body["actions"], [], msg)
            self.assertIn("Immunizations", body["reply"], msg)

    def test_older_phone_without_immunizations_list(self):
        chart = {k: v for k, v in CHILD.items() if k != "immunizations"}
        body = ask("record BCG given today", chart)
        self.assertEqual(body["actions"], [])
        self.assertIn("Immunizations", body["reply"])

    def test_model_cannot_supply_vaccines(self):
        body = ask("what is his weight?", CHILD, [{"tool": "add_immunization", "args": {"vaccines": [{"name": "BCG"}]}}])
        self.assertFalse([a for a in body["actions"] if a["tool"] == "add_immunization"])

    def test_dictated_note_still_a_note(self):
        body = ask("note: mother counselled, BCG given today", CHILD,
                   [{"tool": "draft_note", "args": {"text": "mother counselled, BCG given today"}}])
        self.assertIn("draft_note", [a["tool"] for a in body["actions"]])

    def test_contract(self):
        ok = contract.validate_args("add_immunization", {"vaccines": [{"name": "BCG", "concept": "886" + "A" * 33}]})
        self.assertEqual(ok["vaccines"][0]["name"], "BCG")
        for bad in ({"vaccines": []}, {"vaccines": [{"name": "BCG", "doseNumber": 0}]},
                    {"vaccines": [{"name": "BCG", "concept": "x"}]}, {"vaccines": [{"name": "BCG"}], "date": "today"}):
            with self.assertRaises(contract.Invalid):
                contract.validate_args("add_immunization", bad)

    def test_denied_without_privilege(self):
        allowed = assistant.allowed_tools(CFG, ["Get Patients"])
        body = ask_allowed("give BCG today", CHILD, allowed)
        self.assertEqual(body["actions"], [])
        self.assertIn("add_immunization", body["deniedTools"])


def ask_allowed(message, chart, allowed):
    def call(cfg_, name, prompt, msg, ctx, model=None):
        return {"reply": "ok", "actions": []}, {"model": "fake", "cost_usd": None}
    ctx = {"screen": "summary", "patientUuid": UUID, "chart": chart, "locked": True}
    body, _ = assistant.assist(CFG, PROMPT, message, ctx, caller=call, providers=["local"], today=TODAY,
                               allowed=allowed)
    return body


if __name__ == "__main__":
    unittest.main()
