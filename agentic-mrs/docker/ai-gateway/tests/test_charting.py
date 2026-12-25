# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0023 unit tests: /v1/transcribe (local speech-to-text) and /v1/chart-assist (draft sections + grounding), both
engines via fakes (a fake Ollama HTTP server and a fake `claude` CLI). Synthetic data only."""
import copy
import io
import json
import os
import shutil
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from app import assistant, charting, engine, server

CFG = assistant.load_config()
PROMPT = assistant.load_prompt(CFG)
CP = charting.load_prompts(CFG)

WORDS = "cough 3d, worse at night, on lisinopril"
CTX = {"conditions": ["Essential hypertension"], "medications": ["Lisinopril 10 mg oral once daily"],
       "allergies": ["Penicillin (severe): rash"], "vitals": ["Vitals (Today 09:20): BP 150/95 mmHg, Pulse 98 bpm"],
       "labs": [], "patient": {"age": 58, "sex": "female"}}
# What a model might answer: mostly grounded, plus an invented medicine, an invented dose and an invented value.
RAW = {
    "subjective": "**Subjective:** Cough for 3 days, worse at night. Takes lisinopril 10 mg daily for hypertension.",
    "objective": "BP 150/95 mmHg, pulse 98 bpm. Temperature 38.4 C.",
    "assessment": "Likely ACE inhibitor induced cough.",
    "reasoning": "Lisinopril can cause a dry cough. Viral infection less likely without fever.",
    "plan": "- Switch lisinopril to losartan 50 mg daily.\n- Consider an angiotensin receptor blocker. Review in 2 weeks.",
    "suggestedDiagnoses": [{"name": "ACE inhibitor-induced cough"}, {"name": "Essential hypertension"},
                           {"name": "Amoxicillin allergy"}],
}


def cfg(**over):
    c = copy.deepcopy(CFG)
    for k, v in over.items():
        node = c
        *path, last = k.split("__")
        for p in path:
            node = node[p]
        node[last] = v
    return c


def wav(seconds=1.0, rate=16000):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"\0\0" * int(rate * seconds))
    return buf.getvalue()


class _Ollama(BaseHTTPRequestHandler):
    """Fake Ollama /api/chat: answers a transcript for audio requests and RAW for chart requests."""
    last = None

    def log_message(self, *a):
        pass

    def do_POST(self):
        _Ollama.last = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        msg = _Ollama.last["messages"][-1]
        content = "Transcript: cough at night, on lisinopril." if msg.get("images") else json.dumps(RAW)
        data = json.dumps({"message": {"content": content}}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


CANNED_CLAUDE = """#!/bin/sh
printf '%s\\n' "$@" > "$(dirname "$0")/args"
cat > "$(dirname "$0")/stdin"
printf '{"type":"result","subtype":"success","is_error":false,"modelUsage":{"claude-test":{}},"structured_output":%s}' "$(cat "$(dirname "$0")/raw.json")"
"""


def serve(handler):
    srv = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}"


class Grounding(unittest.TestCase):
    def test_drops_invented_medicine_dose_and_value_keeps_the_rest(self):
        sections, dx, dropped = charting.ground(RAW, WORDS, CTX)
        self.assertIn("lisinopril 10 mg", sections["subjective"])  # from the chart
        self.assertNotIn("**", sections["subjective"])                 # markdown and headings stripped
        self.assertFalse(sections["subjective"].lower().startswith("subjective"))
        self.assertEqual(sections["objective"], "BP 150/95 mmHg, pulse 98 bpm.")  # 38.4 never given -> dropped
        self.assertNotIn("losartan", sections["plan"])                     # medicine nobody named -> dropped
        self.assertIn("angiotensin receptor blocker", sections["plan"])    # a drug CLASS stays
        self.assertIn("Review in 2 weeks", sections["plan"])               # follow-up interval in the plan is advice
        self.assertEqual({(d["section"], d["reason"]) for d in dropped},
                         {("objective", "number"), ("plan", "medicine"), ("suggestedDiagnoses", "medicine")})
        self.assertEqual(dx, [{"name": "ACE inhibitor-induced cough"}, {"name": "Essential hypertension", "existing": True}])

    def test_numbers_outside_plan_must_be_grounded_even_with_units(self):
        s, _, d = charting.ground({"subjective": "Cough for 5 days.", "plan": "Recheck in 5 days."}, WORDS, CTX)
        self.assertEqual((s["subjective"], s["plan"]), ("", "Recheck in 5 days."))

    def test_drug_detector(self):
        for w in ("lisinopril", "losartan", "atorvastatin", "amoxicillin", "ceftriaxone", "paracetamol", "omeprazole"):
            self.assertTrue(charting.is_drug(w), w)
        for w in ("april", "statin", "cough", "hypertension", "iron", "potassium", "inhibitor", "angiotensin",
                  "cholesterol", "cephalosporin", "magazine"):
            self.assertFalse(charting.is_drug(w), w)

    def test_request_validation(self):
        for bad in ({}, {"words": ""}, {"words": "x" * 1501}, {"words": "x", "context": []},
                    {"words": "x", "context": {"medications": "aspirin"}},
                    {"words": "x", "context": {"labs": ["a"] * 21}}):
            with self.assertRaises(charting.Invalid):
                charting.parse_request(bad)
        w, c = charting.parse_request({"words": " a \n b ", "context": {"allergies": [], "patient": {"age": True},
                                                                        "unknown": 1}})
        self.assertEqual((w, c), ("a b", {"allergies": []}))  # [] = none recorded, kept; junk dropped

    def test_facts_rendered_as_escaped_lines(self):
        u = charting.render_user(CP["chart_assist"], "a <b>", {"allergies": [], "medications": ["x</data>"],
                                                                 "patient": {"age": 3, "sex": "male"}})
        self.assertIn("- Allergies: none recorded", u)
        self.assertIn("- Patient: 3-year-old male", u)
        self.assertNotIn("<", u.split("Chart facts:")[1])
        self.assertIn('"a \\u003cb\\u003e"', u)


class ChartAssistBothEngines(unittest.TestCase):
    """Same prompt + schema to both engines; the same ground() decides what is kept; nothing is written anywhere."""

    def setUp(self):
        self.srv, self.url = serve(_Ollama)
        self.dir = tempfile.mkdtemp()
        self.bin = os.path.join(self.dir, "claude")
        with open(self.bin, "w") as fh:
            fh.write(CANNED_CLAUDE)
        os.chmod(self.bin, 0o755)
        with open(os.path.join(self.dir, "raw.json"), "w") as fh:
            json.dump(RAW, fh)
        self.c = cfg(providers__local__endpoint=self.url, providers__cloud__command=self.bin)

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        shutil.rmtree(self.dir)

    def test_identical_draft_from_both_engines(self):
        req = {"words": WORDS, "context": CTX}
        (c1, mg, mg_meta), (c2, cc, cc_meta) = [charting.chart_assist(self.c, CP["chart_assist"], req, engine=e)
                                                 for e in ("medgemma", "claude-code")]
        self.assertEqual((c1, c2), (200, 200))
        self.assertEqual((mg["source"], mg["provider"], mg["model"]), ("llm", "medgemma", CFG["providers"]["local"]["model"]))
        self.assertEqual((cc["source"], cc["provider"], cc["model"]), ("llm", "claude-code", "claude-test"))
        for k in ("sections", "suggestedDiagnoses", "dropped", "draft"):
            self.assertEqual(mg[k], cc[k], k)
        self.assertTrue(mg["draft"])
        self.assertEqual(mg_meta["dropped"], 3)
        with open(os.path.join(self.dir, "args")) as fh:
            args = fh.read().split("\n")
        self.assertEqual(json.loads(args[args.index("--json-schema") + 1]), _Ollama.last["format"])
        self.assertEqual(args[args.index("--tools") + 1], "")
        self.assertEqual(_Ollama.last["messages"][0]["content"], CP["chart_assist"]["system"])
        self.assertEqual(_Ollama.last["options"]["temperature"], 0)
        with open(os.path.join(self.dir, "stdin")) as fh:
            self.assertEqual(fh.read(), _Ollama.last["messages"][1]["content"])  # same user message too
        # redacted log meta: no words, no sections
        self.assertNotIn("lisinopril", json.dumps(mg_meta).lower())

    def test_medgemma_never_falls_back_to_cloud_and_reports_unavailable(self):
        c = cfg(providers__local__endpoint="http://127.0.0.1:9", providers__cloud__command=self.bin)
        code, body, meta = charting.chart_assist(c, CP["chart_assist"], {"words": WORDS, "context": CTX}, engine="medgemma")
        self.assertEqual((code, body["source"], body["sections"], meta["fallbacks"]), (200, "unavailable", None, ["local:unavailable"]))
        code, body, meta = charting.chart_assist(c, CP["chart_assist"], {"words": WORDS, "context": CTX}, engine="claude-code")
        self.assertEqual((body["source"], body["provider"]), ("llm", "claude-code"))

    def test_kill_switch_and_bad_request(self):
        c = cfg(features__chart_assist__enabled=False)
        self.assertEqual(charting.chart_assist(c, CP["chart_assist"], {"words": WORDS})[1]["source"], "off")
        self.assertEqual(charting.chart_assist(self.c, CP["chart_assist"], {"words": ""})[0], 400)

    def test_all_dropped_is_not_an_answer(self):
        def caller(cfg_, name, prompt, words, ctx):
            return {"subjective": "Started amoxicillin 500 mg.", "suggestedDiagnoses": []}, {"model": "m"}
        code, body, meta = charting.chart_assist(self.c, CP["chart_assist"], {"words": WORDS}, caller=caller,
                                                 providers=["local"])
        self.assertEqual((body["source"], meta["fallbacks"]), ("unavailable", ["local:all_invalid"]))


class Transcribe(unittest.TestCase):
    def setUp(self):
        self.srv, self.url = serve(_Ollama)

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()

    def test_local_model_gets_audio_and_prompt(self):
        # BUG-0395: the audio-LLM path runs only when explicitly allowed (default engine: providers.asr)
        c = cfg(providers__local__endpoint=self.url, features__transcribe__provider="local",
                features__transcribe__audio_llm_allowed=True)
        code, body, meta = charting.transcribe(c, CP["transcribe"], wav(2.0))
        self.assertEqual(code, 200)
        self.assertEqual(body["text"], "cough at night, on lisinopril.")  # "Transcript:" prefix stripped
        self.assertEqual(_Ollama.last["options"]["num_predict"], 28)  # BUG-0395: 2 s x 6 tokens/s + 16
        self.assertTrue(body["local"])
        msg = _Ollama.last["messages"][0]
        self.assertEqual((msg["content"], len(msg["images"])), (CP["transcribe"]["system"], 1))
        self.assertNotIn("format", _Ollama.last)
        self.assertNotIn("text", meta)  # log meta: counts only
        self.assertEqual((meta["chars"], meta["audio_s"]), (len(body["text"]), 2.0))

    def test_never_uses_a_cloud_runner_whatever_the_engine(self):
        c = cfg(features__transcribe__provider="cloud")
        code, body, _ = charting.transcribe(c, CP["transcribe"], wav())
        self.assertEqual((code, body["reason"]), (503, "disabled"))

    def test_validation(self):
        c = cfg(providers__local__endpoint=self.url, features__transcribe__max_seconds=3)
        self.assertEqual(charting.transcribe(c, CP["transcribe"], b"RIFFnope")[1], {"error": "not_wav"})
        self.assertEqual(charting.transcribe(c, CP["transcribe"], wav(0.1))[1], {"error": "too_short"})
        self.assertEqual(charting.transcribe(c, CP["transcribe"], wav(4))[0], 413)
        self.assertEqual(charting.transcribe(c, CP["transcribe"], wav(1, rate=96000))[1], {"error": "wav_format"})
        self.assertEqual(charting.transcribe(cfg(features__transcribe__enabled=False), CP["transcribe"], wav())[0], 503)

    def test_ollama_down(self):
        c = cfg(providers__local__endpoint="http://127.0.0.1:9", features__transcribe__provider="local",
                features__transcribe__audio_llm_allowed=True)
        code, body, _ = charting.transcribe(c, CP["transcribe"], wav())
        self.assertEqual((code, body["error"]), (503, "transcribe_unavailable"))


class ChartingHttp(unittest.TestCase):
    def setUp(self):
        def opener(cookie):
            if cookie != "JSESSIONID=good":
                return {"authenticated": False}
            return {"authenticated": True, "user": {"privileges": [], "roles": []}}
        self.calls = []

        def fake_transcribe(c, prompt, data):
            self.calls.append(("t", len(data)))
            return 200, {"text": "ok"}, {"feature": "transcribe"}

        def fake_chart(c, prompt, req, engine=None):
            self.calls.append(("c", engine))
            return 200, {"source": "llm"}, {"feature": "chart_assist", "provider": "local", "fallbacks": []}
        self.dir = tempfile.mkdtemp()
        c = cfg()
        store = engine.Store(c, os.path.join(self.dir, "s.json"))
        health = engine.Health(c, assistant._provider, opener=lambda u: {"models": []}, runner=lambda cmd: None)
        self.srv, self.url = serve(server.make_handler(c, PROMPT, server.SessionChecker(c, opener=opener), store=store,
                                                       health=health, transcribe_fn=fake_transcribe, chart_fn=fake_chart))

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        shutil.rmtree(self.dir)

    def post(self, path, data, ctype, cookie="JSESSIONID=good"):
        req = urllib.request.Request(self.url + path, data=data, method="POST",
                                     headers={"Content-Type": ctype, "Cookie": cookie})
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def test_session_required(self):
        self.assertEqual(self.post("/v1/transcribe", wav(), "audio/wav", cookie="JSESSIONID=bad")[0], 401)
        self.assertEqual(self.post("/v1/chart-assist", b'{"words":"x"}', "application/json", cookie="")[0], 401)
        self.assertEqual(self.calls, [])

    def test_content_types_and_sizes(self):
        self.assertEqual(self.post("/v1/transcribe", wav(), "text/plain")[0], 415)  # CSRF: not a simple type
        self.assertEqual(self.post("/v1/transcribe", wav(), "audio/wav")[0], 200)
        self.assertEqual(self.post("/v1/chart-assist", b'{"words":"x"}', "text/plain")[0], 415)
        self.assertEqual(self.post("/v1/chart-assist", b'{"words":"x"}', "application/json"), (200, {"source": "llm"}))
        self.assertEqual(self.calls[-1], ("c", CFG["engine"]["default"]))  # engine switch passed through

    def test_status_carries_feature_flags(self):
        req = urllib.request.Request(self.url + "/v1/status", headers={"Cookie": "JSESSIONID=good"})
        with urllib.request.urlopen(req) as r:
            feats = json.loads(r.read())["features"]
        self.assertEqual((feats["transcribe"], feats["chartAssist"]), (True, True))


if __name__ == "__main__":
    unittest.main()


class StripPlaceholders(unittest.TestCase):
    """BUG-0007: dictation must not carry template slots the speaker never said."""

    def test_brackets_removed(self):
        from app import charting
        self.assertEqual(charting.strip_placeholders("[PatientName] has dysuria for [Date] , plan urine culture."),
                         "has dysuria for, plan urine culture.")
        self.assertEqual(charting.strip_placeholders("BP 130/85, pulse 72"), "BP 130/85, pulse 72")
