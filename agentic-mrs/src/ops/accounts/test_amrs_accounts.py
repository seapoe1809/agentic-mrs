# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Unit tests for amrs_accounts.py with a mocked OpenMRS REST (no network, no server).

  python3 -I -m unittest discover -s src/ops/accounts -p 'test_*.py'      (make accounts-test)
Synthetic names only ("Zzacct Test").
"""
import io, json, os, shutil, stat, sys, tempfile, unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import amrs_accounts as A  # noqa: E402

PERSONAS = {"nurse": ["Organizational: Nurse"], "clerk": ["Organizational: Registration Clerk"],
            "admin": ["System Developer", "Organizational: System Administrator"],
            "pharmacist": ["Organizational: Pharmacist", "Inventory Dispensing"]}
ROLES = {
    "r-nurse": {"display": "Organizational: Nurse", "privileges": ["Get Patients", "Administer Medications"], "inh": ["r-notes"]},
    "r-notes": {"display": "Application: Writes Clinical Notes", "privileges": ["Add Encounters"], "inh": []},
    "r-clerk": {"display": "Organizational: Registration Clerk", "privileges": ["Add Patients"], "inh": []},
    "r-sysdev": {"display": "System Developer", "privileges": [], "inh": ["r-full"]},
    "r-full": {"display": "Privilege Level: Full", "privileges": ["Manage Roles"], "inh": []},
    "r-sysadmin": {"display": "Organizational: System Administrator", "privileges": ["Edit Users"], "inh": []},
    "r-pharm": {"display": "Organizational: Pharmacist", "privileges": ["Get Medication Dispense"], "inh": []},
    "r-invd": {"display": "Inventory Dispensing", "privileges": ["Get Users"], "inh": []},
    "r-wide": {"display": "Organizational: Wide Nurse", "privileges": [], "inh": ["r-high"]},
    "r-high": {"display": "Privilege Level: High", "privileges": ["Manage Providers"], "inh": []},
}
NURSE_PROV = "aaaaaaaa-0000-4000-8000-000000000001"
SUPERVISOR_PROP = A.SUPERVISOR_PROP
CREDS = ["--credential", "category=Nurse", "--credential", "license_number=ZZ-TEST-0001",
         "--credential", "license_authority=Zz Test Council", "--credential", "license_expiry=2030-12-31",
         "--credential", "credential_status=verified"]


class FakeRest:
    def __init__(self, operator="svc-accounts", op_roles=("Organizational: Account Administrator",), users=None,
                 providers=None, fail_on=None, revoke="ok", openwork=None):
        self.calls = []
        self.revoke = revoke  # "ok" | "missing" (episodes < 1.8.2: 404) | "error" (500)
        self.openwork = openwork  # a body (episodes >= 1.8.4) | "missing" (404) | "forbidden" (403) | None = "missing"
        self.operator, self.op_roles = operator, list(op_roles)
        self.users = users if users is not None else []
        self.providers = providers if providers is not None else []
        self.fail_on = fail_on
        self.n = 0

    def _uuid(self):
        self.n += 1
        return "bbbbbbbb-0000-4000-8000-%012d" % self.n

    def call(self, method, path, body=None, query=None):
        self.calls.append((method, path, body, dict(query or {})))
        if self.fail_on and self.fail_on == (method, path.split("/")[1]):
            raise A.ApiError(400, "boom")
        q = query or {}
        if path == "/session":
            if self.operator == "admin-sysid":  # stock admin: username NULL, systemId "admin"
                return {"authenticated": True, "user": {"uuid": "op-uuid", "username": None, "systemId": "admin",
                                                        "roles": [{"display": r} for r in self.op_roles]}}
            return {"authenticated": True, "user": {"uuid": "op-uuid", "username": self.operator,
                                                    "roles": [{"display": r} for r in self.op_roles]}}
        if method == "GET" and path == "/role":
            return self._page([{"uuid": u, "display": r["display"], "retired": False} for u, r in ROLES.items()], q)
        if method == "GET" and path.startswith("/role/"):
            r = ROLES[path.split("/")[2]]
            return {"uuid": path.split("/")[2], "display": r["display"], "privileges": [{"display": p} for p in r["privileges"]],
                    "inheritedRoles": [{"uuid": i, "display": ROLES[i]["display"]} for i in r["inh"]]}
        if method == "GET" and path == "/user":
            rows = self.users
            if "q" in q:
                rows = [u for u in rows if q["q"].lower() in (u.get("username") or "").lower()]
            if q.get("includeAll") != "true":
                rows = [u for u in rows if not u.get("retired")]
            return self._page(rows, q)
        if method == "GET" and path == "/provider":
            return self._page(self.providers, q)
        if method == "POST" and path.startswith("/agenticmrs/accounts/") and path.endswith("/revoke-sessions"):
            if self.revoke == "missing":
                raise A.ApiError(404, "not found")
            if self.revoke == "error":
                raise A.ApiError(500, "boom")
            return {"revoked": 1}
        if method == "GET" and path.startswith("/agenticmrs/accounts/") and path.endswith("/open-work"):
            if self.openwork in (None, "missing"):
                raise A.ApiError(404, "not found")
            if self.openwork == "forbidden":
                raise A.ApiError(403, "Privileges required: Edit Users")
            return self.openwork
        if method == "POST" and path in ("/person", "/user", "/provider"):
            return {"uuid": self._uuid()}
        if method in ("POST", "DELETE"):
            return {}
        raise AssertionError(f"unexpected {method} {path}")

    @staticmethod
    def _page(rows, q):
        s, n = int(q.get("startIndex", 0)), int(q.get("limit", 50))
        return {"results": rows[s:s + n]}

    def writes(self):
        return [(m, p) for m, p, _, _ in self.calls if m in ("POST", "DELETE")]


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.audit = os.path.join(self.tmp, "audit.jsonl")
        self.env = {"AMRS_ACCOUNTS_USER": "svc-accounts", "AMRS_ACCOUNTS_PASSWORD": "S3cret-Not-Printed!"}
        self._orig = A.load_personas
        A.load_personas = lambda kb_dir=None: dict(PERSONAS)

    def tearDown(self):
        A.load_personas = self._orig
        shutil.rmtree(self.tmp, ignore_errors=True)

    def read(self, path):
        with open(path) as f:
            return f.read()

    def run_tool(self, argv, rest, env=None):
        out, err = io.StringIO(), io.StringIO()
        old = sys.stderr
        sys.stderr = err
        try:
            code = A.main(["--audit-log", self.audit] + argv, rest_factory=lambda *a: rest,
                          env=self.env if env is None else env, out=out)
        finally:
            sys.stderr = old
        return code, out.getvalue(), err.getvalue()

    def audit_lines(self):
        if not os.path.exists(self.audit):
            return []
        with open(self.audit) as f:
            return [json.loads(x) for x in f if x.strip()]

    def add_argv(self, user="zzacct.test", persona="nurse", extra=()):
        return ["--approved-by", "Zz Approver", "--ticket", "HR-1", "add", "--username", user, "--given", "Zzacct",
                "--family", "Test", "--persona", persona,
                "--temp-password-file", os.path.join(self.tmp, user + ".json")] + CREDS + list(extra)


class TestAdd(Base):
    def test_add_creates_person_user_provider_with_one_persona_and_forced_change(self):
        rest = FakeRest()
        code, out, err = self.run_tool(self.add_argv(), rest)
        self.assertEqual(code, 0, out + err)
        self.assertEqual(rest.writes(), [("POST", "/person"), ("POST", "/provider"), ("POST", "/user")])
        prov = [c for c in rest.calls if c[1] == "/provider" and c[0] == "POST"][0][2]
        self.assertEqual(len(prov["attributes"]), 5)
        self.assertIn({"attributeType": "a9e1c005-0000-4000-8000-000000000006", "value": "2030-12-31"}, prov["attributes"])
        body = [c for c in rest.calls if c[1] == "/user" and c[0] == "POST"][0][2]
        self.assertEqual(body["roles"], ["r-nurse"])
        self.assertEqual(body["userProperties"][A.FORCE_PROP], "true")
        self.assertIn("approved-by=Zz Approver", body["userProperties"][A.APPROVAL_PROP])
        pwfile = os.path.join(self.tmp, "zzacct.test.json")
        self.assertEqual(stat.S_IMODE(os.stat(pwfile).st_mode), 0o600)
        with open(pwfile) as f:
            tp = json.load(f)["temporaryPassword"]
        self.assertEqual(body["password"], tp)
        self.assertNotIn(tp, out + err)
        raw = self.read(self.audit)
        self.assertNotIn(tp, raw)
        self.assertNotIn("S3cret-Not-Printed!", raw + out + err)
        rec = self.audit_lines()[-1]
        self.assertEqual((rec["action"], rec["result"], rec["approvedBy"], rec["operator"]),
                         ("add", "ok", "Zz Approver", "svc-accounts"))

    def test_pharmacist_persona_gets_only_its_primary_role(self):
        rest = FakeRest()
        code, out, err = self.run_tool(self.add_argv(persona="pharmacist"), rest)
        self.assertEqual(code, 0, out + err)
        body = [c for c in rest.calls if c[1] == "/user" and c[0] == "POST"][0][2]
        self.assertEqual(body["roles"], ["r-pharm"])  # not Inventory Dispensing (matching-only role)

    def test_refuses_admin_persona_without_flag(self):
        rest = FakeRest()
        code, out, err = self.run_tool(self.add_argv(persona="admin"), rest)
        self.assertEqual(code, 2)
        self.assertIn("admin-class", err)
        self.assertIn("Privilege Level: Full", err)  # System Developer inherits Full
        self.assertEqual(rest.writes(), [])
        self.assertEqual(self.audit_lines()[-1]["result"], "refused")

    def test_refuses_role_that_inherits_privilege_level_high(self):
        PERSONAS["wide"] = ["Organizational: Wide Nurse"]
        try:
            rest = FakeRest()
            code, _, err = self.run_tool(self.add_argv(persona="wide"), rest)
        finally:
            del PERSONAS["wide"]
        self.assertEqual(code, 2)
        self.assertIn("Privilege Level: High", err)
        self.assertEqual(rest.writes(), [])

    def test_admin_needs_flag_and_exact_phrase(self):
        rest = FakeRest()
        code, _, err = self.run_tool(self.add_argv(persona="admin", extra=["--allow-admin", "--confirm-admin", "yes"]), rest)
        self.assertEqual(code, 2)
        self.assertIn("not confirmed", err)
        rest = FakeRest()
        code, out, err = self.run_tool(self.add_argv(user="zzacct.admin", persona="admin",
                                                     extra=["--allow-admin", "--confirm-admin", "GRANT ADMIN zzacct.admin"]), rest)
        self.assertEqual(code, 0, out + err)
        self.assertIn("WARNING admin-class grant", out)
        self.assertTrue(self.audit_lines()[-1]["plan"]["adminGrant"])

    def test_refuses_existing_username_even_retired(self):
        rest = FakeRest(users=[{"uuid": "u1", "username": "zzacct.test", "retired": True}])
        code, _, err = self.run_tool(self.add_argv(), rest)
        self.assertEqual(code, 2)
        self.assertIn("never reused", err)
        self.assertEqual(rest.writes(), [])

    def test_requires_approver(self):
        argv = self.add_argv()[4:]  # drop --approved-by / --ticket
        code, _, err = self.run_tool(argv, FakeRest())
        self.assertEqual(code, 2)
        self.assertIn("--approved-by", err)

    def test_dry_run_writes_nothing(self):
        rest = FakeRest()
        code, out, _ = self.run_tool(["--dry-run"] + self.add_argv(), rest)
        self.assertEqual(code, 0)
        self.assertIn("[dry-run]", out)
        self.assertEqual(rest.writes(), [])
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "zzacct.test.json")))
        self.assertEqual(self.audit_lines()[-1]["result"], "planned")

    def test_failed_user_create_retires_provider_voids_person_never_purges(self):
        rest = FakeRest(fail_on=("POST", "user"))
        code, out, _ = self.run_tool(self.add_argv(), rest)
        self.assertEqual(code, 1)
        deletes = [c for c in rest.calls if c[0] == "DELETE"]
        self.assertEqual([c[1].split("/")[1] for c in deletes], ["provider", "person"])
        self.assertTrue(all("purge" not in c[3] for c in deletes))
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "zzacct.test.json")))
        self.assertEqual(self.audit_lines()[-1]["result"], "failed")

    def test_failed_provider_create_does_not_create_user(self):
        rest = FakeRest(fail_on=("POST", "provider"))
        code, _, _ = self.run_tool(self.add_argv(), rest)
        self.assertEqual(code, 1)
        self.assertNotIn(("POST", "/user"), rest.writes())

    def test_credentials_required_and_validated(self):
        types = A.load_credential_types()
        with self.assertRaises(A.Refused) as e:
            A.credential_attributes(["category=Nurse"], types)
        self.assertIn("license_number", str(e.exception))
        base = [x for x in CREDS if x != "--credential"]
        with self.assertRaises(A.Refused):  # expired licence
            A.credential_attributes([x if not x.startswith("license_expiry") else "license_expiry=2020-01-01" for x in base], types)
        with self.assertRaises(A.Refused):  # bad date
            A.credential_attributes([x if not x.startswith("license_expiry") else "license_expiry=31/12/2030" for x in base], types)
        with self.assertRaises(A.Refused):  # suspended
            A.credential_attributes([x if not x.startswith("credential_status") else "credential_status=suspended" for x in base], types)
        with self.assertRaises(A.Refused):  # unknown key
            A.credential_attributes(base + ["shoe_size=9"], types)
        attrs, summ = A.credential_attributes(base, types)
        self.assertEqual(summ["licenceExpiry"], "2030-12-31")

    def test_add_without_credentials_refused_before_any_write(self):
        argv = self.add_argv()
        argv = argv[:argv.index("--credential")]
        rest = FakeRest()
        code, _, err = self.run_tool(argv, rest)
        self.assertEqual(code, 2)
        self.assertIn("missing required credential", err)
        self.assertEqual(rest.writes(), [])

    def test_bad_username_refused(self):
        code, _, err = self.run_tool(self.add_argv(user="Bad User"), FakeRest())
        self.assertEqual(code, 2)


class TestOperator(Base):
    def test_superuser_operator_refused(self):
        rest = FakeRest(operator="admin", op_roles=["System Developer"])
        code, _, err = self.run_tool(self.add_argv(), rest)
        self.assertEqual(code, 2)
        self.assertIn("service account", err)
        self.assertEqual(rest.writes(), [])

    def test_stock_admin_with_null_username_refused(self):
        rest = FakeRest(operator="admin-sysid", op_roles=["Provider"])
        code, _, err = self.run_tool(["list"], rest)
        self.assertEqual(code, 2)
        self.assertIn("'admin'", err)

    def test_dev_admin_operator_only_on_localhost(self):
        rest = FakeRest(operator="admin", op_roles=["System Developer"])
        code, out, err = self.run_tool(["--dev-admin-operator"] + self.add_argv(), rest)
        self.assertEqual(code, 0, out + err)
        self.assertTrue(self.audit_lines()[-1]["devAdminOperator"])
        code, _, err = self.run_tool(["--base-url", "https://emr.example.org/openmrs", "--dev-admin-operator"]
                                     + self.add_argv(user="zzacct.two"), FakeRest(operator="admin", op_roles=["System Developer"]))
        self.assertEqual(code, 2)
        self.assertIn("localhost only", err)

    def test_http_refused_for_remote(self):
        code, _, err = self.run_tool(["--base-url", "http://emr.example.org/openmrs", "list"], FakeRest())
        self.assertEqual(code, 2)
        self.assertIn("https", err)

    def test_no_credentials(self):
        code, _, err = self.run_tool(["list"], FakeRest(), env={})
        self.assertEqual(code, 2)
        self.assertIn("no operator credentials", err)

    def test_credentials_file_must_be_600(self):
        f = os.path.join(self.tmp, "creds.json")
        with open(f, "w") as fh:
            json.dump({"username": "svc-accounts", "password": "x"}, fh)
        os.chmod(f, 0o644)
        with self.assertRaises(A.Refused):
            A.load_credentials({"AMRS_ACCOUNTS_CREDENTIALS_FILE": f})
        os.chmod(f, 0o600)
        self.assertEqual(A.load_credentials({"AMRS_ACCOUNTS_CREDENTIALS_FILE": f})[0], "svc-accounts")


OPEN_WORK = {"user": "u-nurse", "providers": [NURSE_PROV], "supervisedMidlevels": ["zzacct.mid"], "defaultCosignerFor": [],
             "pendingCosigns": [{"uuid": "cccccccc-0000-4000-8000-000000000001", "status": "PENDING", "date": "2026-12-24T10:00:00"}],
             "pendingSubmitted": [], "openConsults": [], "activeOrdersAsOrderer": 2, "count": 4, "truncated": False}


def leaver_rest(**kw):
    users = [
        {"uuid": "u-nurse", "username": "zzacct.nurse", "retired": False, "person": {"uuid": "p-nurse"},
         "roles": [{"display": "Organizational: Nurse"}], "userProperties": {}},
        {"uuid": "u-mid", "username": "zzacct.mid", "retired": False, "person": {"uuid": "p-mid"},
         "roles": [{"display": "Organizational: Mid-level Provider"}], "userProperties": {SUPERVISOR_PROP: NURSE_PROV}},
    ]
    provs = [{"uuid": NURSE_PROV, "identifier": "ZZ-N1", "retired": False, "person": {"uuid": "p-nurse"}},
             {"uuid": "aaaaaaaa-0000-4000-8000-000000000002", "identifier": "ZZ-M1", "retired": False, "person": {"uuid": "p-mid"}}]
    return FakeRest(users=users, providers=provs, **kw)


class TestRetire(Base):
    def argv(self, *extra):
        return ["--approved-by", "Zz Approver", "retire", "--username", "zzacct.nurse"] + list(extra)

    def test_retire_user_and_provider_never_purge_and_lists_open_work(self):
        rest = leaver_rest()
        code, out, err = self.run_tool(self.argv(), rest)
        self.assertEqual(code, 0, out + err)
        self.assertEqual(rest.writes(), [("POST", "/password/u-nurse"), ("DELETE", "/user/u-nurse"),
                                         ("DELETE", f"/provider/{NURSE_PROV}"),
                                         ("POST", "/agenticmrs/accounts/u-nurse/revoke-sessions")])
        for m, p, _, q in rest.calls:
            if m == "DELETE":
                self.assertNotIn("purge", q)
                self.assertIn("approved-by=Zz Approver", q["reason"])
        self.assertNotIn("zzacct.mid", out)  # episodes < 1.8.4 and no SQL reader: nothing read
        self.assertIn("NOT CHECKED", out)
        self.assertFalse([c for c in rest.calls if c[1] == "/user" and "q" not in c[3]])  # no colleague property maps
        rec = self.audit_lines()[-1]
        self.assertEqual((rec["action"], rec["result"]), ("retire", "ok"))
        self.assertEqual((rec["plan"]["openWorkItems"], rec["plan"]["openWorkSource"]), (0, "none"))
        self.assertIs(rec["steps"]["sessionsRevoked"], True)
        self.assertIn("sessions of this user were revoked", out)
        self.assertNotIn("restart the backend", out)

    def test_retire_without_revoke_endpoint_prints_restart(self):
        for mode, word in (("missing", "no session-revoke endpoint"), ("error", "failed: HTTP 500")):
            rest = leaver_rest(revoke=mode)
            code, out, err = self.run_tool(self.argv(), rest)
            self.assertEqual(code, 0, out + err)   # the retire itself is done and audited
            self.assertIn(word, out)
            self.assertIn("restart the backend", out)
            self.assertEqual(self.audit_lines()[-1]["steps"]["sessionsRevoked"], "missing" if mode == "missing" else "failed: HTTP 500")

    def test_retire_uses_the_open_work_endpoint(self):
        rest = leaver_rest(openwork=dict(OPEN_WORK))
        code, out, err = self.run_tool(self.argv(), rest)
        self.assertEqual(code, 0, out + err)
        [c] = [c for c in rest.calls if c[1].endswith("/open-work")]
        self.assertEqual((c[0], c[1]), ("GET", "/agenticmrs/accounts/u-nurse/open-work"))
        self.assertFalse([c for c in rest.calls if c[1] == "/user" and "q" not in c[3]])  # no user list / property maps
        self.assertIn("zzacct.mid", out)
        self.assertIn("pending cosigns awaiting them: 1", out)
        self.assertIn("active orders where they are the orderer: 2", out)
        self.assertNotIn("NOT CHECKED", out)
        rec = self.audit_lines()[-1]
        self.assertEqual((rec["plan"]["openWorkItems"], rec["plan"]["openWorkSource"]), (4, "endpoint"))
        self.assertIn("REASSIGN 4 open item(s)", out)

    def test_open_work_endpoint_beats_the_sql_reader(self):
        called = []
        w = A.open_work(leaver_rest(openwork=dict(OPEN_WORK, truncated=True)), lambda s: called.append(s) or [], "u-nurse", [NURSE_PROV])
        self.assertEqual(called, [])
        self.assertEqual((w["checked"]["source"], w["truncated"], A.open_work_count(w)), ("endpoint", True, 4))

    def test_open_work_endpoint_refusal_is_not_hidden(self):
        with self.assertRaises(A.ApiError) as e:
            A.open_work(leaver_rest(openwork="forbidden"), None, "u-nurse", [NURSE_PROV])
        self.assertEqual(e.exception.code, 403)

    def test_open_work_cli(self):
        rest = leaver_rest(openwork=dict(OPEN_WORK))
        code, out, err = self.run_tool(["open-work", "--username", "zzacct.nurse"], rest)
        self.assertEqual(code, 1, out + err)   # open items found
        self.assertIn("zzacct.mid", out)
        self.assertEqual(self.audit_lines()[-1]["openWorkSource"], "endpoint")

    def test_no_property_map_is_read_for_the_user_or_written_back(self):
        rest = leaver_rest()
        self.run_tool(self.argv("--strip-roles"), rest)
        for m, p, body, q in rest.calls:
            if m == "GET" and p == "/user" and "q" in q:   # find_users: no userProperties in the representation
                self.assertNotIn("userProperties", q["v"])
            if m == "POST" and p.startswith("/user/"):
                self.assertNotIn("userProperties", body)

    def test_open_work_sql_reads_only_the_two_keys(self):
        seen = []

        def sql(s):
            seen.append(s)
            if "user_property" in s:
                return [["u-mid", "zzacct.mid", A.SUPERVISOR_PROP], ["u-nurse", "zzacct.nurse", A.LAST_COSIGNER_PROP],
                        ["u-x", "zzacct.x", A.LAST_COSIGNER_PROP]]
            return []
        rest = leaver_rest()
        w = A.open_work(rest, sql, "u-nurse", [NURSE_PROV])
        self.assertEqual((w["supervisedMidlevels"], w["defaultCosignerFor"]), (["zzacct.mid"], ["zzacct.x"]))
        self.assertFalse([c for c in rest.calls if c[1] == "/user"])  # no REST user list (no property maps) at all
        [q] = [s for s in seen if "user_property" in s]
        self.assertIn(f"up.property IN ('{A.SUPERVISOR_PROP}', '{A.LAST_COSIGNER_PROP}')", q)
        self.assertNotIn("nostr", q)

    def test_strip_roles(self):
        rest = leaver_rest()
        code, _, _ = self.run_tool(self.argv("--strip-roles"), rest)
        self.assertEqual(code, 0)
        body = [c for c in rest.calls if c[0] == "POST" and c[1] == "/user/u-nurse"][0][2]
        self.assertEqual(body["roles"], [])

    def test_refuses_admin_and_self(self):
        rest = FakeRest(users=[{"uuid": "u-a", "username": "admin", "retired": False}])
        code, _, _ = self.run_tool(["--approved-by", "Z", "retire", "--username", "admin"], rest)
        self.assertEqual(code, 2)
        code, _, _ = self.run_tool(["--approved-by", "Z", "retire", "--username", "svc-accounts"], FakeRest())
        self.assertEqual(code, 2)

    def test_dry_run(self):
        rest = leaver_rest()
        code, out, _ = self.run_tool(["--dry-run"] + self.argv(), rest)
        self.assertEqual(code, 0)
        self.assertEqual(rest.writes(), [])
        self.assertIn("never purge", out)

    def test_already_retired_is_idempotent(self):
        rest = FakeRest(users=[{"uuid": "u1", "username": "zzacct.nurse", "retired": True}])
        code, out, _ = self.run_tool(self.argv(), rest)
        self.assertEqual(code, 0)
        self.assertIn("already retired", out)
        self.assertEqual(rest.writes(), [])

    def test_open_work_with_sql_reader(self):
        seen = []

        def sql(s):
            seen.append(s)
            if "user_property" in s:
                return [["u-mid", "zzacct.mid", A.SUPERVISOR_PROP]]
            if s.startswith("SELECT provider_id"):
                return [["42"]]
            if "agenticmrs_pending_order" in s and "cosigner_provider_id" in s:
                return [["cccccccc-0000-4000-8000-000000000001", "PENDING", "2026-12-24 10:00:00"]]
            if "COUNT(*)" in s:
                return [["3"]]
            return []
        rest = leaver_rest()
        w = A.open_work(rest, sql, "u-nurse", [NURSE_PROV])
        self.assertEqual(len(w["pendingCosigns"]), 1)
        self.assertEqual(w["activeOrdersAsOrderer"], 3)
        self.assertEqual(w["supervisedMidlevels"], ["zzacct.mid"])
        self.assertEqual(A.open_work_count(w), 5)
        self.assertTrue(all("IN (42)" in s for s in seen[2:]))
        with self.assertRaises(A.Refused):
            A.open_work(rest, sql, "u-nurse", ["x' OR 1=1 --"])


class TestMove(Base):
    def test_move_replaces_roles(self):
        rest = leaver_rest()
        code, out, err = self.run_tool(["--approved-by", "Z", "move", "--username", "zzacct.nurse", "--persona", "clerk"], rest)
        self.assertEqual(code, 0, out + err)
        body = [c for c in rest.calls if c[0] == "POST" and c[1] == "/user/u-nurse"][0][2]
        self.assertEqual(body, {"roles": ["r-clerk"]})  # roles only: never the userProperties map (SEC-1789)
        self.assertEqual(rest.writes()[-1], ("POST", "/agenticmrs/accounts/u-nurse/revoke-sessions"))
        self.assertIn("revoked", out)
        self.assertIn("approved-by=Z", self.audit_lines()[-1]["approval"])

    def test_move_without_revoke_endpoint_prints_restart(self):
        rest = leaver_rest(revoke="missing")
        code, out, _ = self.run_tool(["--approved-by", "Z", "move", "--username", "zzacct.nurse", "--persona", "clerk"], rest)
        self.assertEqual(code, 0)
        self.assertIn("restart the backend", out)
        self.assertEqual(self.audit_lines()[-1]["sessionsRevoked"], "missing")

    def test_move_to_admin_refused(self):
        rest = leaver_rest()
        code, _, _ = self.run_tool(["--approved-by", "Z", "move", "--username", "zzacct.nurse", "--persona", "admin"], rest)
        self.assertEqual(code, 2)
        self.assertEqual(rest.writes(), [])


class TestReview(Base):
    def test_review_findings(self):
        rows = [
            {"username": "zz.ok", "retired": False, "roles": ["Organizational: Nurse"], "provider": ["P1"]},
            {"username": "zz.orphan", "retired": False, "roles": ["Organizational: Nurse"], "provider": ["P2"]},
            {"username": "zz.leaver", "retired": False, "roles": ["Organizational: Nurse"], "provider": ["P3"]},
            {"username": "zz.wrong", "retired": False, "roles": ["Organizational: Registration Clerk"], "provider": ["P4"]},
            {"username": "zz.admin", "retired": False, "roles": ["Organizational: Nurse", "System Developer"], "provider": []},
            {"username": "zz.gone", "retired": True, "roles": [], "provider": []},
            {"username": "admin", "retired": False, "roles": ["System Developer"], "provider": []},
        ]
        staff = {"zz.ok": {"persona": "nurse", "status": "active"}, "zz.leaver": {"persona": "nurse", "status": "leaver"},
                 "zz.wrong": {"persona": "nurse", "status": "active"}, "zz.admin": {"persona": "nurse", "status": "active"},
                 "zz.new": {"persona": "nurse", "status": "active"}, "zz.gone": {"persona": "nurse", "status": "leaver"}}
        f = {(k, u) for k, u, _ in A.review(rows, staff, PERSONAS, {"admin"})}
        self.assertEqual(f, {("orphan", "zz.orphan"), ("leaver-active", "zz.leaver"), ("role-mismatch", "zz.wrong"),
                             ("role-mismatch", "zz.admin"), ("admin-role", "zz.admin"), ("no-provider", "zz.admin"),
                             ("missing-account", "zz.new"), ("system-account", "admin")})

    def test_review_cli_and_csv(self):
        csvf = os.path.join(self.tmp, "staff.csv")
        with open(csvf, "w") as f:
            f.write("username,full_name,persona,status,end_date\nzzacct.nurse,Zzacct Nurse,nurse,active,\n")
        rest = leaver_rest()
        code, out, _ = self.run_tool(["review", "--staff", csvf], rest)
        self.assertEqual(code, 1)  # zzacct.mid is an orphan
        self.assertIn("orphan", out)
        self.assertEqual(self.audit_lines()[-1]["action"], "review")

    def test_review_csv_missing_columns(self):
        csvf = os.path.join(self.tmp, "bad.csv")
        with open(csvf, "w") as f:
            f.write("username\nx\n")
        code, _, err = self.run_tool(["review", "--staff", csvf], FakeRest())
        self.assertEqual(code, 2)


class TestAudit(Base):
    def test_hash_chain_and_scrub(self):
        a = A.Audit(self.audit)
        r1 = a.write({"action": "x", "password": "nope", "nested": {"newPassword": "nope"}})
        r2 = a.write({"action": "y"})
        self.assertIsNone(r1["prev"])
        with open(self.audit, "rb") as f:
            first = f.readline().strip()
        import hashlib
        self.assertEqual(r2["prev"], hashlib.sha256(first).hexdigest())
        self.assertNotIn("nope", self.read(self.audit))
        self.assertEqual(stat.S_IMODE(os.stat(self.audit).st_mode), 0o600)

    def test_temp_password_policy(self):
        for _ in range(50):
            p = A.temp_password()
            self.assertGreaterEqual(len(p), 16)
            self.assertTrue(any(c.isupper() for c in p) and any(c.islower() for c in p) and any(c.isdigit() for c in p))

    def test_list_json(self):
        rest = leaver_rest()
        code, out, _ = self.run_tool(["--json", "list"], rest)
        self.assertEqual(code, 0)
        rows = json.loads(out)
        self.assertEqual({r["username"] for r in rows}, {"zzacct.nurse", "zzacct.mid"})
        self.assertEqual([r["provider"] for r in rows if r["username"] == "zzacct.nurse"], [["ZZ-N1"]])


if __name__ == "__main__":
    unittest.main()
