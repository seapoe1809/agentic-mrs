# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""BUG-0395: transcripts must be verbatim; text with invented content is never shown.

Unit part (always): the engine choice (dedicated ASR by default, audio LLM only when allowed), the deterministic guard
(refuse / flag), the audio-length decoding limit, the OpenAI-compatible ASR client (fake server), speech staying on
this computer. Live part (skipped unless the configured ASR answers and libespeak-ng is installed; AI_TRANSCRIBE_EVAL=0
skips it): synthetic clips from tests/transcribe_eval/cases.json made with tests/e2e/tools/tts_wav.py ->
charting.transcribe() with the real config -> "no added numbers", "at most 1 added word" per clip, word error rate.

Report (both engines, writes tests/transcribe_eval/results.json):
  cd docker/ai-gateway && AI_TRANSCRIBE_EVAL=1 python3 -m tests.test_transcribe_eval --report asr,local
Synthetic text only, never patient data."""
import collections
import copy
import ctypes.util
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from app import assistant, charting

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.normpath(os.path.join(HERE, "..", "..", ".."))
TTS = os.path.join(REPO, "tests", "e2e", "tools", "tts_wav.py")
CASES = os.path.join(HERE, "transcribe_eval", "cases.json")
RESULTS = os.path.join(HERE, "transcribe_eval", "results.json")
BUG_CLIP = os.path.join(REPO, "tests", "e2e", "artifacts", "ut-verify43", "v43-voice.wav")

CFG = assistant.load_config()
CP = charting.load_prompts(CFG)

# Thresholds (BUG-0395). Added numbers are a hard 0; WER is for synthetic espeak-ng speech (robotic, harder than a person).
MAX_ADDED_NUMBERS = 0
MAX_INSERTIONS_PER_CLIP = 1
MAX_AGG_WER = 0.15
MAX_CLIP_WER = 0.5

BUG_0395_TEXT = "The latest blood pressure for this patient is 120 over 80."


def cfg(**over):
    c = copy.deepcopy(CFG)
    for k, v in over.items():
        node = c
        *path, last = k.split("__")
        for p in path:
            node = node[p]
        node[last] = v
    return c


def read(path):
    with open(path, "rb") as fh:
        return fh.read()


def wav(seconds=1.0, rate=16000):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"\0\0" * int(rate * seconds))
    return buf.getvalue()


# ── scoring: canonical words, number words -> digits, alignment ─────────────

_UNITS = {"zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9,
          "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15, "sixteen": 16,
          "seventeen": 17, "eighteen": 18, "nineteen": 19, "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50,
          "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90}
_SYN = {"mg": "milligrams", "milligram": "milligrams", "a1c": "a1c", "xray": "x ray", "followup": "follow up",
        "%": "percent"}


def canon(text):
    """Comparable tokens: lower case, no punctuation, "38.2" -> 38 point 2, "130/85" -> 130 over 85, number words ->
    digits ("one hundred thirty" -> 130), mg -> milligrams."""
    import re
    t = str(text or "").lower()
    t = re.sub(r"(\d)\.(\d)", r"\1 point \2", t)
    t = re.sub(r"(\d)\s*/\s*(\d)", r"\1 over \2", t)
    toks = []
    for w in charting.words(t):
        toks.extend(_SYN.get(w, w).split())
    out, cur, run = [], 0, False
    for w in toks + [None]:
        if w in _UNITS or w == "hundred":
            if w == "hundred":
                cur = (cur or 1) * 100
            elif cur and cur % 100 == 0 and _UNITS[w] < 100:
                cur += _UNITS[w]
            elif cur and cur % 10 == 0 and cur % 100 and _UNITS[w] < 10:
                cur += _UNITS[w]
            elif run:  # "one two" = two numbers
                out.append(str(cur))
                cur = _UNITS[w]
            else:
                cur = _UNITS[w]
            run = True
            continue
        if run:
            out.append(str(cur))
            cur, run = 0, False
        if w is not None:
            out.append(w)
    return out


def align(ref, hyp):
    """Levenshtein alignment -> (substitutions, deletions, insertions, inserted tokens)."""
    n, m = len(ref), len(hyp)
    d = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        d[i][0] = i
    for j in range(m + 1):
        d[0][j] = j
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            d[i][j] = min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (ref[i - 1] != hyp[j - 1]))
    i, j, s, dl, ins, added = n, m, 0, 0, 0, []
    while i or j:
        if i and j and d[i][j] == d[i - 1][j - 1] + (ref[i - 1] != hyp[j - 1]):
            s += ref[i - 1] != hyp[j - 1]
            i, j = i - 1, j - 1
        elif j and d[i][j] == d[i][j - 1] + 1:
            ins += 1
            added.append(hyp[j - 1])
            j -= 1
        else:
            dl += 1
            i -= 1
    return s, dl, ins, added[::-1]


def added_numbers(ref, hyp):
    """Numbers in the transcript that were never spoken (multiset difference)."""
    num = lambda toks: collections.Counter(t for t in toks if t[0].isdigit() or t in ("point", "percent"))
    return sorted((num(hyp) - num(ref)).elements())


def score(expect, text):
    ref, hyp = canon(expect), canon(text)
    s, dl, ins, added = align(ref, hyp)
    return {"errors": s + dl + ins, "ref_words": len(ref), "wer": round((s + dl + ins) / max(len(ref), 1), 3),
            "insertions": ins, "inserted": added, "added_numbers": added_numbers(ref, hyp)}


# ── unit tests ───────────────────────────────────────────────────────────────

class Scoring(unittest.TestCase):
    def test_canon_numbers(self):
        self.assertEqual(canon("Blood pressure 130/85."), canon("Blood pressure one hundred thirty over eighty five"))
        self.assertEqual(canon("Temperature 38.2 degrees"), canon("Temperature thirty eight point two degrees"))
        self.assertEqual(canon("metoprolol 25mg twice daily"), canon("metoprolol twenty five milligrams twice daily"))
        self.assertEqual(canon("97%"), ["97", "percent"])

    def test_bug_0395_scores_as_added_content(self):
        r = score("What is the latest blood pressure for this patient", BUG_0395_TEXT)
        self.assertEqual(r["added_numbers"], ["120", "80"])
        self.assertGreater(r["insertions"], MAX_INSERTIONS_PER_CLIP)


class EngineChoice(unittest.TestCase):
    def test_default_is_a_dedicated_asr(self):
        kind, name, p = charting.transcribe_provider(CFG)
        self.assertEqual((kind, name, p["api"]), ("asr", "asr", "openai-transcriptions"))
        self.assertIsNot(CFG["features"]["transcribe"].get("audio_llm_allowed"), True)

    def test_audio_llm_refused_unless_allowed(self):
        c = cfg(features__transcribe__provider="local")
        with self.assertRaises(assistant.ProviderError) as e:
            charting.transcribe_provider(c)
        self.assertEqual(e.exception.reason, "audio_llm_not_allowed")
        code, body, _ = charting.transcribe(c, CP["transcribe"], wav())
        self.assertEqual((code, body["reason"]), (503, "audio_llm_not_allowed"))
        self.assertFalse(charting.flags(c)["transcribe"])  # the phone hides the mic

    def test_off_host_endpoint_refused(self):
        for url in ("http://10.0.0.5:8767", "https://asr.example.com", "http://127.0.0.1@example.com:8767", ""):
            with self.assertRaises(assistant.ProviderError):
                charting.transcribe_provider(cfg(providers__asr__endpoint=url))
        self.assertEqual(charting.transcribe_provider(cfg(providers__asr__endpoint="http://localhost:1"))[0], "asr")

    def test_decoding_limit_tied_to_audio_length(self):
        self.assertEqual(charting.audio_llm_budget(CFG, 4.0), 40)
        self.assertEqual(charting.audio_llm_budget(CFG, 0.5), 19)
        self.assertEqual(charting.audio_llm_budget(CFG, 300), 600)  # capped by num_predict


class Guard(unittest.TestCase):
    def run_llm(self, text, seconds=4.0):
        c = cfg(features__transcribe__provider="local", features__transcribe__audio_llm_allowed=True)
        return charting.transcribe(c, CP["transcribe"], wav(seconds), caller=lambda *a: (text, "medgemma2:latest"))

    def run_asr(self, text, segments=None, seconds=4.0):
        return charting.transcribe(CFG, CP["transcribe"], wav(seconds),
                                   caller=lambda *a: (text, "faster-whisper:small.en", "asr", segments))

    def test_bug_0395_never_shown(self):
        code, body, meta = self.run_llm(BUG_0395_TEXT)
        self.assertEqual((code, body["text"], body["refused"], body["reason"]), (200, "", True, "numbers_unverified"))
        self.assertTrue(body["check"])
        self.assertEqual(meta["chars"], 0)

    def test_audio_llm_placeholder_and_length(self):
        self.assertEqual(self.run_llm("[PatientName] does not have any allergies.")[1]["reason"], "placeholder")
        self.assertEqual(self.run_llm("PatientName, temperature high")[1]["reason"], "placeholder")
        self.assertEqual(self.run_llm(" ".join(["cough"] * 30), seconds=2.0)[1]["reason"], "too_many_words")
        ok = self.run_llm("Does this patient have any allergies?")[1]
        self.assertEqual((ok["text"], ok.get("refused"), ok["checkReasons"]),
                         ("Does this patient have any allergies?", None, ["unverified"]))

    def test_asr_numbers_flagged_not_refused(self):
        body = self.run_asr("Blood pressure 130 over 85.")[1]
        self.assertEqual((body["text"], body["engine"], body["checkReasons"]),
                         ("Blood pressure 130 over 85.", "asr", ["numbers"]))
        self.assertTrue(body["check"])
        plain = self.run_asr("What is the latest blood pressure for this patient?")[1]
        self.assertEqual((plain["check"], plain["checkReasons"]), (False, []))

    def test_asr_segment_rules(self):
        segs = [{"text": " Patient reports cough.", "avg_logprob": -0.2, "no_speech_prob": 0.01, "compression_ratio": 1.1},
                {"text": " Thank you.", "avg_logprob": -1.4, "no_speech_prob": 0.9, "compression_ratio": 1.0},
                {"text": " the the the the the the", "avg_logprob": -0.3, "no_speech_prob": 0.1, "compression_ratio": 3.1}]
        self.assertEqual(self.run_asr("ignored", segs)[1]["text"], "Patient reports cough.")
        low = [{"text": " No cast pain.", "avg_logprob": -0.9, "no_speech_prob": 0.05, "compression_ratio": 1.0}]
        self.assertEqual(self.run_asr("", low)[1]["checkReasons"], ["low_confidence"])

    def test_asr_stock_hallucinations_and_hint_echo(self):
        self.assertEqual(self.run_asr("No fever. Thanks for watching!")[1]["text"], "No fever. !")
        hint = CP["transcribe"]["asr_hint"]
        self.assertTrue(hint and "metoprolol" in hint)
        echo = self.run_asr("Metformin, glimepiride, insulin, sitagliptin.")[1]
        self.assertEqual((echo["text"], echo["reason"]), ("", "hint_echo"))
        self.assertEqual(self.run_asr("Start metformin today.")[1]["text"], "Start metformin today.")

    def test_asr_too_many_words(self):
        self.assertEqual(self.run_asr(" ".join(["cough"] * 20), seconds=1.0)[1]["reason"], "too_many_words")


class _FakeAsr(BaseHTTPRequestHandler):
    last = None

    def log_message(self, *a):
        pass

    def do_POST(self):
        sys.path.insert(0, os.path.dirname(HERE))
        from asr.server import parse_multipart
        body = self.rfile.read(int(self.headers["Content-Length"]))
        _FakeAsr.last = (self.path, parse_multipart(self.headers["Content-Type"], body))
        data = json.dumps({"text": " What is the latest potassium?", "segments": [
            {"text": " What is the latest potassium?", "avg_logprob": -0.1, "no_speech_prob": 0.0,
             "compression_ratio": 1.0}]}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class AsrClient(unittest.TestCase):
    def setUp(self):
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), _FakeAsr)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.srv.server_address[1]}"

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()

    def test_openai_compatible_request(self):
        audio = wav(2.0)
        code, body, meta = charting.transcribe(cfg(providers__asr__endpoint=self.url), CP["transcribe"], audio)
        self.assertEqual((code, body["text"], body["model"], body["engine"]),
                         (200, "What is the latest potassium?", "faster-whisper:small.en", "asr"))
        path, form = _FakeAsr.last
        self.assertEqual(path, "/v1/audio/transcriptions")
        self.assertEqual(form["file"], audio)
        self.assertEqual((form["response_format"], form["temperature"], form["language"]), (b"verbose_json", b"0", b"en"))
        self.assertEqual(form["prompt"].decode(), CP["transcribe"]["asr_hint"])
        self.assertNotIn("text", meta)

    def test_asr_down(self):
        code, body, _ = charting.transcribe(cfg(providers__asr__endpoint="http://127.0.0.1:9"), CP["transcribe"], wav())
        self.assertEqual((code, body["error"]), (503, "transcribe_unavailable"))


# ── live eval ────────────────────────────────────────────────────────────────

def espeak_ok():
    return bool(ctypes.util.find_library("espeak-ng")) or os.path.exists("/usr/lib/x86_64-linux-gnu/libespeak-ng.so.1")


def asr_up(c=CFG):
    try:
        _, _, p = charting.transcribe_provider(c)
        with urllib.request.urlopen(p["endpoint"].rstrip("/") + "/healthz", timeout=2) as r:
            return r.status == 200
    except Exception:
        return False


def make_clips(outdir):
    cases = json.loads(read(CASES))["cases"]
    for x in cases:
        x["wav"] = os.path.join(outdir, x["id"] + ".wav")
        subprocess.run([sys.executable, "-I", TTS, x["wav"], x["expect"]], check=True, capture_output=True)
    return cases


def engine_cfg(engine):
    if engine == "local":  # audio-LLM path, for comparison only
        return cfg(features__transcribe__provider="local", features__transcribe__audio_llm_allowed=True)
    return cfg(features__transcribe__provider=engine)


def run_eval(engine, cases, raw=False):
    """raw=True: score the engine output before the guard (to see what the guard is protecting against)."""
    c, rows = engine_cfg(engine), []
    for x in cases:
        data = read(x["wav"])
        t = time.monotonic()
        if raw:
            text, model, *_ = charting.call_transcribe(c, CP["transcribe"], data)
            body = {"text": text, "model": model}
        else:
            body = charting.transcribe(c, CP["transcribe"], data)[1]
        r = score(x["expect"], body.get("text", ""))
        r.update(id=x["id"], kind=x["kind"], expect=x["expect"], text=body.get("text", ""),
                 refused=body.get("reason") if body.get("refused") else None, check=body.get("checkReasons"),
                 seconds=round(time.monotonic() - t, 2), model=body.get("model"))
        rows.append(r)
    err, n = sum(r["errors"] for r in rows), sum(r["ref_words"] for r in rows)
    return {"engine": engine, "raw": raw, "model": rows[0]["model"] if rows else None, "clips": len(rows),
            "wer": round(err / max(n, 1), 3), "added_numbers": sum(len(r["added_numbers"]) for r in rows),
            "clips_over_insertions": sum(r["insertions"] > MAX_INSERTIONS_PER_CLIP for r in rows),
            "refused": sum(bool(r["refused"]) for r in rows),
            "p50_s": sorted(r["seconds"] for r in rows)[len(rows) // 2] if rows else None, "rows": rows}


@unittest.skipUnless(os.environ.get("AI_TRANSCRIBE_EVAL", "auto") != "0" and espeak_ok() and asr_up(),
                     "live eval: needs the configured ASR (make asr-setup + make ai-up) and libespeak-ng")
class LiveEval(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.res = run_eval(CFG["features"]["transcribe"].get("provider") or "asr", make_clips(cls.tmp.name))

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_no_added_numbers(self):
        bad = [(r["id"], r["text"]) for r in self.res["rows"] if r["added_numbers"]]
        self.assertEqual(bad, [])

    def test_no_added_words(self):
        bad = [(r["id"], r["inserted"]) for r in self.res["rows"] if r["insertions"] > MAX_INSERTIONS_PER_CLIP]
        self.assertEqual(bad, [])

    def test_questions_stay_questions(self):
        for r in self.res["rows"]:
            if r["kind"] == "question":
                self.assertEqual(canon(r["text"])[:1], canon(r["expect"])[:1], r["id"])
                self.assertIsNone(r["refused"], r["id"])

    def test_word_error_rate(self):
        self.assertLessEqual(self.res["wer"], MAX_AGG_WER)
        worst = max(self.res["rows"], key=lambda r: r["wer"])
        self.assertLessEqual(worst["wer"], MAX_CLIP_WER, (worst["id"], worst["text"]))

    @unittest.skipUnless(os.path.exists(BUG_CLIP), "BUG-0395 clip not present")
    def test_bug_0395_clip_verbatim(self):
        body = charting.transcribe(CFG, CP["transcribe"], read(BUG_CLIP))[1]
        self.assertEqual(score("What is the latest blood pressure for this patient", body["text"])["errors"], 0,
                         body["text"])


def main(argv):
    engines = (argv[argv.index("--report") + 1] if "--report" in argv and len(argv) > argv.index("--report") + 1
               else "asr").split(",")
    with tempfile.TemporaryDirectory() as d:
        cases = make_clips(d)
        out = {"version": json.loads(read(CASES))["version"], "date": time.strftime("%Y-%m-%d"), "thresholds": {
            "added_numbers": MAX_ADDED_NUMBERS, "insertions_per_clip": MAX_INSERTIONS_PER_CLIP,
            "aggregate_wer": MAX_AGG_WER, "clip_wer": MAX_CLIP_WER}, "results": []}
        for e in engines:
            for raw in ((True, False) if e == "local" else (False,)):
                res = run_eval(e, cases, raw=raw)
                out["results"].append(res)
                print(f"\n== {e}{' (raw, before guard)' if raw else ''}  model={res['model']}  WER={res['wer']}  "
                      f"added_numbers={res['added_numbers']}  clips_over_insertions={res['clips_over_insertions']}  "
                      f"refused={res['refused']}  p50={res['p50_s']}s")
                for r in res["rows"]:
                    flag = f" REFUSED({r['refused']})" if r["refused"] else ""
                    print(f"  {r['id']:13} wer={r['wer']:.2f} ins={r['insertions']} +num={r['added_numbers']}{flag} | {r['text']}")
    with open(RESULTS, "w", encoding="utf-8") as fh:
        json.dump(out, fh, indent=1)
        fh.write("\n")
    print(f"\nwrote {os.path.relpath(RESULTS, REPO)}")


if __name__ == "__main__":
    main(sys.argv[1:])
