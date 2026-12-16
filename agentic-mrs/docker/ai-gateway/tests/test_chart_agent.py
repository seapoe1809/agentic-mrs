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


class Queue(unittest.TestCase):
    """BUG-0036: "add him to the queue" in a chart = an add_to_queue PROPOSAL for the open patient only."""

    def test_add_to_queue_is_a_proposal_for_this_patient(self):
        body, meta = ask("add him to the triage queue, urgent", [{"tool": "add_to_queue", "args": {
            "queue": "triage", "priority": "urgent", "patientUuid": "0c4a7e11-2222-4333-8444-000000000000"}}])
        # a model-supplied patientUuid is never used: the action is bound to the open chart's patient
        self.assertEqual([a["args"]["patientUuid"] for a in body["actions"]], [UUID])
        body, meta = ask("add him to the triage queue, urgent",
                         [{"tool": "add_to_queue", "args": {"queue": "triage", "priority": "urgent"}}])
        (a,) = body["actions"]
        self.assertEqual((a["tool"], a["confirm"]), ("add_to_queue", "one_tap"))
        self.assertEqual(a["args"], {"queue": "triage", "priority": "urgent", "patientUuid": UUID})
        self.assertIn("Add to queue", body["reply"])
        self.assertNotIn("Confirm & save", body["reply"])

    def test_queue_name_and_priority_only_from_the_users_words(self):
        body, _ = ask("add him to the queue", [{"tool": "add_to_queue", "args": {"queue": "cardiology",
                                                                                "priority": "emergency"}}])
        self.assertEqual(body["actions"][0]["args"], {"patientUuid": UUID})

    def test_queueing_another_patient_is_refused(self):
        for msg in ("add Ravi917 Testkumar to the queue", "Ravi ko queue mein daal do"):
            body, _ = ask(msg, [{"tool": "add_to_queue", "args": {}}])  # the model missed the other patient
            self.assertEqual(body["actions"], [], msg)
            self.assertEqual(body["chart"]["refused"], "other_patient", msg)
        body, _ = ask("add Asha to the queue", [{"tool": "add_to_queue", "args": {"queue": "queue"}}])
        self.assertEqual(body["actions"][0]["args"], {"patientUuid": UUID})  # own name fine; "queue" is no queue name

    def test_unasked_queue_dropped(self):
        body, _ = ask("record BP 120/80", [{"tool": "record_vitals", "args": {"values": {"systolic": 120, "diastolic": 80}}},
                                           {"tool": "add_to_queue", "args": {}}])
        self.assertEqual([a["tool"] for a in body["actions"]], ["record_vitals"])

    def test_rules_fallback_english_and_hindi_english(self):
        ctx = {"screen": "summary", "patientUuid": UUID, "chart": CHART, "locked": True}
        for msg, args in (("add him to the queue", {}), ("add to the triage queue", {"queue": "triage"}),
                          ("isko triage queue mein daal do", {"queue": "triage"}),
                          ("patient ko queue mein add kar do", {}), ("line mein laga do urgent", {"priority": "urgent"})):
            body, _ = assistant.assist(CFG, PROMPT, msg, ctx, providers=[])
            self.assertEqual([(a["tool"], a["args"]) for a in body["actions"]],
                             [("add_to_queue", {**args, "patientUuid": UUID})], msg)
            self.assertEqual(body["actions"][0]["confirm"], "one_tap")


class ReplyNamesTheButton(unittest.TestCase):
    """BUG-0037: the reply names the button that actually writes, per action (stop != renew != change dose)."""

    def test_stop_renew_change_dose(self):
        stop, _ = ask("stop the amlodipine", [{"tool": "change_medication", "args": {"name": "amlodipine", "change": "stop"}}])
        self.assertIn("tap Stop medicine", stop["reply"])
        self.assertNotIn("Sign order", stop["reply"])
        self.assertNotIn("ordered", stop["reply"])
        renew, _ = ask("renew the metformin", [{"tool": "change_medication", "args": {"name": "metformin", "change": "renew"}}])
        self.assertIn("renewal", renew["reply"])
        self.assertIn("tap Sign order", renew["reply"])
        dose, _ = ask("increase amlodipine to 10 mg", [{"tool": "change_medication", "args": {
            "name": "amlodipine", "change": "change_dose", "dose": 10, "doseUnit": "mg"}}])
        self.assertIn("dose change", dose["reply"])
        self.assertIn("tap Sign order", dose["reply"])
        self.assertEqual(len({stop["reply"], renew["reply"], dose["reply"]}), 3)

    def test_screen_opening_tools_never_say_confirm_and_save(self):
        cases = (("add allergy to sulfa", {"tool": "add_allergy", "args": {"allergen": "sulfa"}}, "tap Save."),
                 ("start an episode for chest pain", {"tool": "start_episode", "args": {"name": "chest pain"}},
                  "tap Start episode"),
                 ("end the episode", {"tool": "end_episode", "args": {}}, "tap End episode"),
                 ("end the visit", {"tool": "end_visit", "args": {}}, "tap End visit"),
                 ("start a visit", {"tool": "start_visit", "args": {}}, "tap Start visit"),
                 ("record BP 120/80", {"tool": "record_vitals", "args": {"values": {"systolic": 120, "diastolic": 80}}},
                  "tap Save vitals"),
                 ("note: stable", {"tool": "draft_note", "args": {"text": "stable"}}, "tap Save note"))
        for msg, act, want in cases:
            body, _ = ask(msg, [act])
            self.assertTrue(body["actions"], msg)
            self.assertIn(want, body["reply"], msg)
            self.assertIn("Tap the button to open", body["reply"], msg)
            self.assertNotIn("Confirm & save", body["reply"], msg)

    def test_alert_review_names_sign_order_not_save(self):
        body, _ = ask("start amoxicillin 500 mg", [{"tool": "draft_order", "args": {"kind": "drug", "name": "amoxicillin",
                                                                                  "dose": 500, "doseUnit": "mg"}}])
        self.assertEqual(body["actions"][0]["confirm"], "review")
        self.assertIn("tap Sign order", body["reply"])

    def test_mixed_writes_use_the_generic_text(self):
        body, _ = ask("stop the amlodipine and renew the metformin", [
            {"tool": "change_medication", "args": {"name": "amlodipine", "change": "stop"}},
            {"tool": "change_medication", "args": {"name": "metformin", "change": "renew"}}])
        self.assertEqual(len(body["actions"]), 2)
        self.assertIn(assistant.OPEN_FORM, body["reply"])


class Schema(unittest.TestCase):
    def test_chart_schema_has_no_patient_lookups(self):
        tools = {o["properties"]["tool"]["enum"][0] for o in contract.schema_items(contract.llm_schema(True))}
        self.assertTrue({"lookup_chart", "clarify", "other_patient", "change_medication", "add_allergy",
                         "add_to_queue"} <= tools)  # BUG-0036: add_to_queue is a chart tool (this patient only)
        self.assertFalse(tools & {"open_patient", "search_by_phone", "show_tasks", "queue_transition"})

    def test_chart_prompt_has_no_values(self):
        text = chart_agent.render_for_model(chart_agent.normalise_chart(CHART))
        self.assertIn("Metformin", text)
        self.assertNotIn("5.8", text)
        self.assertNotIn(ORDER, text)


class AllergyCategory(unittest.TestCase):
    """TASK-0038 #17: the add_allergy draft carries the phone's category word; the allergen is always the user's."""

    def allergy(self, message, args):
        body, _ = ask(message, [{"tool": "add_allergy", "args": args}])
        self.assertEqual([a["tool"] for a in body["actions"]], ["add_allergy"])
        return body["actions"][0]["args"]

    def test_known_words_decide_over_the_model(self):
        for msg, allergen, want in (("add allergy to amoxicillin, rash", "amoxicillin", "Medicine"),
                                    ("allergic to sulfa", "sulfa", "Medicine"),
                                    ("allergic to ciprofloxacin", "ciprofloxacin", "Medicine"),
                                    ("she is allergic to peanuts", "peanuts", "Food"),
                                    ("allergy to shellfish", "shellfish", "Food"),
                                    ("record an allergy to latex", "latex", "Environment"),
                                    ("allergic to dust mites", "dust mites", "Environment"),
                                    ("allergic to bee stings", "bee stings", "Environment")):
            args = self.allergy(msg, {"allergen": allergen, "category": "Other"})
            self.assertEqual(args["category"], want, msg)
            self.assertEqual(args["allergen"], allergen)

    def test_model_category_kept_only_when_a_phone_value(self):
        self.assertEqual(self.allergy("allergic to jackfruit", {"allergen": "jackfruit", "category": "food"})["category"],
                         "Food")
        self.assertNotIn("category", self.allergy("allergic to jackfruit", {"allergen": "jackfruit", "category": "fruit"}))
        self.assertNotIn("category", self.allergy("allergic to jackfruit", {"allergen": "jackfruit"}))

    def test_never_invents_an_allergen(self):
        body, _ = ask("add an allergy", [{"tool": "add_allergy", "args": {"allergen": "penicillin", "category": "Medicine"}}])
        self.assertEqual(body["actions"], [])

    def test_rules_fallback_gets_a_category(self):
        body, _ = assistant.assist(CFG, PROMPT, "add allergy to peanuts, hives, severe",
                                   {"screen": "summary", "patientUuid": UUID, "chart": CHART, "locked": True},
                                   providers=[])
        self.assertEqual(body["actions"][0]["args"]["category"], "Food")

    def test_contract_accepts_any_case_and_rejects_others(self):
        clean = contract.validate_args("add_allergy", {"allergen": "latex", "category": "ENVIRONMENT"})
        self.assertEqual(clean["category"], "Environment")
        with self.assertRaises(contract.Invalid):
            contract.validate_args("add_allergy", {"allergen": "latex", "category": "plant"})


CHANGES = {**CHART, "changes": {
    "since": "2026-12-03T09:15:00.000+0530", "byVisit": True,
    "results": [{"test": "Potassium", "value": "5.8", "unit": "mmol/L", "flag": "high", "date": "2026-12-07"},
                {"test": "Sodium", "value": "138", "unit": "mmol/L", "flag": "normal", "date": "2026-12-07"}],
    "notes": [{"title": "Visit note", "date": "2026-12-07"}], "orders": []}}


class ChangesSinceLastVisit(unittest.TestCase):
    """TASK-0038 #6: answered from the changes the phone sent; display dates, never ISO, in every chart reply."""

    def test_answer_from_the_changes(self):
        body, meta = ask("what has changed since her last visit, anything urgent?",
                         [{"tool": "lookup_chart", "args": {"topic": "changes"}}], chart=CHANGES)
        r = body["reply"]
        self.assertIn("Since the last visit on 3 Dec 2026", r)
        self.assertIn("Potassium: 5.8 mmol/L (high), 7 Dec 2026", r)
        self.assertIn("Visit note, 7 Dec 2026", r)
        self.assertIn("No new orders", r)
        self.assertNotRegex(r, r"\d{4}-\d{2}-\d{2}")
        self.assertEqual(meta["answers"], ["changes"])
        self.assertEqual(body["actions"], [])

    def test_phone_counts_shape(self):
        chart = {**CHART, "changes": {"since": "2026-12-08", "byVisit": False, "results": {"count": 3, "flagged": 1,
                                                                                         "more": True},
                                      "notes": {"count": 0}}}
        text = chart_agent.answer(chart_agent.normalise_chart(chart), "changes")
        self.assertIn("Since 8 Dec 2026", text)
        self.assertIn("3 new results+ (1 flagged)", text)
        self.assertIn("No new notes", text)
        self.assertIn("couldn't read the orders", text)

    def test_nothing_new_and_not_sent(self):
        chart = {**CHART, "changes": {"since": "2026-12-03", "results": [], "notes": [], "orders": []}}
        self.assertIn("nothing new", chart_agent.answer(chart_agent.normalise_chart(chart), "changes"))
        self.assertIn("couldn't read the changes", chart_agent.answer(chart_agent.normalise_chart(CHART), "changes"))

    def test_rules_fallback_detects_the_question(self):
        from app import rules
        for msg in ("what changed since the last visit?", "anything new?", "kya badla since last visit?",
                    "what's new since his previous visit and is the potassium better?"):
            self.assertEqual(rules.parse(msg), [{"tool": "lookup_chart", "args": {"topic": "changes"}}], msg)
        self.assertNotEqual(rules.parse("any changes in her potassium?")[0]["args"].get("topic"), "changes")
        self.assertNotEqual(rules.parse("open the new results since last visit")[:1],
                            [{"tool": "lookup_chart", "args": {"topic": "changes"}}])

    def test_display_dates_in_every_chart_reply(self):
        for msg, topic, term, want in (("last potassium?", "labs", "potassium", "1 Dec 2026"),
                                       ("what was the BP?", "vitals", "bp", "5 Dec 2026"),
                                       ("is a visit open?", "visit", None, "7 Dec 2026")):
            body, _ = ask(msg, [{"tool": "lookup_chart", "args": {"topic": topic, **({"term": term} if term else {})}}])
            self.assertIn(want, body["reply"], msg)
            self.assertNotRegex(body["reply"], r"\d{4}-\d{2}-\d{2}", msg)
        body, _ = ask("last potassium?", [{"tool": "lookup_chart", "args": {"topic": "labs", "term": "potassium"}}])
        self.assertIn("Previous: 4.9 on 2 Nov 2026", body["reply"])
        self.assertEqual(chart_agent.display_dates("seen 2026-12-07T10:00:00.000+0000, ok"), "seen 7 Dec 2026, ok")

    def test_screens_beside_a_question_need_an_open_verb(self):
        acts = [{"tool": "lookup_chart", "args": {"topic": "changes"}},
                {"tool": "open_screen", "args": {"screen": "notes"}}, {"tool": "open_screen", "args": {"screen": "orders"}}]
        body, _ = ask("before I see her, anything new since the previous visit? notes, orders", acts, chart=CHANGES)
        self.assertEqual(body["actions"], [])
        self.assertIn("Visit note", body["reply"])
        body, _ = ask("what changed since the last visit? and open her notes", acts[:2], chart=CHANGES)
        self.assertEqual([a["args"]["screen"] for a in body["actions"]], ["notes"])

    def test_changes_line_for_the_model_has_no_values(self):
        text = chart_agent.render_for_model(chart_agent.normalise_chart(CHANGES))
        self.assertIn("Changes since the last visit: sent", text)
        self.assertNotIn("Visit note", text)
        self.assertNotIn("2026", text)


if __name__ == "__main__":
    unittest.main()
