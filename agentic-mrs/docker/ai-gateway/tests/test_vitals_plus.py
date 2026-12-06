# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Vitals+ (TASK-0024): record_vitals carries glucose and fluid volumes; always review tier; grounded in the words.

Run: python3 -m unittest discover -s docker/ai-gateway/tests -t docker/ai-gateway
"""
import datetime
import unittest

from app import assistant, contract, rules

TODAY = datetime.date(2026, 12, 4)


class VitalsPlus(unittest.TestCase):
    def test_validation_caps_and_tier(self):
        ok = contract.validate_args("record_vitals", {"values": {"glucose": 6.2, "ivIntake": 1500, "urineOutput": 800}})
        self.assertEqual(ok["values"], {"glucose": 6.2, "ivIntake": 1500, "urineOutput": 800})
        self.assertEqual(contract.tier("record_vitals", ok), "review")
        self.assertEqual(contract.tier("record_vitals", {"values": {"pulse": 80}}), "one_tap")
        with self.assertRaises(contract.Invalid):
            contract.validate_args("record_vitals", {"values": {"glucose": 1500}})  # vitals sanity cap
        with self.assertRaises(contract.Invalid):
            contract.validate_args("record_vitals", {"values": {"urineOutput": 50000}})  # volume sanity cap
        with self.assertRaises(contract.Invalid):
            contract.validate_args("record_vitals", {"values": {"ciwa": 12}})  # scores are never filled by the bot
        tools = contract.llm_schema()["properties"]["actions"]["items"]["anyOf"]
        rv = next(t for t in tools if t["properties"]["tool"]["enum"] == ["record_vitals"])
        self.assertIn("glucose", rv["properties"]["args"]["properties"]["values"]["properties"])

    def test_rules_parser(self):
        self.assertEqual(rules.parse("GRBS 182")[0]["args"]["values"], {"glucose": 182})
        self.assertEqual(rules.parse("IV fluids 1000 and urine 300")[0]["args"]["values"], {"ivIntake": 1000, "urineOutput": 300})
        self.assertEqual(rules.parse("drain 50, emesis 100")[0]["args"]["values"], {"drainOutput": 50, "emesisOutput": 100})

    def test_grounding_drops_untyped_and_relabels(self):
        # model invents 900 and swaps urine/oral: the user's labelled words win, the invented number goes
        proposed = [{"tool": "record_vitals", "args": {"values": {"urineOutput": 600, "oralIntake": 450, "drainOutput": 900}}}]
        out, _ = assistant.ground(proposed, "urine output 450 ml and oral intake 600", TODAY)
        self.assertEqual(out[0]["args"]["values"], {"urineOutput": 450, "oralIntake": 600})


if __name__ == "__main__":
    unittest.main()
