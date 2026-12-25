#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Production account tool (TASK-0076, runbook docs/ops/personas-and-accounts.md). Stdlib only.

  python3 -I src/ops/accounts/amrs_accounts.py [global options] <command> [options]
  make accounts ARGS="<command> [options]"

Commands
  add        Person + Provider (credential attributes) + User (temporary password, forced change at first login)
             holding exactly ONE role: the persona's primary role (first `roles` entry in
             knowledgebase/ui/<persona>.json). Refuses Privilege Level: High / Full,
             System Developer and any admin-class role or privilege unless --allow-admin AND the confirmation phrase.
  move       Replace a user's roles with another persona's roles (same admin refusal).
  retire     Leaver: list open work to reassign, scramble the password, retire the user and its provider(s).
             Never purges. --strip-roles also removes the roles (suspension evidence / defence in depth).
  open-work  Only the leaver report (pending cosigns, consults, supervised mid-levels, active orders).
  list       Accounts with roles, provider link and retired state.
  review     Quarterly access review: compare accounts with a staff CSV (username,full_name,persona,status).

Global options: --base-url (env AMRS_URL, default http://localhost/openmrs), --dry-run, --approved-by, --ticket,
--audit-log (env AMRS_ACCOUNTS_AUDIT_LOG), --json, --dev-admin-operator (local dev only).

Credentials (never committed, never printed): env AMRS_ACCOUNTS_CREDENTIALS_FILE = a JSON file
{"username": ..., "password": ...} with mode 600 outside the repo (or git-ignored), else env AMRS_ACCOUNTS_USER +
AMRS_ACCOUNTS_PASSWORD. The operator must be a named service account (proposed role "Organizational: Account
Administrator", harness/board/proposed/TASK-0076-service-account-role-gen_v4-proposal.md). A superuser operator
(admin / System Developer / Privilege Level: Full) is refused unless --dev-admin-operator against localhost.

Open work: GET agenticmrs/accounts/{uuid}/open-work (episodes >= 1.8.4, read only, Edit Users): supervised mid-levels,
default-cosigner links, pending cosigns / submitted orders, open consults and active orders, all from the server.
Fallback only for episodes < 1.8.4 (the endpoint answers 404): env AMRS_ACCOUNTS_SQL_CMD = a command that reads SQL on
stdin and prints tab-separated rows without headers (a read-only MariaDB account via an option file). Without either
the report says "NOT CHECKED"; no other user's userProperties map is ever read.

Audit: every action appends one JSON line (hash-chained, no passwords) to the audit log, default
docker/data/accounts-audit/accounts-audit.jsonl (git-ignored). OpenMRS records creator / retired_by / retire_reason
on the rows; the approval is written into retireReason (retire), the user property agenticmrs.account.approval (add
only: an existing user's property map is never sent, SEC-1789) and the audit log. After move / retire the tool calls
POST agenticmrs/accounts/{uuid}/revoke-sessions (episodes >= 1.8.2); without it, it prints the backend-restart step.
Exit codes: 0 ok, 1 findings or API failure, 2 refused / usage.
"""
import argparse, base64, csv, datetime, getpass, hashlib, json, os, re, secrets, shlex, string, subprocess, sys
import urllib.error, urllib.parse, urllib.request

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", ".."))
KB_UI = os.path.join(REPO, "knowledgebase", "ui")
DEFAULT_AUDIT = os.path.join(REPO, "docker", "data", "accounts-audit", "accounts-audit.jsonl")
CRED_TYPES = os.path.join(REPO, "knowledgebase", "credentialing", "attribute-types.json")
CRED_STATUSES = {"verified", "pending", "expired", "suspended"}
TOOL = "amrs_accounts/1"

# Roles that make an account admin-class (name match, anywhere in the inherited closure).
ADMIN_ROLE_NAMES = {"System Developer", "Privilege Level: Full", "Privilege Level: High",
                    "Organizational: System Administrator", "Has Super User Privileges"}
# Privileges no staff persona may hold (same list as roles-tools/gen_v4.py FORBID, minus Get Users: SEC-0401 keeps it
# on some stock roles; plus the superuser assignment privilege).
ADMIN_PRIVS = {"Manage Roles", "Manage Privileges", "Edit User Passwords", "Add Users", "Delete Users",
               "Manage Global Properties", "Manage Modules", "Manage RESTWS", "Manage Providers", "Edit Users",
               "Manage Scheduler", "Assign System Developer Role", "Purge Users"}
SUPERUSER_ROLES = {"System Developer", "Privilege Level: Full"}
PROTECTED_USERNAMES = {"admin", "daemon"}
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
USERNAME_RX = re.compile(r"^[a-z][a-z0-9._-]{2,49}$")
UUID_RX = re.compile(r"^[0-9a-fA-F-]{36}$")
NAME_RX = re.compile(r"^[^\x00-\x1f<>{}\[\]\\]{1,50}$")
SUPERVISOR_PROP = "agenticmrs.defaultSupervisor"   # SupervisorService.USER_PROPERTY (episodes module)
LAST_COSIGNER_PROP = "agenticmrs.lastCosigner"     # PendingOrderService.LAST_COSIGNER_PROPERTY
APPROVAL_PROP = "agenticmrs.account.approval"
FORCE_PROP = "forcePassword"                       # core USER_PROPERTY_CHANGE_PASSWORD (authentication module filter)


class Refused(Exception):
    """A policy refusal (exit 2): nothing was written to the server."""


class ApiError(Exception):
    def __init__(self, code, body):
        super().__init__(f"HTTP {code}: {str(body)[:300]}")
        self.code = code


# ── configuration ────────────────────────────────────────────────────────────────────────────────────────────────

def is_local(base_url):
    return (urllib.parse.urlparse(base_url).hostname or "") in LOCAL_HOSTS


def check_base_url(base_url):
    u = urllib.parse.urlparse(base_url)
    if u.scheme not in ("http", "https") or not u.hostname:
        raise Refused(f"bad --base-url {base_url!r}")
    if u.scheme != "https" and not is_local(base_url):
        raise Refused("https is required for a non-localhost base URL (Basic auth would travel in clear text)")
    return base_url.rstrip("/")


def _inside_repo(path):
    p = os.path.realpath(path)
    return p == REPO or p.startswith(REPO + os.sep)


def _git_ignored(path):
    try:
        return subprocess.run(["git", "-C", REPO, "check-ignore", "-q", os.path.realpath(path)],
                              capture_output=True, timeout=10).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def load_credentials(env=None):
    """(username, password) of the operator. Never printed, never written to the audit log."""
    env = os.environ if env is None else env
    f = env.get("AMRS_ACCOUNTS_CREDENTIALS_FILE")
    if f:
        st = os.stat(f)
        if st.st_mode & 0o077:
            raise Refused("credentials file must be mode 600 (chmod 600)")
        if _inside_repo(f) and not _git_ignored(f):
            raise Refused("credentials file is inside the repo and not git-ignored: move it out")
        with open(f) as fh:
            d = json.load(fh)
        user, pw = d.get("username"), d.get("password")
    else:
        # SEC[P2|SECRETS|SEC-1620]: operator password from an env var or a 600 file; production needs a secret store (Vault / cloud KMS) with rotation and per-operator service accounts, not a long-lived shared secret on disk
        user, pw = env.get("AMRS_ACCOUNTS_USER"), env.get("AMRS_ACCOUNTS_PASSWORD")
    if not user or not pw:
        raise Refused("no operator credentials: set AMRS_ACCOUNTS_CREDENTIALS_FILE (JSON, mode 600) "
                      "or AMRS_ACCOUNTS_USER + AMRS_ACCOUNTS_PASSWORD")
    return user, pw


# ── REST ─────────────────────────────────────────────────────────────────────────────────────────────────────────

class Rest:
    """Minimal OpenMRS REST client. Tests replace it with an object that has the same call() method."""

    def __init__(self, base_url, username, password, timeout=60):
        self.root = base_url.rstrip("/") + "/ws/rest/v1"
        self._auth = "Basic " + base64.b64encode(f"{username}:{password}".encode()).decode()
        self.timeout = timeout

    def call(self, method, path, body=None, query=None):
        url = self.root + path + ("?" + urllib.parse.urlencode(query) if query else "")
        req = urllib.request.Request(url, method=method, data=None if body is None else json.dumps(body).encode(),
                                     headers={"Authorization": self._auth, "Accept": "application/json",
                                              "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                raw = r.read()
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as e:
            raise ApiError(e.code, e.read().decode("utf-8", "replace")) from None


def get_all(rest, path, query, page=100):
    out, start = [], 0
    while True:
        q = dict(query, limit=page, startIndex=start)
        res = rest.call("GET", path, query=q).get("results") or []
        out += res
        if len(res) < page:
            return out
        start += page


def find_users(rest, username):
    """Exact username matches, retired included (usernames are never reused)."""
    rows = get_all(rest, "/user", {"q": username, "includeAll": "true",
                                    "v": "custom:(uuid,username,systemId,retired,person:(uuid,display),roles:(uuid,display))"})
    return [u for u in rows if username.lower() in ((u.get("username") or "").lower(), (u.get("systemId") or "").lower())]


def providers_for_person(rest, person_uuid):
    rows = get_all(rest, "/provider", {"includeAll": "true", "v": "custom:(uuid,identifier,retired,person:(uuid))"})
    return [p for p in rows if (p.get("person") or {}).get("uuid") == person_uuid]


def operator_session(rest):
    s = rest.call("GET", "/session", query={"v": "custom:(authenticated,user:(uuid,username,systemId,roles:(display)))"})
    if not s.get("authenticated"):
        raise Refused("operator credentials were not accepted (GET /session authenticated=false)")
    u = s.get("user") or {}
    # the stock admin has username NULL and systemId "admin"
    return {"uuid": u.get("uuid"), "username": u.get("username") or u.get("systemId"),
            "roles": sorted(r.get("display") for r in u.get("roles") or [])}


def check_operator(op, base_url, dev_admin_operator):
    superuser = op["username"] in PROTECTED_USERNAMES or bool(set(op["roles"]) & SUPERUSER_ROLES)
    if superuser and not dev_admin_operator:
        raise Refused(f"operator {op['username']!r} is a superuser/admin account; run as the named service account "
                      "(see the gen_v4 proposal in TASK-0076). Local dev only: --dev-admin-operator")
    # SEC[P3|AUTHN|SEC-1625]: --dev-admin-operator lets the dev superuser run the tool against localhost (live test only); remove the flag or block it in production builds once the service-account role is approved
    if dev_admin_operator and not is_local(base_url):
        raise Refused("--dev-admin-operator is allowed against localhost only")
    return {"username": op["username"], "uuid": op["uuid"], "superuser": superuser,
            "devAdminOperator": bool(dev_admin_operator and superuser)}


# ── personas and roles ───────────────────────────────────────────────────────────────────────────────────────────

def load_personas(kb_dir=KB_UI):
    out = {}
    for fn in sorted(os.listdir(kb_dir)):
        if not fn.endswith(".json"):
            continue
        try:
            with open(os.path.join(kb_dir, fn)) as f:
                d = json.load(f)
        except (OSError, ValueError):
            continue
        if isinstance(d, dict) and d.get("id") and isinstance(d.get("roles"), list) and d["roles"]:
            out[d["id"]] = list(d["roles"])
    return out


def load_credential_types(path=CRED_TYPES):
    """key -> {uuid, name, datatype, min, max} from the approved knowledgebase credential attribute types."""
    with open(path) as f:
        return {t["key"]: t for t in json.load(f)["types"]}


def credential_attributes(pairs, types, today=None):
    """--credential key=value pairs -> provider attributes. Refuses missing required, unknown keys, bad dates,
    an expired licence and an expired / suspended status (runbook §3.1: check credentials first)."""
    today = today or datetime.date.today()
    vals = {}
    for pr in pairs or []:
        k, sep, v = pr.partition("=")
        k, v = k.strip(), v.strip()
        if not sep or k not in types:
            raise Refused(f"bad --credential {pr!r}; keys: {', '.join(types)}")
        if not NAME_RX.match(v) or len(v) > 50:
            raise Refused(f"bad --credential value for {k}")
        vals.setdefault(k, []).append(v)
    missing = [k for k, t in types.items() if t.get("min", 0) >= 1 and k not in vals]
    if missing:
        raise Refused("missing required credential(s): " + ", ".join(missing) + " (--credential key=value)")
    attrs = []
    for k, vs in vals.items():
        t = types[k]
        if len(vs) > t.get("max", 1):
            raise Refused(f"--credential {k}: at most {t.get('max', 1)}")
        for v in vs:
            if t.get("datatype") == "Date":
                try:
                    d = datetime.date.fromisoformat(v)
                except ValueError:
                    raise Refused(f"--credential {k} must be YYYY-MM-DD") from None
                if k == "license_expiry" and d < today:
                    raise Refused("licence expired: an account is not created on an expired licence")
            attrs.append({"attributeType": t["uuid"], "value": v})
    st = (vals.get("credential_status") or [""])[0].lower()
    if st and st not in CRED_STATUSES:
        raise Refused(f"credential_status must be one of {', '.join(sorted(CRED_STATUSES))}")
    if st in ("expired", "suspended"):
        raise Refused(f"credential_status is {st}: no account")
    return attrs, {"keys": sorted(vals), "licenceExpiry": (vals.get("license_expiry") or [None])[0], "status": st or None}


def resolve_roles(rest, names):
    """name -> {uuid, closure (inherited role names, itself included), privileges (effective)}."""
    catalog = {r.get("display"): r for r in get_all(rest, "/role", {"v": "custom:(uuid,display,retired)"})}
    cache, out = {}, {}

    def detail(uuid):
        if uuid not in cache:
            cache[uuid] = rest.call("GET", "/role/" + uuid, query={
                "v": "custom:(uuid,display,privileges:(display),inheritedRoles:(uuid,display))"})
        return cache[uuid]

    def walk(uuid, seen):
        d = detail(uuid)
        names_, privs = {d.get("display")}, {p.get("display") for p in d.get("privileges") or []}
        for i in d.get("inheritedRoles") or []:
            if i.get("uuid") and i["uuid"] not in seen:
                n2, p2 = walk(i["uuid"], seen | {i["uuid"]})
                names_ |= n2
                privs |= p2
        return names_, privs

    for n in names:
        r = catalog.get(n)
        if not r:
            raise Refused(f"role {n!r} does not exist on the server (roles are a release change, runbook §1)")
        if r.get("retired"):
            raise Refused(f"role {n!r} is retired")
        closure, privs = walk(r["uuid"], {r["uuid"]})
        out[n] = {"uuid": r["uuid"], "closure": sorted(x for x in closure if x), "privileges": sorted(x for x in privs if x)}
    return out


def admin_reasons(resolved):
    reasons = []
    for n, r in resolved.items():
        bad_roles = sorted(set(r["closure"]) & ADMIN_ROLE_NAMES)
        bad_roles += sorted(x for x in r["closure"] if "admin" in x.lower() and x not in ADMIN_ROLE_NAMES)
        if bad_roles:
            reasons.append(f"{n}: admin-class role(s) {', '.join(bad_roles)}")
        bad_privs = sorted(set(r["privileges"]) & ADMIN_PRIVS)
        if bad_privs:
            reasons.append(f"{n}: admin-class privilege(s) {', '.join(bad_privs)}")
    return reasons


def admin_gate(resolved, username, allow_admin, confirm, interactive):
    reasons = admin_reasons(resolved)
    if not reasons:
        return []
    if not allow_admin:
        raise Refused("refused: " + "; ".join(reasons) + ". Staff never get admin roles (runbook §3.3); "
                      "an admin account needs --allow-admin, the confirmation phrase and an approver")
    phrase = f"GRANT ADMIN {username}"
    if confirm is None and interactive:
        confirm = input(f"Type '{phrase}' to confirm: ").strip()
    if confirm != phrase:
        raise Refused(f"admin grant not confirmed (expected the phrase '{phrase}')")
    return reasons


# ── secrets ──────────────────────────────────────────────────────────────────────────────────────────────────────

def temp_password(min_len=16):
    """Meets the core policy GPs (upper + lower, digit, non-digit, length >= 8)."""
    alphabet = string.ascii_letters + string.digits + "-_.!@#%"
    while True:
        pw = "".join(secrets.choice(alphabet) for _ in range(max(min_len, 12)))
        if (any(c.islower() for c in pw) and any(c.isupper() for c in pw) and any(c.isdigit() for c in pw)
                and any(not c.isalnum() for c in pw)):
            return pw


def write_secret_file(path, payload):
    """Create a new 600 file outside the repo (or git-ignored). Refuses to overwrite."""
    if _inside_repo(path) and not _git_ignored(path):
        raise Refused("--temp-password-file must be outside the repo (or git-ignored)")
    d = os.path.dirname(os.path.abspath(path))
    os.makedirs(d, mode=0o700, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(payload, f)
        f.write("\n")


# ── audit ────────────────────────────────────────────────────────────────────────────────────────────────────────

def _scrub(o):
    if isinstance(o, dict):
        return {k: ("[redacted]" if "password" in k.lower() else _scrub(v)) for k, v in o.items()}
    if isinstance(o, list):
        return [_scrub(x) for x in o]
    return o


class Audit:
    """Append-only JSONL, each line carries sha256 of the previous line (tamper evidence, not tamper proof)."""

    def __init__(self, path):
        self.path = path

    def _prev(self):
        try:
            with open(self.path, "rb") as f:
                last = b""
                for line in f:
                    if line.strip():
                        last = line.strip()
                return hashlib.sha256(last).hexdigest() if last else None
        except FileNotFoundError:
            return None

    def write(self, rec):
        # SEC[P2|AUDIT|SEC-1621]: the account audit log is a local JSONL file (hash chain only); production needs it shipped to an append-only store (WORM / SIEM) and core Envers auditing (hibernate.integration.envers.enabled) is not enabled in this distro
        os.makedirs(os.path.dirname(os.path.abspath(self.path)), mode=0o700, exist_ok=True)
        rec = _scrub(dict(rec, ts=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
                          tool=TOOL, prev=self._prev()))
        fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        with os.fdopen(fd, "a") as f:
            f.write(json.dumps(rec, sort_keys=True) + "\n")
        return rec


# ── open work (leaver step) ──────────────────────────────────────────────────────────────────────────────────────

def sql_reader_from_env(env=None):
    env = os.environ if env is None else env
    cmd = env.get("AMRS_ACCOUNTS_SQL_CMD")
    if not cmd:
        return None
    argv = shlex.split(cmd)

    def run(sql):
        p = subprocess.run(argv, input=sql, capture_output=True, text=True, timeout=60)
        if p.returncode != 0:
            raise ApiError(p.returncode, "sql reader failed: " + p.stderr.strip()[:200])
        return [line.split("\t") for line in p.stdout.splitlines() if line.strip()]
    return run


def _prop_users_sql(sql, user_uuid, uuids):
    """Who names one of these providers as default supervisor / last cosigner: ONLY those two user_property keys are
    read (never a colleague's other properties, e.g. agenticmrs.nostr.nsec). uuids are regex-validated by the caller;
    the property names are constants."""
    rows = sql("SELECT u.uuid, u.username, up.property FROM user_property up JOIN users u ON u.user_id = up.user_id "
               "WHERE u.retired = 0 AND up.property IN ('{}', '{}') AND up.property_value IN ({}) "
               "ORDER BY u.username;\n".format(SUPERVISOR_PROP, LAST_COSIGNER_PROP, ",".join("'%s'" % x for x in uuids)))
    sup, cos = [], []
    for r in rows:
        if len(r) < 3 or r[0] == user_uuid:
            continue
        (sup if r[2] == SUPERVISOR_PROP else cos if r[2] == LAST_COSIGNER_PROP else []).append(r[1])
    return sup, cos


def _open_work_endpoint(rest, user_uuid):
    """episodes >= 1.8.4: the server's leaver report (SEC-1622). None when the endpoint does not exist (404 on a module
    without it; the user itself was found just before). 401 / 403 (operator without Edit Users) and other errors raise."""
    try:
        r = rest.call("GET", "/agenticmrs/accounts/" + urllib.parse.quote(user_uuid, safe="") + "/open-work")
    except ApiError as e:
        if e.code == 404:
            return None
        raise
    lst = lambda k: [{"uuid": i.get("uuid"), "status": i.get("status"), "date": i.get("date")} for i in r.get(k) or []]
    n = r.get("activeOrdersAsOrderer")
    return {"supervisedMidlevels": list(r.get("supervisedMidlevels") or []), "defaultCosignerFor": list(r.get("defaultCosignerFor") or []),
            "pendingCosigns": lst("pendingCosigns"), "pendingSubmitted": lst("pendingSubmitted"), "openConsults": lst("openConsults"),
            "activeOrdersAsOrderer": n if isinstance(n, int) else None, "truncated": bool(r.get("truncated")),
            "checked": {"source": "endpoint", "links": True, "queues": True}}


def open_work(rest, sql, user_uuid, provider_uuids):
    """What a leaver still owns. Uuids and counts only (no patient names). The server endpoint first; the SQL reader
    only when the endpoint is missing (episodes < 1.8.4)."""
    pset = set(provider_uuids)
    uuids = [x for x in pset if UUID_RX.match(x)]
    if len(uuids) != len(pset):
        raise Refused("provider uuid failed validation")
    w = _open_work_endpoint(rest, user_uuid)
    if w is not None:
        return w
    out = {"supervisedMidlevels": [], "defaultCosignerFor": [], "pendingCosigns": [], "pendingSubmitted": [],
           "openConsults": [], "activeOrdersAsOrderer": None, "truncated": False,
           "checked": {"source": "sql" if sql is not None else "none", "links": sql is not None, "queues": sql is not None}}
    if sql is None:
        return out   # no open-work endpoint and no SQL reader: nothing is read (never a colleague's userProperties map)
    # SEC[P3|SECRETS|SEC-1789]: narrowed 2026-12-24 (setup, Deploy 1.8.4): the tool now asks GET agenticmrs/accounts/{uuid}/open-work (episodes >= 1.8.4) and never reads a userProperties map (the full-map REST fallback is gone). Left: this fallback for a module without the endpoint runs AMRS_ACCOUNTS_SQL_CMD, a DB command with its own DB credential (two user_property keys + the module queue tables, read only); delete the fallback once no deployment runs episodes < 1.8.4 (owner: setup)
    if uuids:
        out["supervisedMidlevels"], out["defaultCosignerFor"] = _prop_users_sql(sql, user_uuid, uuids)
    if not pset:
        return out
    # uuids are regex-validated (hex + dash); ids below are int()-cast, so no user text reaches the SQL
    rows = sql("SELECT provider_id FROM provider WHERE uuid IN ({});\n".format(",".join("'%s'" % x for x in uuids)))
    ids = ",".join(str(int(r[0])) for r in rows if r and r[0].strip().isdigit())
    if not ids:
        return out
    q = {
        "pendingCosigns": "SELECT uuid, status, date_submitted FROM agenticmrs_pending_order WHERE status = 'PENDING' "
                          "AND cosigner_provider_id IN ({0}) ORDER BY date_submitted;",
        "pendingSubmitted": "SELECT uuid, status, date_submitted FROM agenticmrs_pending_order WHERE status IN "
                            "('PENDING','RETURNED') AND submitter_provider_id IN ({0}) ORDER BY date_submitted;",
        "openConsults": "SELECT uuid, status, date_created FROM agenticmrs_consult WHERE status IN ('REQUESTED','ACCEPTED') "
                        "AND (assignee_provider_id IN ({0}) OR consultant_provider_id IN ({0}) OR requester_provider_id IN ({0})) "
                        "ORDER BY date_created;",
    }
    for key, s in q.items():
        out[key] = [{"uuid": r[0], "status": r[1] if len(r) > 1 else None, "date": r[2] if len(r) > 2 else None}
                    for r in sql(s.format(ids) + "\n")]
    n = sql("SELECT COUNT(*) FROM orders WHERE voided = 0 AND date_stopped IS NULL AND (auto_expire_date IS NULL OR "
            "auto_expire_date > NOW()) AND orderer IN ({0});\n".format(ids))
    out["activeOrdersAsOrderer"] = int(n[0][0]) if n and n[0] and n[0][0].isdigit() else None
    return out


def open_work_count(w):
    return (len(w["supervisedMidlevels"]) + len(w["defaultCosignerFor"]) + len(w["pendingCosigns"])
            + len(w["pendingSubmitted"]) + len(w["openConsults"]) + (w["activeOrdersAsOrderer"] or 0))


# ── commands ─────────────────────────────────────────────────────────────────────────────────────────────────────

class Ctx:
    def __init__(self, rest, audit, operator, args, out=None, sql=None, personas=None, interactive=False):
        self.rest, self.audit, self.operator, self.args = rest, audit, operator, args
        self.out = out or sys.stdout
        self.sql = sql
        self.personas = personas if personas is not None else load_personas()
        self.interactive = interactive
        self.cred_types = load_credential_types()

    def say(self, *a):
        print(*a, file=self.out)

    def base(self, action, **kw):
        a = self.args
        return dict(action=action, operator=self.operator["username"], devAdminOperator=self.operator["devAdminOperator"],
                    approvedBy=getattr(a, "approved_by", None), ticket=getattr(a, "ticket", None),
                    dryRun=bool(a.dry_run), host=urllib.parse.urlparse(a.base_url).hostname, **kw)


def _need_approval(args):
    if not (args.approved_by or "").strip():
        raise Refused("--approved-by is required (who approved this joiner / mover / leaver)")
    if not NAME_RX.match(args.approved_by):
        raise Refused("bad --approved-by")


def _approval_text(ctx, action):
    a = ctx.args
    t = f"{action}; approved-by={a.approved_by}; ticket={a.ticket or '-'}; operator={ctx.operator['username']}; " \
        f"tool={TOOL}; at={datetime.date.today().isoformat()}"
    return t[:255]


def persona_role_names(ctx, persona):
    """Exactly ONE role: the persona's primary role (first entry of knowledgebase/ui/<persona>.json `roles`).
    The other entries are only extra *matching* roles for the phone (e.g. pharmacist + Inventory Dispensing, which
    roles v11 no longer assigns: SEC-0401 Get Users), so they are never assigned by this tool."""
    if persona not in ctx.personas:
        raise Refused(f"unknown persona {persona!r}; known: {', '.join(sorted(ctx.personas))}")
    return ctx.personas[persona][:1]


def cmd_add(ctx):
    a = ctx.args
    _need_approval(a)
    if not USERNAME_RX.match(a.username or ""):
        raise Refused("username must match " + USERNAME_RX.pattern)
    if a.username in PROTECTED_USERNAMES:
        raise Refused("reserved username")
    for v, label in ((a.given, "--given"), (a.family, "--family")):
        if not NAME_RX.match(v or ""):
            raise Refused(f"bad {label}")
    if a.gender not in ("M", "F", "U", "O"):
        raise Refused("--gender must be M, F, U or O")
    if a.location and not UUID_RX.match(a.location):
        raise Refused("--location must be a location uuid")
    if not a.dry_run and not a.temp_password_file:
        raise Refused("--temp-password-file is required (new 600 file outside the repo; hand it to the person securely)")
    attrs, cred_summary = ([], None) if a.no_provider else credential_attributes(a.credential, ctx.cred_types)
    if find_users(ctx.rest, a.username):
        raise Refused(f"username {a.username!r} already exists (retired accounts included; usernames are never reused)")
    names = persona_role_names(ctx, a.persona)
    resolved = resolve_roles(ctx.rest, names)
    admin = admin_gate(resolved, a.username, a.allow_admin, a.confirm_admin, ctx.interactive)
    identifier = a.provider_identifier or a.username.upper()
    plan = {"username": a.username, "persona": a.persona, "roles": names, "roleUuids": [resolved[n]["uuid"] for n in names],
            "provider": not a.no_provider, "providerIdentifier": None if a.no_provider else identifier,
            "location": a.location, "forcePasswordChange": True, "adminGrant": admin, "credentials": cred_summary}
    if a.dry_run:
        ctx.audit.write(ctx.base("add", target=a.username, result="planned", plan=plan))
        ctx.say(f"[dry-run] would add {a.username} as persona {a.persona} -> roles {', '.join(names)}; "
                f"provider {'no' if a.no_provider else identifier}; forced password change at first login")
        return 0, plan
    tp = temp_password()
    write_secret_file(a.temp_password_file, {"username": a.username, "temporaryPassword": tp,
                                             "note": "temporary: change at first sign-in; delete this file after hand-over"})
    approval = _approval_text(ctx, "joiner")
    done = {}
    person_body = {"names": [{"givenName": a.given, "familyName": a.family}], "gender": a.gender}
    try:
        person = ctx.rest.call("POST", "/person", person_body)
        done["person"] = person["uuid"]
        # provider before user: a rejected provider must not burn the username (usernames are never reused)
        if not a.no_provider:
            prov = ctx.rest.call("POST", "/provider", {"person": person["uuid"], "identifier": identifier,
                                                       "attributes": attrs})
            done["provider"] = prov["uuid"]
        props = {FORCE_PROP: "true", APPROVAL_PROP: approval}
        if a.location:
            props["defaultLocation"] = a.location
        # SEC[P2|AUTHN|SEC-1623]: forcePassword=true is enforced only when the authentication module runs with authentication.supportForcedPasswordChange=true and a change-password URL (not configured in this distro), and the O3 phone app has no forced-change screen; until then the temporary password keeps working (owner decision: password policy, TASK-0076)
        user = ctx.rest.call("POST", "/user", {"username": a.username, "password": tp, "person": person["uuid"],
                                               "roles": plan["roleUuids"], "userProperties": props})
        done["user"] = user["uuid"]
    except ApiError as e:
        undo = _undo_add(ctx, done)
        ctx.audit.write(ctx.base("add", target=a.username, result="failed", error=str(e)[:300], created=done, undone=undo))
        ctx.say(f"add failed: {e}; undone: {undo or 'nothing created'}")
        try:
            os.remove(a.temp_password_file)
        except OSError:
            pass
        return 1, {"created": done, "undone": undo}
    rec = ctx.audit.write(ctx.base("add", target=a.username, result="ok", plan=plan, created=done))
    ctx.say(f"added {a.username}: person {done['person']}, user {done['user']}"
            + (f", provider {done['provider']} ({identifier})" if "provider" in done else "")
            + f"; roles {', '.join(names)}; temporary password written to {a.temp_password_file} (not shown)")
    if admin:
        ctx.say("WARNING admin-class grant recorded: " + "; ".join(admin))
    return 0, {"created": done, "audit": rec["prev"]}


def _undo_add(ctx, done):
    """Retire / void what a failed add created. Never purges."""
    undone, reason = [], "amrs_accounts: add failed, undone"
    for kind, path in (("provider", "/provider/"), ("user", "/user/"), ("person", "/person/")):
        if kind in done:
            try:
                ctx.rest.call("DELETE", path + done[kind], query={"reason": reason})
                undone.append(kind)
            except ApiError:
                undone.append(kind + ":FAILED")
    return undone


def _one_user(ctx, username, active=True):
    users = find_users(ctx.rest, username)
    if active:
        users = [u for u in users if not u.get("retired")]
    if not users:
        raise Refused(f"no {'active ' if active else ''}user {username!r}")
    if len(users) > 1:
        raise Refused(f"{len(users)} users match {username!r}")
    return users[0]


REVOKE_PATH = "/agenticmrs/accounts/{}/revoke-sessions"   # episodes >= 1.8.2 (SEC-1624); older modules: 404


def revoke_sessions(ctx, user_uuid):
    """End the user's signed-in sessions (episodes POST accounts/{uuid}/revoke-sessions). Returns True, "missing"
    (module without the endpoint: restart the backend instead) or "failed: HTTP n". Never raises: the account change
    itself is already done and audited."""
    try:
        ctx.rest.call("POST", REVOKE_PATH.format(urllib.parse.quote(user_uuid, safe="")), {})
        return True
    except ApiError as e:
        return "missing" if e.code in (404, 405, 501) else f"failed: HTTP {e.code}"
    except (OSError, ValueError) as e:
        return f"failed: {type(e).__name__}"


def _say_sessions(ctx, revoked):
    if revoked is True:
        ctx.say("signed-in sessions of this user were revoked (they must sign in again)")
        return
    why = ("this backend has no session-revoke endpoint (episodes module before 1.8.2)" if revoked == "missing"
           else f"session revoke {revoked}")
    ctx.say(f"WARNING {why}: sessions already signed in keep the OLD access until sign-out or the 30-min idle timeout "
            "(SEC-1624). For a same-day leaver restart the backend now: docker compose ... restart backend (runbook §4.4)")


def cmd_move(ctx):
    a = ctx.args
    _need_approval(a)
    if a.username in PROTECTED_USERNAMES or a.username == ctx.operator["username"]:
        raise Refused("refused: protected account or the operator itself")
    user = _one_user(ctx, a.username)
    old = sorted(r.get("display") for r in user.get("roles") or [])
    names = persona_role_names(ctx, a.persona)
    resolved = resolve_roles(ctx.rest, names)
    admin = admin_gate(resolved, a.username, a.allow_admin, a.confirm_admin, ctx.interactive)
    plan = {"from": old, "to": names, "persona": a.persona, "adminGrant": admin}
    if a.dry_run:
        ctx.audit.write(ctx.base("move", target=a.username, result="planned", plan=plan))
        ctx.say(f"[dry-run] would move {a.username}: {', '.join(old) or '-'} -> {', '.join(names)}")
        return 0, plan
    # roles only: core REST replaces the WHOLE userProperties map when it is sent (User.setUserProperties), so the tool
    # never sends one on an existing user (SEC-1789); the approval (approver, ticket) is in the hash-chained audit log.
    ctx.rest.call("POST", "/user/" + user["uuid"], {"roles": [resolved[n]["uuid"] for n in names]})
    revoked = revoke_sessions(ctx, user["uuid"])
    ctx.audit.write(ctx.base("move", target=a.username, result="ok", plan=plan, user=user["uuid"],
                             approval=_approval_text(ctx, "mover"), sessionsRevoked=revoked))
    # SEC-1624: the P1 part (sessions of retired / moved users kept working) was confirmed closed by security 2026-12-24
    # (SEC-REVIEW-2026-12-24 "Recheck after 1.8.2"); the residue is tagged on SessionRevokeFilter.mismatch.
    ctx.say(f"moved {a.username}: {', '.join(old) or '-'} -> {', '.join(names)}")
    _say_sessions(ctx, revoked)
    return 0, plan


def _print_work(ctx, w):
    c = w["checked"]
    if not c["links"]:
        ctx.say("  supervised mid-levels / default-cosigner links / pending cosigns / consults / active orders: NOT CHECKED "
                "(episodes < 1.8.4 has no open-work endpoint; set AMRS_ACCOUNTS_SQL_CMD or upgrade the module)")
        return
    ctx.say(f"  supervised mid-levels (supervisor = this provider): {', '.join(w['supervisedMidlevels']) or 'none'}")
    ctx.say(f"  default cosigner for: {', '.join(w['defaultCosignerFor']) or 'none'}")
    if w.get("truncated"):
        ctx.say("  NOTE: a list was cut at the server's limit (500 rows); more items exist")
    for k, label in (("pendingCosigns", "pending cosigns awaiting them"), ("pendingSubmitted", "their submitted orders still pending/returned"),
                     ("openConsults", "open consults (assignee, consultant or requester)")):
        ctx.say(f"  {label}: {len(w[k])}" + "".join(f"\n    {r['uuid']} {r['status']} {r['date']}" for r in w[k]))
    ctx.say(f"  active orders where they are the orderer: {w['activeOrdersAsOrderer']}")


def cmd_open_work(ctx):
    user = _one_user(ctx, ctx.args.username, active=False)
    provs = providers_for_person(ctx.rest, (user.get("person") or {}).get("uuid"))
    w = open_work(ctx.rest, ctx.sql, user["uuid"], [p["uuid"] for p in provs])
    ctx.audit.write(ctx.base("open-work", target=ctx.args.username, result="ok", openWorkItems=open_work_count(w),
                             openWorkSource=w["checked"]["source"]))
    ctx.say(f"open work for {ctx.args.username} (providers: {', '.join(p['identifier'] or p['uuid'] for p in provs) or 'none'}):")
    _print_work(ctx, w)
    return (1 if open_work_count(w) else 0), w


def cmd_retire(ctx):
    a = ctx.args
    _need_approval(a)
    if a.username in PROTECTED_USERNAMES or a.username == ctx.operator["username"]:
        raise Refused("refused: protected account or the operator itself")
    found = find_users(ctx.rest, a.username)
    if found and all(u.get("retired") for u in found) and len(found) == 1:
        ctx.say(f"{a.username} is already retired; nothing to do")
        ctx.audit.write(ctx.base("retire", target=a.username, result="already-retired"))
        return 0, {}
    user = _one_user(ctx, a.username)
    provs = [p for p in providers_for_person(ctx.rest, (user.get("person") or {}).get("uuid")) if not p.get("retired")]
    w = open_work(ctx.rest, ctx.sql, user["uuid"], [p["uuid"] for p in provs])
    ctx.say(f"leaver {a.username}: open work to reassign:")
    _print_work(ctx, w)
    reason = _approval_text(ctx, "leaver" + (f" ({a.reason})" if a.reason else ""))
    plan = {"user": user["uuid"], "providers": [p["uuid"] for p in provs], "stripRoles": a.strip_roles,
            "openWorkItems": open_work_count(w), "openWorkSource": w["checked"]["source"]}
    if a.dry_run:
        ctx.audit.write(ctx.base("retire", target=a.username, result="planned", plan=plan))
        ctx.say(f"[dry-run] would scramble the password, {'strip roles, ' if a.strip_roles else ''}retire user "
                f"{user['uuid']} and {len(provs)} provider(s); never purge")
        return 0, plan
    steps = {}
    try:
        ctx.rest.call("POST", "/password/" + user["uuid"], {"newPassword": temp_password(24)})
        steps["passwordScrambled"] = True
    except ApiError as e:
        steps["passwordScrambled"] = f"failed: HTTP {e.code}"
    if a.strip_roles:
        ctx.rest.call("POST", "/user/" + user["uuid"], {"roles": []})   # roles only, never the properties map (SEC-1789)
        steps["rolesStripped"] = sorted(r.get("display") for r in user.get("roles") or [])
    ctx.rest.call("DELETE", "/user/" + user["uuid"], query={"reason": reason})   # retire: no ?purge, ever
    steps["userRetired"] = True
    steps["providersRetired"] = []
    for p in provs:
        ctx.rest.call("DELETE", "/provider/" + p["uuid"], query={"reason": reason})
        steps["providersRetired"].append(p["uuid"])
    steps["sessionsRevoked"] = revoke_sessions(ctx, user["uuid"])
    ctx.audit.write(ctx.base("retire", target=a.username, result="ok", plan=plan, steps=steps))
    ctx.say(f"retired {a.username} (user {user['uuid']}, providers {', '.join(steps['providersRetired']) or 'none'}); "
            f"password scrambled: {steps['passwordScrambled']}. New sign-ins are refused now.")
    _say_sessions(ctx, steps["sessionsRevoked"])
    if open_work_count(w):
        ctx.say(f"REASSIGN {open_work_count(w)} open item(s) listed above today (runbook §4.4)")
    return 0, {"steps": steps, "openWork": w}


def list_accounts(rest):
    users = get_all(rest, "/user", {"includeAll": "true",
                                     "v": "custom:(uuid,username,systemId,retired,person:(uuid,display),roles:(display))"})
    provs = get_all(rest, "/provider", {"includeAll": "true", "v": "custom:(uuid,identifier,retired,person:(uuid))"})
    by_person = {}
    for p in provs:
        by_person.setdefault((p.get("person") or {}).get("uuid"), []).append(p)
    rows = []
    for u in users:
        pid = (u.get("person") or {}).get("uuid")
        ps = by_person.get(pid, [])
        rows.append({"username": u.get("username") or u.get("systemId"), "uuid": u.get("uuid"),
                     "name": (u.get("person") or {}).get("display"), "retired": bool(u.get("retired")),
                     "roles": sorted(r.get("display") for r in u.get("roles") or []),
                     "provider": [p.get("identifier") for p in ps if not p.get("retired")],
                     "providerRetired": [p.get("identifier") for p in ps if p.get("retired")]})
    return sorted(rows, key=lambda r: (r["retired"], (r["username"] or "")))


def cmd_list(ctx):
    rows = list_accounts(ctx.rest)
    if not ctx.args.include_retired:
        rows = [r for r in rows if not r["retired"]]
    ctx.audit.write(ctx.base("list", result="ok", count=len(rows)))
    if ctx.args.json:
        json.dump(rows, ctx.out, indent=1)
        ctx.say()
    else:
        for r in rows:
            ctx.say(f"  {'RETIRED ' if r['retired'] else ''}{r['username'] or '-':24s} provider={','.join(r['provider']) or '-':16s} "
                    f"roles={', '.join(r['roles']) or '-'}")
        ctx.say(f"{len(rows)} account(s)")
    return 0, rows


def read_staff_csv(path):
    with open(path, newline="") as f:
        rd = csv.DictReader(f)
        need = {"username", "full_name", "persona", "status"}
        if not need <= set(rd.fieldnames or []):
            raise Refused(f"staff CSV needs columns {', '.join(sorted(need))}")
        out = {}
        for row in rd:
            u = (row.get("username") or "").strip().lower()
            if u:
                out[u] = {k: (v or "").strip() for k, v in row.items()}
        return out


def review(rows, staff, personas, system_accounts):
    """Findings for the quarterly access review. Pure function (unit-tested)."""
    findings = []
    active = {(r["username"] or "").lower(): r for r in rows if not r["retired"] and r["username"]}
    admin_roles = ADMIN_ROLE_NAMES
    for u, r in sorted(active.items()):
        s = staff.get(u)
        if u in system_accounts:
            findings.append(("system-account", u, "system account: confirm owner and need (not in the staff list)"))
            continue
        if not s:
            findings.append(("orphan", u, "active account with no staff record: retire or justify"))
            continue
        if s["status"].lower() != "active":
            findings.append(("leaver-active", u, f"staff status {s['status']!r} but the account is active: retire today"))
            continue
        want = sorted(personas.get(s["persona"], [])[:1])  # the one assigned role (persona_role_names)
        if not want:
            findings.append(("unknown-persona", u, f"staff persona {s['persona']!r} not in knowledgebase/ui"))
        elif want != r["roles"]:
            findings.append(("role-mismatch", u, f"roles {r['roles']} != persona {s['persona']} {want}"))
        if set(r["roles"]) & admin_roles and s["persona"] != "admin":
            findings.append(("admin-role", u, f"holds admin-class role(s) {sorted(set(r['roles']) & admin_roles)}"))
        if not r["provider"]:
            findings.append(("no-provider", u, "no active provider record (cannot order / sign / cosign)"))
    for u, s in sorted(staff.items()):
        if s["status"].lower() == "active" and u not in active:
            findings.append(("missing-account", u, "staff is active but has no active account"))
    return findings


def cmd_review(ctx):
    a = ctx.args
    staff = read_staff_csv(a.staff)
    system = {x.strip().lower() for x in (a.system_accounts or "").split(",") if x.strip()} | {ctx.operator["username"].lower()}
    rows = list_accounts(ctx.rest)
    f = review(rows, staff, ctx.personas, system)
    ctx.audit.write(ctx.base("review", result="ok", accounts=sum(1 for r in rows if not r["retired"]), staff=len(staff),
                             findings={k: sum(1 for x in f if x[0] == k) for k in sorted({x[0] for x in f})}))
    if a.json:
        json.dump([{"kind": k, "username": u, "detail": d} for k, u, d in f], ctx.out, indent=1)
        ctx.say()
    else:
        for k, u, d in f:
            ctx.say(f"  {k:16s} {u:24s} {d}")
        ctx.say(f"review: {len(f)} finding(s); {sum(1 for r in rows if not r['retired'])} active account(s); "
                f"{len(staff)} staff row(s)")
    blocking = [x for x in f if x[0] != "system-account"]
    return (1 if blocking else 0), f


# ── CLI ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def parser():
    p = argparse.ArgumentParser(prog="amrs_accounts", description="Audited account add / move / retire / review (TASK-0076)")
    p.add_argument("--base-url", default=os.environ.get("AMRS_URL", "http://localhost/openmrs"))
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--approved-by", help="who approved this change (required for add / move / retire)")
    p.add_argument("--ticket", help="HR / change ticket reference")
    p.add_argument("--audit-log", default=os.environ.get("AMRS_ACCOUNTS_AUDIT_LOG", DEFAULT_AUDIT))
    p.add_argument("--json", action="store_true")
    p.add_argument("--dev-admin-operator", action="store_true",
                   help="LOCAL DEV ONLY: allow a superuser operator (admin) against localhost")
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("add")
    s.add_argument("--username", required=True)
    s.add_argument("--given", required=True)
    s.add_argument("--family", required=True)
    s.add_argument("--gender", default="U")
    s.add_argument("--persona", required=True, help="knowledgebase/ui persona id (doctor, nurse, midlevel, ...)")
    s.add_argument("--provider-identifier")
    s.add_argument("--no-provider", action="store_true")
    s.add_argument("--credential", action="append", metavar="KEY=VALUE",
                   help="provider credential (knowledgebase/credentialing/attribute-types.json keys); repeat")
    s.add_argument("--location", help="login location uuid (ward-scoped personas)")
    s.add_argument("--temp-password-file", help="new 600 file that receives the temporary password")
    s.add_argument("--allow-admin", action="store_true")
    s.add_argument("--confirm-admin", help="the phrase 'GRANT ADMIN <username>' (else asked on a terminal)")
    s = sub.add_parser("move")
    s.add_argument("--username", required=True)
    s.add_argument("--persona", required=True)
    s.add_argument("--allow-admin", action="store_true")
    s.add_argument("--confirm-admin")
    s = sub.add_parser("retire")
    s.add_argument("--username", required=True)
    s.add_argument("--reason", help="short reason, e.g. leaver / suspension (no health details)")
    s.add_argument("--strip-roles", action="store_true")
    s = sub.add_parser("open-work")
    s.add_argument("--username", required=True)
    s = sub.add_parser("list")
    s.add_argument("--include-retired", action="store_true")
    s = sub.add_parser("review")
    s.add_argument("--staff", required=True, help="staff CSV: username,full_name,persona,status[,end_date]")
    s.add_argument("--system-accounts", default="admin,daemon")
    return p


COMMANDS = {"add": cmd_add, "move": cmd_move, "retire": cmd_retire, "open-work": cmd_open_work, "list": cmd_list,
            "review": cmd_review}


def main(argv=None, rest_factory=Rest, env=None, out=None):
    args = parser().parse_args(argv)
    out = out or sys.stdout
    try:
        args.base_url = check_base_url(args.base_url)
        user, pw = load_credentials(env)
        rest = rest_factory(args.base_url, user, pw)
        del pw
        op = check_operator(operator_session(rest), args.base_url, args.dev_admin_operator)
        if op["devAdminOperator"]:
            print("NOTE: running as the dev superuser (--dev-admin-operator, localhost only); production uses the "
                  "service account", file=sys.stderr)
        ctx = Ctx(rest, Audit(args.audit_log), op, args, out=out, sql=sql_reader_from_env(env),
                  interactive=sys.stdin.isatty())
        try:
            code, _ = COMMANDS[args.cmd](ctx)
        except Refused as e:
            ctx.audit.write(ctx.base(args.cmd, target=getattr(args, "username", None), result="refused", error=str(e)[:300]))
            raise
        return code
    except Refused as e:
        print(f"REFUSED: {e}", file=sys.stderr)
        return 2
    except ApiError as e:
        print(f"API error: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
