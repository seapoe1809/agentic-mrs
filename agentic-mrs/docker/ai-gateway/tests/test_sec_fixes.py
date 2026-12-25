# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""SEC-REVIEW-2026-12-24 follow-up (TASK-0077): SEC-1598 (cloud gate fails closed; a "local" provider with an off-host
endpoint is refused), SEC-0122 (session revocation honoured: short clamped cache, fresh checks on sensitive calls,
eviction on a refused check) and SEC-1781 (GET /v1/authz/<name> for nginx auth_request, no body read). SYNTHETIC
documents and fake sessions only."""
import copy
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
import unittest.mock
import urllib.error
import urllib.request

from app import assistant, credextract as ce, engine, server
from tests.test_credential_extract import CP, CFG, PRIV, PROMPT, _Ollama, _serve, fake, jpeg, png, GOOD


def cfg_with(**providers):
    c = copy.deepcopy(CFG)
    for name, p in providers.items():
        c["providers"][name] = p
    return c


class CloudGateFailsClosed(unittest.TestCase):
    """SEC-1598: the dev flag counts only with AGENTICMRS_ENV explicitly dev | development."""

    def env(self, value):
        e = {k: v for k, v in os.environ.items() if k != "AGENTICMRS_ENV"}
        if value is not None:
            e["AGENTICMRS_ENV"] = value
        return unittest.mock.patch.dict(os.environ, e, clear=True)

    def test_unset_or_unknown_env_refuses_even_with_the_dev_flag(self):
        self.assertIs(CFG["features"]["credential_extract"]["allow_cloud_for_staff_pii"], True)
        for v in (None, "", "prod", "Production", "staging", "DEV ", "test"):
            with self.env(v):
                self.assertFalse(ce.cloud_allowed(CFG), repr(v))
                caller, calls = fake()
                code, body, meta = ce.extract(CFG, CP, jpeg(), "image/jpeg", caller=caller, providers=["cloud"])
                self.assertEqual(calls, [], repr(v))   # nothing sent anywhere
                self.assertEqual((code, body["readable"], body["reason"]), (200, False, "cloud_not_allowed"))
                self.assertIn("cloud:cloud_not_allowed", meta["fallbacks"])

    def test_explicit_dev_env_allows(self):
        for v in ("dev", "development"):
            with self.env(v):
                self.assertTrue(ce.cloud_allowed(CFG), v)

    def test_missing_or_invalid_section_refuses(self):
        with self.env("dev"):
            for bad in (None, [], "yes", {"allow_cloud_for_staff_pii": "true"}, {"allow_cloud_for_staff_pii": 1}, {}):
                c = copy.deepcopy(CFG)
                if bad is None:
                    del c["features"]["credential_extract"]
                else:
                    c["features"]["credential_extract"] = bad
                self.assertFalse(ce.cloud_allowed(c), repr(bad))

    def test_production_needs_its_own_key(self):
        with self.env("production"):
            self.assertFalse(ce.cloud_allowed(CFG))
            c = copy.deepcopy(CFG)
            c["features"]["credential_extract"]["production_allow_cloud_for_staff_pii"] = True
            self.assertTrue(ce.cloud_allowed(c))

    def test_dev_runner_sets_dev(self):
        here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        with open(os.path.join(here, "host.sh"), encoding="utf-8") as fh:
            self.assertIn('AGENTICMRS_ENV="${AGENTICMRS_ENV:-dev}"', fh.read())

    def test_image_has_no_dev_env(self):
        here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        with open(os.path.join(here, "Dockerfile"), encoding="utf-8") as fh:
            self.assertNotIn("AGENTICMRS_ENV", fh.read())   # the container image = no cloud for staff documents


class LocalEndpointOnHost(unittest.TestCase):
    """SEC-1598: a provider labelled local whose endpoint is not loopback / a listed docker-internal name is refused."""

    def test_on_host_endpoints(self):
        for url in ("http://127.0.0.1:11434", "http://127.9.8.7:1", "http://localhost:11434", "http://LOCALHOST.:1",
                    "http://[::1]:11434", "http://[::ffff:127.0.0.1]:11434", "https://127.0.0.1",
                    "http://host.docker.internal:11434", "http://Host.Docker.Internal:11434"):
            self.assertTrue(ce.endpoint_on_host(CFG, url), url)

    def test_off_host_or_malformed_endpoints(self):
        for url in ("http://10.0.0.5:11434", "http://192.168.1.20:11434", "http://172.17.0.1:11434",
                    "http://ollama.example.com:11434", "http://ollama:11434", "http://127.0.0.1@example.com:11434",
                    "http://127.1:11434", "http://2130706433/", "ftp://127.0.0.1/", "127.0.0.1:11434",
                    "http://127.0.0.1:99999", "http://", "", None, 11434, "http://0.0.0.0:11434",
                    "http://[::]:11434", "http://localhost.evil.example/"):
            self.assertFalse(ce.endpoint_on_host(CFG, url), url)

    def test_listed_names_come_from_config_only(self):
        c = copy.deepcopy(CFG)
        c["features"]["credential_extract"]["local_endpoint_hosts"] = ["ollama"]
        self.assertTrue(ce.endpoint_on_host(c, "http://ollama:11434"))
        self.assertFalse(ce.endpoint_on_host(c, "http://host.docker.internal:11434"))
        for bad in (None, "host.docker.internal", [None, 3]):
            c["features"]["credential_extract"]["local_endpoint_hosts"] = bad
            self.assertFalse(ce.endpoint_on_host(c, "http://host.docker.internal:11434"), repr(bad))
        self.assertTrue(ce.endpoint_on_host(c, "http://127.0.0.1:11434"))   # loopback needs no list

    def test_off_host_local_provider_is_refused_and_never_called(self):
        c = cfg_with(vision={"endpoint": "http://10.1.2.3:11434", "model": "m", "api": "ollama"},
                     spare={"endpoint": "http://127.0.0.1:11434", "model": "m", "api": "ollama"},
                     blank={"model": "m", "api": "ollama"})
        caller, calls = fake()
        code, body, meta = ce.extract(c, CP, jpeg(), "image/jpeg", caller=caller,
                                      providers=["vision", "blank", "spare"])
        self.assertEqual([x["name"] for x in calls], ["spare"])
        self.assertEqual((code, body["readable"], body["provider"]), (200, True, "spare"))
        self.assertIn("vision:endpoint_off_host", meta["fallbacks"])
        self.assertIn("blank:endpoint_off_host", meta["fallbacks"])

    def test_all_refused_reason(self):
        c = cfg_with(vision={"endpoint": "http://lan-box:11434", "model": "m", "api": "ollama"})
        caller, calls = fake()
        code, body, meta = ce.extract(c, CP, jpeg(), "image/jpeg", caller=caller, providers=["vision"])
        self.assertEqual((calls, body["readable"], body["reason"]), ([], False, "endpoint_off_host"))

    def test_engine_route_with_off_host_vision(self):
        with unittest.mock.patch.dict(os.environ, {"AGENTICMRS_ENV": "dev"}):
            c = cfg_with(vision={**CFG["providers"]["vision"], "endpoint": "http://203.0.113.9:11434"})
            caller, calls = fake()
            ce.extract(c, CP, jpeg(), "image/jpeg", engine="medgemma", caller=caller)
            self.assertEqual(calls, [])   # medgemma only, and medgemma points off-host: nothing sent

    def test_shipped_config_passes(self):
        for name in ("local", "vision"):
            self.assertIsNone(ce.refusal(CFG, name), name)


def _persona(uuid, privs=(), roles=()):
    return {"authenticated": True, "user": {"uuid": uuid, "privileges": [{"display": p} for p in privs],
                                            "roles": [{"display": r} for r in roles]}}


class SessionRevocation(unittest.TestCase):
    """SEC-0122: a revoked / signed-out session stops working within seconds (read-only) or at once (sensitive)."""

    def make(self, cache_seconds=2):
        self.live = {"JSESSIONID=a": _persona("u-a", PRIV)}
        self.calls = []

        def opener(cookie):
            self.calls.append(cookie)
            if cookie not in self.live:
                raise urllib.error.HTTPError("http://x", 401, "revoked", {}, None)
            return self.live[cookie]
        c = copy.deepcopy(CFG)
        c["session"]["cache_seconds"] = cache_seconds
        return server.SessionChecker(c, opener=opener)

    def test_shipped_ttl_is_short(self):
        self.assertLessEqual(float(CFG["session"]["cache_seconds"]), server.MAX_CACHE_S)
        self.assertLessEqual(server.SessionChecker(CFG, opener=lambda c: {}).ttl, 5)

    def test_ttl_clamped(self):
        for v, want in ((30, 5.0), (3600, 5.0), (-1, 0.0), ("x", 0.0), (None, 0.0), (1.5, 1.5)):
            self.assertEqual(self.make(v).ttl, want, v)

    def test_fresh_check_sees_revocation_at_once(self):
        chk = self.make(5)
        self.assertIsNotNone(chk.check("JSESSIONID=a"))
        del self.live["JSESSIONID=a"]                         # backend revoked the session (SessionRevokeFilter 401)
        self.assertIsNotNone(chk.check("JSESSIONID=a"))       # read-only call inside the short window: cached
        self.assertIsNone(chk.check("JSESSIONID=a", fresh=True))
        self.assertIsNone(chk.check("JSESSIONID=a"))          # entry evicted: cached calls refuse too
        self.assertEqual(len(self.calls), 3)

    def test_cache_expires(self):
        chk = self.make(2)
        t = [1000.0]
        with unittest.mock.patch.object(server.time, "monotonic", lambda: t[0]):
            self.assertIsNotNone(chk.check("JSESSIONID=a"))
            del self.live["JSESSIONID=a"]
            t[0] += 1.9
            self.assertIsNotNone(chk.check("JSESSIONID=a"))
            t[0] += 0.2
            self.assertIsNone(chk.check("JSESSIONID=a"))

    def test_authenticated_false_and_backend_down_evict(self):
        chk = self.make(5)
        self.assertIsNotNone(chk.check("JSESSIONID=a"))
        self.live["JSESSIONID=a"] = {"authenticated": False}
        self.assertIsNone(chk.check("JSESSIONID=a", fresh=True))
        self.live["JSESSIONID=a"] = _persona("u-a", PRIV)
        self.assertIsNotNone(chk.check("JSESSIONID=a"))
        chk.opener = lambda cookie: (_ for _ in ()).throw(OSError("down"))
        self.assertIsNone(chk.check("JSESSIONID=a", fresh=True))
        self.assertNotIn(__import__("hashlib").sha256(b"JSESSIONID=a").hexdigest(), chk.cache)

    def test_zero_ttl_never_caches(self):
        chk = self.make(0)
        chk.check("JSESSIONID=a")
        chk.check("JSESSIONID=a")
        self.assertEqual((len(self.calls), chk.cache), (2, {}))


class HttpFreshAndAuthz(unittest.TestCase):
    """Sensitive endpoints re-check the session (SEC-0122); /v1/authz/<name> answers nginx auth_request (SEC-1781)."""

    def setUp(self):
        self.live = {"JSESSIONID=admin": _persona("u-admin", PRIV + ["AgenticMRS: View Credentials"]),
                     "JSESSIONID=manager": _persona("u-mgr", PRIV),   # Manage without View: upload refused
                     "JSESSIONID=clerk": _persona("u-clerk", ["AgenticMRS: View Credentials"]),
                     "JSESSIONID=dev": _persona("u-dev", roles=["System Developer"])}
        self.calls = []

        def opener(cookie):
            self.calls.append(cookie)
            if cookie not in self.live:
                raise urllib.error.HTTPError("http://x", 401, "revoked", {}, None)
            return self.live[cookie]
        self.quiet = unittest.mock.patch.object(sys, "stdout", io.StringIO())
        self.quiet.start()
        self.srv_o, self.url_o = _serve(_Ollama)
        _Ollama.answer = json.dumps(GOOD)
        self.dir = tempfile.mkdtemp()
        c = copy.deepcopy(CFG)
        c["providers"]["vision"]["endpoint"] = self.url_o
        c["session"]["cache_seconds"] = 5
        store = engine.Store(c, os.path.join(self.dir, "s.json"))
        store.set("medgemma")
        health = engine.Health(c, assistant._provider, opener=lambda u: {"models": []}, runner=lambda cmd: None)
        self.srv, self.url = _serve(server.make_handler(c, PROMPT, server.SessionChecker(c, opener=opener), store=store,
                                                        health=health, label_key=b"k" * 32))

    def tearDown(self):
        for s in (self.srv, self.srv_o):
            s.shutdown()
            s.server_close()
        shutil.rmtree(self.dir)
        self.quiet.stop()

    def req(self, path, cookie, method="GET", data=None, ctype=None):
        h = {"Cookie": cookie}
        if ctype:
            h["Content-Type"] = ctype
        r = urllib.request.Request(self.url + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(r) as resp:
                return resp.status, resp.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()

    def test_authz_codes(self):
        cases = [("credential-extract", "JSESSIONID=admin", 204), ("credential-extract", "JSESSIONID=clerk", 403),
                 ("credential-extract", "JSESSIONID=dev", 204), ("credential-extract", "JSESSIONID=nobody", 401),
                 ("credential-extract", "", 401), ("credentialing-upload", "JSESSIONID=admin", 204),
                 ("credentialing-upload", "JSESSIONID=manager", 403), ("credentialing-upload", "JSESSIONID=clerk", 403),
                 ("credentialing-upload", "JSESSIONID=dev", 204), ("credentialing-upload", "JSESSIONID=nobody", 401),
                 ("other", "JSESSIONID=admin", 404), ("", "JSESSIONID=admin", 404)]
        for name, cookie, want in cases:
            code, body = self.req("/v1/authz/" + name, cookie)
            self.assertEqual(code, want, (name, cookie))
            if want == 204:
                self.assertEqual(body, b"")

    def test_authz_is_never_cached(self):
        self.assertEqual(self.req("/v1/authz/credentialing-upload", "JSESSIONID=admin")[0], 204)
        del self.live["JSESSIONID=admin"]
        self.assertEqual(self.req("/v1/authz/credentialing-upload", "JSESSIONID=admin")[0], 401)

    def test_upload_authz_fails_closed_without_list(self):
        c = copy.deepcopy(CFG)
        for bad in (None, [], "AgenticMRS: Manage Credentials"):
            c["features"]["credentialing_upload"] = {"privileges": bad}
            self.assertFalse(server.upload_may_use(c, {"privileges": frozenset(PRIV), "roles": frozenset()}), bad)
        del c["features"]["credentialing_upload"]
        self.assertFalse(server.upload_may_use(c, {"privileges": frozenset(PRIV), "roles": frozenset()}))
        self.assertTrue(server.upload_may_use(c, {"privileges": frozenset(), "roles": frozenset(["System Developer"])}))

    def test_upload_privileges_mirror_the_module(self):
        self.assertEqual(sorted(CFG["features"]["credentialing_upload"]["privileges"]),
                         ["AgenticMRS: Manage Credentials", "AgenticMRS: View Credentials"])

    def test_revoked_session_refused_at_once_on_sensitive_calls(self):
        # warm the cache with a read-only call, then revoke: the staff-document, label and settings calls re-check
        self.assertEqual(self.req("/v1/status", "JSESSIONID=admin")[0], 200)
        self.assertEqual(self.req("/v1/status", "JSESSIONID=dev")[0], 200)
        del self.live["JSESSIONID=admin"], self.live["JSESSIONID=dev"]
        self.assertEqual(self.req("/v1/credential-extract", "JSESSIONID=admin", "POST", png(), "image/png")[0], 401)
        self.assertEqual(self.req("/v1/med-label?order=x&patient=y", "JSESSIONID=admin", "POST", png(), "image/png")[0],
                         401)
        self.assertEqual(self.req("/v1/settings", "JSESSIONID=dev", "PUT", b'{"engine":"medgemma"}',
                                  "application/json")[0], 401)
        # and the refusal evicted the cached entry: read-only calls refuse too, without waiting for the TTL
        self.assertEqual(self.req("/v1/status", "JSESSIONID=admin")[0], 401)
        self.assertEqual(self.req("/v1/status", "JSESSIONID=dev")[0], 401)

    def test_live_session_still_works(self):
        code, body = self.req("/v1/credential-extract", "JSESSIONID=admin", "POST", png(), "image/png")
        self.assertEqual((code, json.loads(body)["readable"]), (200, True))


if __name__ == "__main__":
    unittest.main()
