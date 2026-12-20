# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0075 unit tests: POST /v1/med-label (label photo -> extraction only). Fakes for Ollama and the `claude` CLI;
synthetic images built here (Pillow, as the gateway). Proves: strict schema (invalid -> legible:false), no match field,
engine routing, privilege + content-type + size checks, that the image is never written to disk or logged, the
re-encode (SEC-1556: no EXIF, real size checked, bomb guard) and the signed extraction token (SEC-1553)."""
import base64
import hashlib
import builtins
import copy
import io
import json
import os
import re
import shutil
import struct
import sys
import tempfile
import threading
import unittest
import unittest.mock
import urllib.error
import urllib.request
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from PIL import Image as PILImage

from app import assistant, engine, medlabel, server

CFG = assistant.load_config()
PROMPT = assistant.load_prompt(CFG)
LP = medlabel.load_prompt(CFG)
PRIV = CFG["features"]["med_label"]["privileges"]
KEY = os.urandom(32)  # test key only; the real K lives in docker/data/secrets (make secrets), never in a test
USER = "a1b2c3d4-0075-4000-8000-000000000001"
ORDER = "0d7e0075-5a1e-4b0b-9d3e-00000000a001"    # synthetic dose context (SEC-1563: signed into the v2 token)
PATIENT = "9a7c0075-3f2b-4c1d-8e5f-00000000b001"
CTX = {"order": ORDER, "patient": PATIENT}
QUERY = f"?order={ORDER}&patient={PATIENT}"


def cfg(**over):
    c = copy.deepcopy(CFG)
    for k, v in over.items():
        node = c
        *path, last = k.split("__")
        for p in path:
            node = node[p]
        node[last] = v
    return c


def png(w=200, h=100, pad=0):
    raw = b"".join(b"\0" + b"\xff\xff\xff" * w for _ in range(h))
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    out = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + \
        chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")
    return out + b"\0" * pad


def jpeg_header(w=320, h=240):
    """Header-only JPEG (SOI, APP0, SOF0 with dimensions, EOI): passes the header check, cannot be decoded."""
    app0 = b"\xff\xe0" + struct.pack(">H", 16) + b"JFIF\0\x01\x01\0\0\x01\0\x01\0\0"
    sof = b"\xff\xc0" + struct.pack(">HBHHB", 11, 8, h, w, 1) + b"\x01\x11\x00"
    return b"\xff\xd8" + app0 + sof + b"\xff\xd9"


def jpeg(w=320, h=240, exif=None):
    """A real, decodable JPEG (Pillow), optionally with an EXIF block."""
    out = io.BytesIO()
    kw = {"exif": exif} if exif is not None else {}
    PILImage.new("RGB", (w, h), (200, 30, 30)).save(out, "JPEG", quality=80, **kw)
    return out.getvalue()


def decoded(b):
    im = PILImage.open(io.BytesIO(b))
    im.load()
    return im


NAME, MRN = "Testa Kumari", "AMRS-100231"
GOOD = {"legible": True, "drug_name": "hydrOXYzine HCl", "generic_name": None, "strength_value": 25,
        "strength_unit": "mg", "form": "Tablet", "route": "Oral", "patient_name": NAME, "patient_identifier": MRN,
        "strength_text": None, "expiry_text": "Use by 30-Jun-2027", "confidence": {k: 0.9 for k in medlabel.FIELDS}}


def good(**kw):
    d = copy.deepcopy(GOOD)
    d.update(kw)
    return d


class _Ollama(BaseHTTPRequestHandler):
    last = None
    answer = json.dumps(GOOD)

    def log_message(self, *a):
        pass

    def do_POST(self):
        _Ollama.last = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        data = json.dumps({"message": {"content": _Ollama.answer}}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


CANNED_CLAUDE = """#!/bin/sh
printf '%s\\n' "$@" > "$(dirname "$0")/args"
cat > "$(dirname "$0")/stdin"
echo '{"type":"system","subtype":"init"}'
printf '{"type":"result","subtype":"success","is_error":false,"modelUsage":{"claude-test":{}},"structured_output":%s}\\n' "$(cat "$(dirname "$0")/raw.json")"
"""


def serve(handler):
    srv = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}"


class Image(unittest.TestCase):
    def test_types_sizes_dimensions(self):
        self.assertEqual(medlabel.check_image(png(), CFG), ("image/png", 200, 100))
        self.assertEqual(medlabel.check_image(jpeg(), CFG, "image/jpeg"), ("image/jpeg", 320, 240))
        self.assertEqual(medlabel.check_image(jpeg_header(), CFG, "image/jpeg"), ("image/jpeg", 320, 240))
        for data, declared, err in ((b"GIF89a" + b"\0" * 50, None, "invalid_image"), (b"", None, "invalid_image"),
                                    (png(), "image/jpeg", "invalid_image"), (png(20, 20), None, "image_dimensions"),
                                    (png(5000, 64), None, "image_dimensions"),
                                    (png(pad=CFG["features"]["med_label"]["max_bytes"]), None, "too_large")):
            with self.assertRaises(medlabel.Invalid) as e:
                medlabel.check_image(data, CFG, declared)
            self.assertEqual(str(e.exception), err)

    def test_json_base64(self):
        import base64
        b64 = base64.b64encode(png()).decode()
        self.assertEqual(medlabel.decode_json_image({"image": b64}), png())
        self.assertEqual(medlabel.decode_json_image({"image": "data:image/png;base64," + b64}), png())
        for bad in ({"image": "@@@"}, {"image": b64, "order": "x"}, {"img": b64}, []):
            with self.assertRaises(medlabel.Invalid):
                medlabel.decode_json_image(bad)


class Schema(unittest.TestCase):
    def test_good_answer(self):
        legible, lab, conf = medlabel.validate(good(strength_unit="µg", drug_name="  hydrOXYzine   HCl "))
        self.assertTrue(legible)
        self.assertEqual(lab["strength"], {"value": 25, "unit": "mcg"})
        self.assertEqual(lab["drug_name"], "hydrOXYzine HCl")
        self.assertEqual(list(lab), list(medlabel.FIELDS) + ["expiry_text"])
        self.assertEqual((lab["expiry"], lab["expiry_text"]), ("2027-06-30", None))
        self.assertEqual(conf["generic_name"], 0.0)  # null field -> confidence 0 whatever the model said

    def test_strict_rejections(self):
        c = good()["confidence"]
        bad = [good(match=True), {k: v for k, v in GOOD.items() if k != "confidence"}, good(strength_unit="tsp"),
               good(strength_unit=None), good(strength_value="25"), good(strength_value=-1), good(expiry_text=202706),
               good(expiry_text="2027\n06"), good(expiry="2027-06"), good(legible="yes"), good(drug_name="x" * 81), good(drug_name=7),
               good(confidence={**c, "drug_name": 1.5}), good(confidence={k: c[k] for k in list(c)[:-1]}),
               good(patient_name="a\x00b"), "not a dict", None]
        for b in bad:
            with self.assertRaises(medlabel.Invalid, msg=repr(b)[:80]):
                medlabel.validate(b)

    def test_combination_strength_as_printed_text(self):
        # module 1.7.2: labelCheck.strength may be the printed combination text; single drugs keep {value, unit}
        for text in ("500 mg / 125 mg", "800 mg + 160 mg", "500/125 mg", "200 mg / 40 mg per 5 mL", "1,000 mg / 62.5 mg"):
            _, lab, _ = medlabel.validate(good(strength_value=None, strength_unit=None, strength_text=f"  {text} "))
            self.assertEqual(lab["strength"], text, text)
            self.assertTrue(medlabel.is_combination(text), text)
        _, lab, _ = medlabel.validate(good(strength_value=500, strength_unit="mg", strength_text="500 mg / 125 mg"))
        self.assertEqual(lab["strength"], "500 mg / 125 mg")  # the first value alone would read as doubt in the module
        for single in ("10 mg/5 mL", "100 units/mL", "25 mg", "40 mg per 5 mL"):
            self.assertFalse(medlabel.is_combination(single), single)
            _, lab, _ = medlabel.validate(good(strength_text=single))  # value + unit given: the object wins
            self.assertEqual(lab["strength"], {"value": 25, "unit": "mg"}, single)
        _, lab, _ = medlabel.validate(good(strength_value=None, strength_unit=None, strength_text="10 mg/5 mL"))
        self.assertEqual(lab["strength"], "10 mg/5 mL")  # only as text: passed on, the module parses one strength
        _, lab, _ = medlabel.validate(good(strength_text=None))
        self.assertEqual(lab["strength"], {"value": 25, "unit": "mg"})
        for bad in ("x" * 61, "500 mg\n125 mg", "500 mg; drop table", 500, "<b>500</b>"):
            with self.assertRaises(medlabel.Invalid, msg=repr(bad)):
                medlabel.validate(good(strength_value=None, strength_unit=None, strength_text=bad))
        self.assertIn("strength_text", medlabel.llm_schema()["required"])

    def test_expiry_parsed_by_code_never_guessed(self):
        for text, want in (("2027-06-30", "2027-06-30"), ("EXP 06/2027", "2027-06"), ("Use by 01-Aug-2029", "2029-08-01"),
                           ("Exp: 2027-06", "2027-06"), ("August 1, 2029", "2029-08-01"), ("13/04/2027", "2027-04-13"),
                           ("04/13/2027", "2027-04-13"), ("03/04/2027", None), ("2027-13", None), ("soon", None)):
            self.assertEqual(medlabel.parse_expiry(text), want, text)
        _, lab, _ = medlabel.validate(good(expiry_text="03/04/2027"))  # ambiguous DD/MM vs MM/DD: shown, not compared
        self.assertEqual((lab["expiry"], lab["expiry_text"]), (None, "03/04/2027"))

    def test_schema_has_no_match_field(self):
        props = medlabel.llm_schema()["properties"]
        self.assertFalse([k for k in props if "match" in k])
        self.assertEqual(set(props["confidence"]["required"]), set(medlabel.FIELDS))
        sys_prompt = LP["system"].lower()
        self.assertIn("do not judge, check, compare", sys_prompt)
        self.assertNotIn("{{", LP["user"])  # nothing about the order/patient is ever templated in


def fake(answer=None, exc=None):
    calls = []

    def caller(c, name, prompt, image, mime):
        calls.append(name)
        if exc:
            raise exc
        return copy.deepcopy(answer if answer is not None else GOOD), {"model": "m-" + name}
    return caller, calls


class Pipeline(unittest.TestCase):
    def test_route_follows_engine_switch(self):
        self.assertEqual(medlabel.route(CFG, "medgemma"), ["vision"])
        self.assertEqual(medlabel.route(CFG, "claude-code"), ["cloud", "vision"])
        self.assertEqual(medlabel.route(cfg(mode="local"), "claude-code"), ["vision"])
        self.assertEqual(medlabel.route(cfg(features__med_label__enabled=False), "medgemma"), [])
        self.assertEqual(medlabel.route(cfg(features__med_label__local_provider=None), "medgemma"), ["local"])

    def test_extraction_only_body(self):
        caller, calls = fake()
        code, body, meta = medlabel.med_label(CFG, LP, png(), engine="medgemma", caller=caller, key=KEY, **CTX, user=USER)
        self.assertEqual((code, calls, body["legible"], body["reason"], body["engine"]), (200, ["vision"], True, None, "medgemma"))
        self.assertTrue(body["extractOnly"])
        self.assertFalse([k for k in json.dumps(body).lower().split('"') if k in ("match", "matches", "result")])
        self.assertEqual(body["label"]["patient_identifier"], MRN)
        self.assertEqual((body["local"], body["contract"]), (True, "med-label.v1"))

    def test_failures_become_legible_false(self):
        for exc, reason in ((assistant.ProviderError("timeout"), "timeout"),
                            (assistant.ProviderError("unavailable"), "unavailable"),
                            (assistant.ProviderError("invalid_json"), "invalid_json")):
            caller, calls = fake(exc=exc)
            code, body, meta = medlabel.med_label(CFG, LP, png(), engine="claude-code", caller=caller, key=KEY, **CTX)
            self.assertEqual((code, body["legible"], body["reason"], calls), (200, False, reason, ["cloud", "vision"]))
            self.assertEqual(set(body["label"].values()), {None})
        caller, _ = fake(answer=good(strength_unit="spoons"))
        body = medlabel.med_label(CFG, LP, png(), engine="medgemma", caller=caller, key=KEY, **CTX, user=USER)[1]
        self.assertEqual((body["legible"], body["reason"], body["label"]["drug_name"]), (False, "invalid_schema", None))

    def test_model_illegible_and_no_name(self):
        caller, _ = fake(answer=good(legible=False))
        body = medlabel.med_label(CFG, LP, png(), engine="medgemma", caller=caller, key=KEY, **CTX, user=USER)[1]
        self.assertEqual((body["legible"], body["reason"], body["label"]["patient_name"]), (False, "model_illegible", None))
        caller, _ = fake(answer=good(drug_name=None))
        body = medlabel.med_label(CFG, LP, png(), engine="medgemma", caller=caller, key=KEY, **CTX, user=USER)[1]
        self.assertEqual((body["legible"], body["reason"]), (False, "no_drug_name"))

    def test_bad_image_and_off(self):
        caller, calls = fake()
        self.assertEqual(medlabel.med_label(CFG, LP, b"nope", caller=caller, key=KEY, **CTX)[:2], (400, {"error": "invalid_image"}))
        self.assertEqual(medlabel.med_label(CFG, LP, jpeg_header(), caller=caller, key=KEY, **CTX)[:2],
                         (400, {"error": "invalid_image"}))  # header passes, the decoder does not
        self.assertEqual(medlabel.med_label(cfg(features__med_label__enabled=False), LP, png(), caller=caller, key=KEY, **CTX)[0], 503)
        self.assertEqual(medlabel.med_label(cfg(mode="off"), LP, png(), caller=caller, key=KEY, **CTX)[0], 503)
        code, body, meta = medlabel.med_label(CFG, LP, png(), caller=caller, key=None, **CTX)  # no K: feature off
        self.assertEqual((code, body, meta["reason"]), (503, {"error": "med_label_off"}, "no_key"))
        self.assertEqual(medlabel.med_label(CFG, LP, png(), caller=caller, key=b"", **CTX)[0], 503)
        self.assertEqual(calls, [])


class Providers(unittest.TestCase):
    def setUp(self):
        self.srv, self.url = serve(_Ollama)
        self.dir = tempfile.mkdtemp()
        self.bin = os.path.join(self.dir, "claude")
        with open(self.bin, "w") as fh:
            fh.write(CANNED_CLAUDE)
        os.chmod(self.bin, 0o755)
        with open(os.path.join(self.dir, "raw.json"), "w") as fh:
            json.dump(GOOD, fh)
        self.c = cfg(providers__vision__endpoint=self.url, providers__cloud__command=self.bin)

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        shutil.rmtree(self.dir)

    def test_ollama_gets_image_schema_temperature_0(self):
        import base64
        body = medlabel.med_label(self.c, LP, png(), engine="medgemma", key=KEY, **CTX)[1]
        self.assertEqual((body["legible"], body["model"]), (True, CFG["providers"]["vision"]["model"]))
        req = _Ollama.last
        self.assertEqual(req["format"], medlabel.llm_schema())
        self.assertEqual(req["options"]["temperature"], 0)
        self.assertEqual(req["messages"][0]["content"], LP["system"])
        [sent] = req["messages"][1]["images"]
        sent = base64.b64decode(sent)
        self.assertNotEqual(sent, png())  # the model gets the RE-ENCODED photo (SEC-1556), never the caller's bytes
        self.assertEqual(sent[:3], b"\xff\xd8\xff")
        self.assertEqual(decoded(sent).size, (200, 100))

    def test_claude_image_on_stdin_only(self):
        import base64
        body = medlabel.med_label(self.c, LP, jpeg(), "image/jpeg", engine="claude-code", key=KEY, **CTX)[1]
        self.assertEqual((body["legible"], body["engine"], body["model"], body["local"]), (True, "claude-code", "claude-test", False))
        b64 = base64.b64encode(medlabel.reencode(jpeg(), "image/jpeg")[0]).decode()
        with open(os.path.join(self.dir, "args")) as fh:
            args = fh.read().split("\n")
        self.assertNotIn(b64, "\n".join(args))  # never on the command line (visible in ps)
        self.assertEqual(args[args.index("--tools") + 1], "")
        self.assertEqual(args[args.index("--input-format") + 1], "stream-json")
        self.assertIn("--no-session-persistence", args)
        self.assertEqual(json.loads(args[args.index("--json-schema") + 1]), medlabel.llm_schema())
        with open(os.path.join(self.dir, "stdin")) as fh:
            msg = json.loads(fh.read())
        self.assertEqual(msg["message"]["content"][0]["source"], {"type": "base64", "media_type": "image/jpeg", "data": b64})

    def test_medgemma_down_never_falls_to_cloud(self):
        c = cfg(providers__vision__endpoint="http://127.0.0.1:9", providers__cloud__command=self.bin)
        code, body, meta = medlabel.med_label(c, LP, png(), engine="medgemma", key=KEY, **CTX)
        self.assertEqual((body["legible"], body["reason"], meta["fallbacks"]), (False, "unavailable", ["vision:unavailable"]))
        self.assertFalse(os.path.exists(os.path.join(self.dir, "args")))


class Http(unittest.TestCase):
    PERSONAS = {"JSESSIONID=nurse": {"uuid": USER, "privileges": [{"display": PRIV[0]}], "roles": []},
                "JSESSIONID=clerk": {"privileges": [{"display": "Get Patients"}], "roles": []},
                "JSESSIONID=dev": {"privileges": [], "roles": [{"display": "System Developer"}]}}

    def setUp(self):
        def opener(cookie):
            u = self.PERSONAS.get(cookie)
            return {"authenticated": True, "user": u} if u else {"authenticated": False}
        self.quiet = unittest.mock.patch.object(sys, "stdout", io.StringIO())  # the gateway's redacted access log
        self.quiet.start()
        self.srv_o, self.url_o = serve(_Ollama)
        _Ollama.answer = json.dumps(GOOD)
        self.dir = tempfile.mkdtemp()
        c = cfg(providers__vision__endpoint=self.url_o)
        store = engine.Store(c, os.path.join(self.dir, "s.json"))
        store.set("medgemma")
        health = engine.Health(c, assistant._provider, opener=lambda u: {"models": []}, runner=lambda cmd: None)
        self.srv, self.url = serve(server.make_handler(c, PROMPT, server.SessionChecker(c, opener=opener), store=store,
                                                       health=health, label_key=getattr(self, "KEY", KEY)))

    def tearDown(self):
        for s in (self.srv, self.srv_o):
            s.shutdown()
            s.server_close()
        shutil.rmtree(self.dir)
        self.quiet.stop()

    def post(self, data, ctype="image/png", cookie="JSESSIONID=nurse", query=QUERY):
        req = urllib.request.Request(self.url + "/v1/med-label" + query, data=data, method="POST",
                                     headers={"Content-Type": ctype, "Cookie": cookie})
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def test_auth_and_privilege(self):
        self.assertEqual(self.post(png(), cookie="JSESSIONID=bad")[0], 401)
        self.assertEqual(self.post(png(), cookie="")[0], 401)
        self.assertEqual(self.post(png(), cookie="JSESSIONID=clerk"), (403, {"error": "forbidden"}))
        self.assertEqual(self.post(png(), cookie="JSESSIONID=dev")[0], 200)
        code, body = self.post(png())
        self.assertEqual((code, body["legible"], body["label"]["drug_name"]), (200, True, "hydrOXYzine HCl"))
        p = medlabel.verify(KEY, body["token"])  # the token carries the SESSION user's uuid, not a client value
        self.assertEqual((p["user"], p["img"], p["label"]), (USER, hashlib.sha256(png()).hexdigest(), body["label"]))
        self.assertEqual((p["v"], p["order"], p["patient"]), (2, ORDER, PATIENT))  # the dose context from the query

    def test_dose_context_required(self):
        """SEC-1563: ?order=<uuid>&patient=<uuid>, both, once each, uuid-shaped; else 400 invalid_context (no model call)."""
        bad = ("", "?", f"?order={ORDER}", f"?patient={PATIENT}", f"?order=&patient={PATIENT}",
               f"?order=42&patient={PATIENT}", f"?order={ORDER}&patient=Testa%20Kumari",
               f"?order={ORDER}&patient={PATIENT}&patient={USER}", f"?order={ORDER}&patient={PATIENT}&engine=x",
               f"?order={ORDER}x&patient={PATIENT}", f"?order={ORDER[:-1]}&patient={PATIENT}",
               f"?order={{{ORDER}}}&patient={PATIENT}", f"?order={ORDER}%0A&patient={PATIENT}",
               f"?order={ORDER.replace('-', '')}&patient={PATIENT}", f"?order={ORDER};patient={PATIENT}")
        _Ollama.last = None
        for q in bad:
            self.assertEqual(self.post(png(), query=q), (400, {"error": "invalid_context"}), q)
        self.assertIsNone(_Ollama.last)  # refused before the body is read or any model is called
        self.assertEqual(self.post(png(), cookie="JSESSIONID=clerk", query="")[0], 403)  # privilege first
        self.assertEqual(self.post(png(), cookie="", query="")[0], 401)
        code, body = self.post(png(), query=f"?patient={PATIENT}&order={ORDER.upper()}")  # order of keys free
        self.assertEqual(code, 200)
        self.assertEqual(medlabel.verify(KEY, body["token"])["order"], ORDER.upper())  # bound as sent, never rewritten

    def test_content_types_and_size(self):
        import base64
        self.assertEqual(self.post(png(), "text/plain")[0], 415)
        self.assertEqual(self.post(png(), "multipart/form-data; boundary=x")[0], 415)  # CORS-simple type: refused
        self.assertEqual(self.post(png(), "image/jpeg"), (400, {"error": "invalid_image"}))  # declared != magic
        big = png(pad=CFG["features"]["med_label"]["max_bytes"])
        self.assertEqual(self.post(big)[0], 413)
        js = json.dumps({"image": base64.b64encode(png()).decode()}).encode()
        self.assertEqual(self.post(js, "application/json")[0], 200)
        js = json.dumps({"image": base64.b64encode(big).decode()}).encode()
        self.assertEqual(self.post(js, "application/json")[0], 413)

    def test_status_flag_per_user(self):
        def flag(cookie):
            req = urllib.request.Request(self.url + "/v1/status", headers={"Cookie": cookie})
            with urllib.request.urlopen(req) as r:
                return json.loads(r.read())["features"]["medLabel"]
        self.assertEqual((flag("JSESSIONID=nurse"), flag("JSESSIONID=clerk"), flag("JSESSIONID=dev")), (True, False, True))


class Reencode(unittest.TestCase):
    """SEC-1556: decode, check the real size, strip every metadata block, re-encode."""

    def test_exif_gps_stripped_and_orientation_applied(self):
        ex = PILImage.Exif()
        ex[0x010F] = "SecretPhoneMaker"   # Make
        ex[0x0112] = 6                    # Orientation: rotate 90 CW
        ex[0x8825] = {2: (12.0, 58.0, 0.0)}  # GPS IFD
        src = jpeg(320, 240, exif=ex.tobytes())
        self.assertIn(b"SecretPhoneMaker", src)
        out, w, h = medlabel.reencode(src + b"TRAILING-POLYGLOT", "image/jpeg")
        self.assertNotIn(b"Exif", out)
        self.assertNotIn(b"SecretPhoneMaker", out)
        self.assertNotIn(b"TRAILING", out)
        self.assertEqual((w, h), (240, 320))  # EXIF orientation applied before the tag was dropped
        im = decoded(out)
        self.assertEqual((im.format, im.mode, im.size, dict(im.getexif())), ("JPEG", "RGB", (240, 320), {}))
        self.assertNotIn("icc_profile", im.info)

    def test_png_alpha_text_chunks_to_plain_jpeg(self):
        from PIL import PngImagePlugin
        meta = PngImagePlugin.PngInfo()
        meta.add_text("Comment", "AMRS-100231 Testa Kumari")
        b = io.BytesIO()
        PILImage.new("RGBA", (100, 80), (0, 0, 0, 0)).save(b, "PNG", pnginfo=meta)
        out, w, h = medlabel.reencode(b.getvalue(), "image/png")
        self.assertNotIn(b"AMRS", out)
        im = decoded(out)
        self.assertEqual((im.format, im.mode, (w, h)), ("JPEG", "RGB", (100, 80)))
        self.assertEqual(im.getpixel((5, 5)), (255, 255, 255))  # transparent -> white, not black

    def test_corrupt_and_lying_headers(self):
        for data, mime in ((jpeg_header(), "image/jpeg"), (png()[:60], "image/png"), (png()[:-20] + b"\0" * 20, "image/png")):
            with self.assertRaises(medlabel.Invalid) as e:
                medlabel.reencode(data, mime)
            self.assertEqual(str(e.exception), "invalid_image")
        with self.assertRaises(medlabel.Invalid):  # PNG bytes declared as JPEG: Pillow is told the format
            medlabel.reencode(png(), "image/jpeg")

    def test_decompression_bomb_guard(self):
        medlabel.reencode(png(200, 100), "image/png")
        self.assertEqual(PILImage.MAX_IMAGE_PIXELS, medlabel.MAX_SIDE * medlabel.MAX_SIDE)
        # Pillow's own guard fires at open() (before any pixel is decoded): 400 x 140 = 56000 px > 2 x 150^2
        with unittest.mock.patch.object(medlabel, "MAX_SIDE", 150):
            with unittest.mock.patch.object(medlabel, "MIN_SIDE", 1):
                with self.assertRaises(medlabel.Invalid) as e:
                    medlabel.reencode(png(400, 140), "image/png")
        self.assertEqual(str(e.exception), "image_dimensions")
        medlabel.reencode(png(200, 100), "image/png")  # limit restored on the next call


class Token(unittest.TestCase):
    """SEC-1553: token = b64url(canonical payload) "." b64url(HMAC-SHA256(K, payload)) (TASK-0075 spec)."""

    def body(self, **kw):
        caller, _ = fake(**kw)
        code, body, meta = medlabel.med_label(CFG, LP, png(), engine="medgemma", caller=caller, key=KEY, **CTX, user=USER)
        self.assertEqual(code, 200)
        return body, meta

    def test_payload_signed_and_verifiable(self):
        body, meta = self.body()
        tok = body["token"]
        p64, mac64 = tok.split(".")
        self.assertNotIn("=", tok)  # base64url without padding
        raw = base64.urlsafe_b64decode(p64 + "=" * (-len(p64) % 4))
        import hmac as _h
        self.assertEqual(base64.urlsafe_b64decode(mac64 + "=" * (-len(mac64) % 4)),
                         _h.new(KEY, raw, hashlib.sha256).digest())
        p = json.loads(raw)
        self.assertEqual(raw, json.dumps(p, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode())
        self.assertEqual(set(p), {"v", "label", "legible", "engine", "model", "user", "order", "patient", "iat",
                                  "nonce", "img"})
        self.assertEqual((p["v"], p["label"], p["legible"], p["engine"], p["model"], p["user"], p["order"], p["patient"]),
                         (2, body["label"], True, "medgemma", "m-vision", USER, ORDER, PATIENT))
        self.assertEqual(p["img"], hashlib.sha256(png()).hexdigest())
        self.assertRegex(p["nonce"], r"^[0-9a-f]{32}$")
        self.assertLessEqual(abs(p["iat"] - __import__("time").time()), 5)
        self.assertEqual(medlabel.verify(KEY, tok), p)
        self.assertNotIn("token", meta)

    def test_tamper_wrong_key_and_replayable_fields_fail(self):
        tok = self.body()[0]["token"]
        p64, mac64 = tok.split(".")
        p = json.loads(base64.urlsafe_b64decode(p64 + "=" * (-len(p64) % 4)))
        for change in ({"label": {**p["label"], "drug_name": "hydrALAZINE HCl"}}, {"user": "someone-else"},
                       {"iat": p["iat"] + 3600}, {"legible": False}, {"model": "x"}, {"engine": "claude-code"},
                       {"order": "0d7e0075-5a1e-4b0b-9d3e-00000000a002"},  # same token, another dose (SEC-1563)
                       {"patient": "9a7c0075-3f2b-4c1d-8e5f-00000000b002"},  # same token, another patient
                       {"order": PATIENT, "patient": ORDER}, {"v": 1}):
            forged = medlabel._b64u(medlabel.canonical({**p, **change})) + "." + mac64
            self.assertIsNone(medlabel.verify(KEY, forged), change)
        self.assertIsNone(medlabel.verify(os.urandom(32), tok))
        for junk in ("", ".", tok + "x", p64, "a.b.c", None, tok.replace(".", "")):
            self.assertIsNone(medlabel.verify(KEY, junk), junk)
        # a token signed by another key over the same payload is not accepted either
        other = medlabel.sign(os.urandom(32), p["label"], True, "medgemma", "m", USER, png(), ORDER, PATIENT)
        self.assertIsNone(medlabel.verify(KEY, other))

    def test_v2_only_and_context_shape(self):
        """verify() accepts v2 with uuid-shaped order + patient only; sign() refuses to bind anything else."""
        def mint(payload):
            body = medlabel.canonical(payload)
            return medlabel._b64u(body) + "." + medlabel._b64u(__import__("hmac").new(KEY, body, hashlib.sha256).digest())
        p = medlabel.verify(KEY, self.body()[0]["token"])
        v1 = {k: v for k, v in p.items() if k not in ("order", "patient")}
        self.assertIsNone(medlabel.verify(KEY, mint({**v1, "v": 1})))  # a correctly signed v1 token: refused
        self.assertIsNone(medlabel.verify(KEY, mint({**v1, "v": 2})))  # v2 without the context: refused
        self.assertIsNone(medlabel.verify(KEY, mint({**p, "order": None})))
        self.assertIsNone(medlabel.verify(KEY, mint({**p, "patient": "AMRS-100231"})))
        self.assertEqual(medlabel.verify(KEY, mint(p)), p)
        for o, pt in ((None, PATIENT), (ORDER, None), ("x", PATIENT), (ORDER, 7)):
            with self.assertRaises(medlabel.Invalid):
                medlabel.sign(KEY, {}, False, "medgemma", "m", USER, b"x", o, pt)

    def test_pipeline_requires_context(self):
        caller, calls = fake()
        for ctx in ({}, {"order": ORDER}, {"patient": PATIENT}, {"order": "x", "patient": PATIENT}):
            code, body, meta = medlabel.med_label(CFG, LP, png(), engine="medgemma", caller=caller, key=KEY, user=USER,
                                                  **ctx)
            self.assertEqual((code, body, meta["reason"]), (400, {"error": "invalid_context"}, "invalid_context"))
        self.assertEqual(calls, [])

    def test_parse_context(self):
        self.assertEqual(medlabel.parse_context(QUERY[1:]), (ORDER, PATIENT))
        self.assertEqual(medlabel.parse_context(f"patient={PATIENT}&order={ORDER}"), (ORDER, PATIENT))
        for q in (None, "", "order", "order=&patient=", f"order={ORDER}&patient={PATIENT}&x=1",
                  f"order={ORDER}&order={ORDER}&patient={PATIENT}", "&".join(["a=1"] * 50)):
            with self.assertRaises(medlabel.Invalid, msg=q):
                medlabel.parse_context(q)

    def test_module_fixture_in_sync(self):
        """harness/evals/med-label/fixtures/token-v2.json (public TEST key; the MAR module's verifier tests) still
        verifies with this code, and its tampered / v1 cases still fail. Skipped where the harness is not mounted."""
        path = os.path.join(os.path.dirname(__file__), "..", "..", "..", "harness", "evals", "med-label", "fixtures",
                            "token-v2.json")
        if not os.path.exists(path):
            self.skipTest("harness not present")
        with open(path, encoding="utf-8") as fh:
            fx = json.load(fh)
        k = bytes.fromhex(fx["test_key_hex"])
        self.assertNotEqual(k, KEY)
        self.assertEqual(medlabel.verify(k, fx["valid"]["token"]), fx["valid"]["payload"])
        self.assertEqual((fx["valid"]["payload"]["order"], fx["valid"]["payload"]["patient"]),
                         (fx["context"]["order"], fx["context"]["patient"]))
        for c in fx["cases"]:
            ok = medlabel.verify(k, c["token"])
            self.assertEqual(ok is not None, c["expect"].endswith("LABEL_TOKEN_CONTEXT"), c["name"])

    def test_nonce_unique_and_unicode_canonical(self):
        a, b = self.body()[0]["token"], self.body()[0]["token"]
        self.assertNotEqual(medlabel.verify(KEY, a)["nonce"], medlabel.verify(KEY, b)["nonce"])
        t = medlabel.sign(KEY, {"drug_name": "Paracétamol µ"}, True, "medgemma", "m", USER, b"x", ORDER, PATIENT, now=1,
                          nonce="0" * 32)
        raw = base64.urlsafe_b64decode(t.split(".")[0] + "==")
        self.assertIn("Paracétamol µ".encode("utf-8"), raw)  # UTF-8, not \\u escapes
        self.assertEqual(medlabel.verify(KEY, t)["iat"], 1)

    def test_legible_false_also_signed(self):
        body, _ = self.body(answer=good(legible=False))
        p = medlabel.verify(KEY, body["token"])
        self.assertEqual((p["legible"], set(p["label"].values())), (False, {None}))

    def test_key_file(self):
        d = tempfile.mkdtemp()
        try:
            c = cfg(_base=d, features__med_label__token_key_file="k.key")
            self.assertIsNone(medlabel.load_key(c))  # missing
            path = os.path.join(d, "k.key")
            with open(path, "wb") as fh:
                fh.write(b"short")
            self.assertIsNone(medlabel.load_key(c))  # < 32 bytes
            with open(path, "wb") as fh:
                fh.write(KEY)
            self.assertEqual(medlabel.load_key(c), KEY)
            with unittest.mock.patch.dict(os.environ, {"AI_GATEWAY_MED_LABEL_KEY_FILE": "/nonexistent/k"}):
                self.assertIsNone(medlabel.load_key(c))
            self.assertTrue(medlabel.key_path(CFG).endswith(os.path.join("data", "secrets", "med-label-hmac.key")))
        finally:
            shutil.rmtree(d)


class NoKey(unittest.TestCase):
    """Without K the feature is off: 503 med_label_off and features.medLabel false, even for a permitted user."""
    PERSONAS = Http.PERSONAS
    KEY = b""

    def setUp(self):
        Http.setUp(self)

    def tearDown(self):
        Http.tearDown(self)

    def test_off(self):
        self.assertEqual(Http.post(self, png()), (503, {"error": "med_label_off"}))
        req = urllib.request.Request(self.url + "/v1/status", headers={"Cookie": "JSESSIONID=nurse"})
        with urllib.request.urlopen(req) as r:
            self.assertFalse(json.loads(r.read())["features"]["medLabel"])


class NoImageAtRest(unittest.TestCase):
    """The label photo (PHI on pharmacy labels) is never written to disk and never logged (TASK-0075 §2, SEC-1542)."""
    PERSONAS = Http.PERSONAS

    def setUp(self):
        Http.setUp(self)

    def tearDown(self):
        Http.tearDown(self)

    def test_no_file_write_and_redacted_log(self):
        img = png(300, 120)
        writes = []
        real_open, real_os_open = builtins.open, os.open

        def guard_open(f, mode="r", *a, **k):
            if any(m in str(mode) for m in "wax+"):
                writes.append(str(f))
            return real_open(f, mode, *a, **k)

        def guard_os_open(path, flags, *a, **k):
            if flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT):
                writes.append(str(path))
            return real_os_open(path, flags, *a, **k)
        out = io.StringIO()
        with unittest.mock.patch("builtins.open", guard_open), unittest.mock.patch("os.open", guard_os_open), \
                unittest.mock.patch("tempfile.mkstemp", side_effect=AssertionError("temp file")), \
                unittest.mock.patch("tempfile.NamedTemporaryFile", side_effect=AssertionError("temp file")), \
                unittest.mock.patch.object(sys, "stdout", out):
            code, body = Http.post(self, img)
        self.assertEqual(code, 200, body)
        self.assertEqual(body["label"]["patient_name"], NAME)
        self.assertEqual(writes, [])
        logged = out.getvalue()
        line = json.loads(logged.strip().splitlines()[-1])
        self.assertEqual(line["event"], "med_label")
        import base64
        for secret in (NAME, MRN, "hydrOXYzine", base64.b64encode(img).decode()[:40], "IHDR", body["token"],
                       body["token"].split(".")[1], KEY.hex(), base64.b64encode(KEY).decode()):
            self.assertNotIn(secret, logged)
        allowed = {"ts", "event", "engine", "status", "feature", "prompt", "provider", "model", "bytes", "mime",
                   "width", "height", "legible", "fields", "fallbacks", "reason", "cost_usd", "latency_ms"}
        self.assertLessEqual(set(line), allowed)

    def test_source_has_no_write_or_log_path_for_the_image(self):
        here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        with open(os.path.join(here, "app", "medlabel.py"), encoding="utf-8") as fh:
            src = fh.read()
        for pat in (r"(?<!Image\.)\bopen\(", r"\.write\(", r"mkstemp|NamedTemporaryFile|SpooledTemporaryFile", r"\blog\(",
                    r"\bprint\(", r"logging", r"write_bytes|write_text"):
            self.assertIsNone(re.search(pat, src), pat)
        # Pillow only ever reads / writes in-memory buffers
        self.assertEqual(re.findall(r"Image\.open\(([^,]*)", src), ["io.BytesIO(data)"])
        self.assertEqual(re.findall(r"\.save\((\w+)", src), ["out"])
        self.assertIn("out = io.BytesIO()", src)
        with open(os.path.join(here, "app", "server.py"), encoding="utf-8") as fh:
            srv = fh.read()
        block = srv[srv.index("def _med_label"):srv.index("return Handler")]
        logs = re.findall(r"log\((.*)\)", block)
        self.assertEqual(logs, ['event="med_label", engine=store.get(), status=code, **meta'])
        self.assertNotRegex(block, r"open\(|\.write\(")


if __name__ == "__main__":
    unittest.main()
