# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""send_message (TASK-0021): validation, one_tap tier, never patient-bound, persona map, rules parser, schema.

Run: python3 -m unittest discover -s docker/ai-gateway/tests -t docker/ai-gateway
"""
import datetime
import unittest

from app import assistant, contract, rules

UUID = "0a1b2c3d-1111-4222-8333-444455556666"
TODAY = datetime.date(2026, 12, 4)


class SendMessageContract(unittest.TestCase):
    def test_valid_draft_is_one_tap_and_not_patient_bound(self):
        plan = contract.build_plan([{"tool": "send_message", "args": {"to": "Dr Rao", "text": "Running late"}}],
                                   patient_uuid=UUID, today=TODAY)
        self.assertEqual(len(plan["actions"]), 1)
        a = plan["actions"][0]
        self.assertEqual(a["confirm"], "one_tap")  # the phone opens the prefilled thread; only Send sends
        self.assertEqual(a["args"], {"to": "Dr Rao", "text": "Running late"})
        self.assertNotIn("patientUuid", a["args"])
        self.assertNotIn("patientFrom", a)
        self.assertEqual(a["summary"], "Message Dr Rao: Running late")

    def test_not_bound_to_an_earlier_patient_step(self):
        plan = contract.build_plan([{"tool": "open_patient", "args": {"query": "Asha"}},
                                    {"tool": "send_message", "args": {"to": "Dr Rao", "text": "see bed 4"}}], today=TODAY)
        self.assertNotIn("patientFrom", plan["actions"][1])

    def test_invalid_drafts_are_dropped(self):
        bad = [
            {"tool": "send_message", "args": {"to": "Dr Rao"}},                       # no text
            {"tool": "send_message", "args": {"to": "", "text": "hi"}},               # empty recipient
            {"tool": "send_message", "args": {"to": "Dr Rao", "text": "x" * 2001}},   # too long
            {"tool": "send_message", "args": {"to": "Dr Rao", "text": "hi", "patientUuid": UUID}},  # model may not bind
            {"tool": "send_message", "args": {"to": "Dr Rao", "text": "hi", "send": True}},  # no auto-send flag
            {"tool": "send_message", "args": {"to": "the patient", "text": "results ready"}},  # staff only
        ]
        plan = contract.build_plan(bad, today=TODAY)
        self.assertEqual(plan["actions"], [])
        self.assertEqual(plan["dropped"], len(bad))

    def test_tier_is_policy_not_model_output(self):
        plan = contract.build_plan([{"tool": "send_message", "args": {"to": "Dr Rao", "text": "hi"}, "confirm": "auto"}],
                                   today=TODAY)
        self.assertEqual(plan["actions"], [])  # extra keys (a model-chosen tier) drop the action
        self.assertIn("send_message", contract.WRITE_TOOLS)
        self.assertNotEqual(contract.TIERS["send_message"], "auto")

    def test_schema_and_screen(self):
        tools = [t["properties"]["tool"]["enum"][0] for t in contract.llm_schema()["properties"]["actions"]["items"]["anyOf"]]
        self.assertIn("send_message", tools)
        self.assertIn("messages", contract.SCREENS)

    def test_persona_map_offers_it(self):
        cfg = assistant.load_config()
        tp = cfg["persona"]["tool_privileges"]
        self.assertIn("send_message", tp)
        self.assertIn("send_message", contract.allowed_tools(tp, []))


class SendMessageRules(unittest.TestCase):
    def test_parses_common_phrasings(self):
        cases = {
            "message Dr Doctor-Two: can you review the ECG when free": ("Dr Doctor-Two", "can you review the ECG when free"),
            "Tell Nurse Asha that the dressing tray is ready": ("Nurse Asha", "the dressing tray is ready"),
            "send a message to Dr Rao, running 10 minutes late": ("Dr Rao", "running 10 minutes late"),
        }
        for msg, (to, text) in cases.items():
            self.assertEqual(rules.parse(msg), [{"tool": "send_message", "args": {"to": to, "text": text}}], msg)

    def test_patients_and_pronouns_are_not_messaged(self):
        for msg in ("text the patient that her results are ready", "tell him to wait"):
            self.assertEqual([a for a in rules.parse(msg) if a["tool"] == "send_message"], [], msg)

    def test_rules_pipeline_never_sends(self):
        body, _ = assistant.assist(assistant.load_config(), {"version": "test", "system": "", "user": ""},
                                   "message Dr Rao: lunch at 1", {"screen": "today"}, providers=[], today=TODAY)
        self.assertEqual([a["tool"] for a in body["actions"]], ["send_message"])
        self.assertEqual(body["actions"][0]["confirm"], "one_tap")
        self.assertNotIn("sent", body["reply"].lower())


if __name__ == "__main__":
    unittest.main()


class ReplyNamesTheButton(unittest.TestCase):
    def test_send_message_reply_says_send(self):
        from app import assistant
        plan = {"actions": [{"tool": "send_message", "confirm": "one_tap"}], "no_patient": [], "denied": []}
        self.assertIn("tap Send", assistant._reply("x", plan))
        plan["actions"].append({"tool": "record_vitals", "confirm": "one_tap"})
        self.assertEqual(assistant._reply("x", plan), assistant.ONE_TAP_REPLY)
