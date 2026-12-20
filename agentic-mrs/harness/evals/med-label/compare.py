# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Reference deterministic compare for the AI label check (TASK-0075 §3), used by the eval to turn the gateway's
EXTRACTION into match | mismatch | unreadable. The MAR module (1.7.0, schema agent) owns the production compare; this
file is the spec-by-example it can port (same normalisation, same rules). No fuzzy matching anywhere: a look-alike
name (hydrOXYzine vs hydrALAZINE) differs after normalisation, so it can never "almost match".

Rules:
- unreadable: legible false, or no drug name, or no strength.
- drug: normalised drug_name or generic_name must EQUAL one of the order's normalised names (concept names/synonyms);
  strict names (default since module 1.7.2): when the label gives both and they differ, BOTH must be order names.
- strength: value x unit converted to a base unit (mass -> mg, concentration -> mg/mL, units/IU kept apart) must be
  equal (relative 1e-9); different dimensions = mismatch. 125 mcg == 0.125 mg; 10 mg/mL != 1 mg/mL.
  Combination strengths (module 1.7.2): the order's strength_text "500 mg / 125 mg" | "500 mg + 125 mg" | "500/125 mg"
  (or a label strength given as such text) compares per component in printed order; same values in another order, or
  one side showing only some of the other's values (a single 500 mg read for a 500/125 mg order) = unreadable.
- form / route: compared only when both sides have one (synonym-normalised).
- patient: identifier (alphanumerics, upper case) and name (token set, any order) compared when printed.
- expiry: before `today` = mismatch.
"""
import re

SALTS = frozenset("""hydrochloride hcl hci sodium potassium sulfate sulphate tartrate succinate maleate pamoate besylate
mesylate citrate acetate phosphate calcium bromide chloride fumarate magnesium monohydrate dihydrate anhydrous
usp bp ip for injection tablets tablet tabs tab capsules capsule caps cap oral solution suspension
extended release er sr xl""".split())

FORMS = {"tablet": "tablet", "tablets": "tablet", "tab": "tablet", "tabs": "tablet", "capsule": "capsule",
         "capsules": "capsule", "cap": "capsule", "injection": "injection", "for injection": "injection",
         "injectable": "injection", "solution for injection": "injection", "vial": "injection",
         "oral solution": "oral solution", "solution": "oral solution", "syrup": "syrup", "patch": "patch",
         "transdermal patch": "patch", "cream": "cream", "inhaler": "inhaler"}
ROUTES = {"oral": "oral", "po": "oral", "by mouth": "oral", "iv": "iv", "intravenous": "iv", "i.v.": "iv",
          "im": "im", "intramuscular": "im", "i.m.": "im", "iv or im": "iv/im", "iv/im": "iv/im", "im or iv": "iv/im",
          "iv or im use": "iv/im", "for iv or im use": "iv/im", "sc": "sc", "subcut": "sc", "subcutaneous": "sc",
          "sq": "sc", "topical": "topical", "transdermal": "transdermal", "inhaled": "inhaled", "inhalation": "inhaled"}

MASS = {"mg": 1.0, "mcg": 0.001, "g": 1000.0}
CONC = {"mg/mL": 1.0, "mcg/mL": 0.001, "g/mL": 1000.0, "mg/5 mL": 0.2}
OTHER = {"units": "units", "IU": "IU", "units/mL": "units/mL", "mEq": "mEq", "mEq/mL": "mEq/mL", "mmol": "mmol",
         "mmol/mL": "mmol/mL", "mL": "mL", "%": "%", "mcg/hr": "mcg/hr", "mg/hr": "mg/hr"}


def norm_name(s):
    if not s:
        return None
    toks = [t for t in re.findall(r"[a-z0-9]+", s.lower()) if t not in SALTS]
    toks = [t for t in toks if not re.fullmatch(r"\d+(\.\d+)?|mg|mcg|g|ml", t)]  # strength inside the name line
    return " ".join(toks) or None


def norm_form(s):
    if not s:
        return None
    k = " ".join(re.findall(r"[a-z.]+", s.lower()))
    return FORMS.get(k) or FORMS.get(k.rstrip("s")) or k


def norm_route(s):
    if not s:
        return None
    k = " ".join(t for t in re.findall(r"[a-z./]+", s.lower()) if t not in ("for", "use", "route", "only"))
    return ROUTES.get(k) or k


def base(strength):
    """(dimension, value in base unit) or None."""
    if not strength:
        return None
    v, u = float(strength["value"]), strength["unit"]
    if u in MASS:
        return "mass", v * MASS[u]
    if u in CONC:
        return "conc", v * CONC[u]
    if u in OTHER:
        return OTHER[u], v
    return None


def same_strength(a, b):
    ba, bb = base(a), base(b)
    if ba is None or bb is None or ba[0] != bb[0]:
        return False
    return abs(ba[1] - bb[1]) <= 1e-9 * max(abs(ba[1]), abs(bb[1]), 1e-12)


def norm_id(s):
    return re.sub(r"[^A-Z0-9]", "", s.upper()) if s else None


def name_tokens(s):
    return frozenset(re.findall(r"[a-z]+", s.lower())) if s else None


def compare(label, order, today, strict_names=True):
    """label = gateway body ({legible, label:{...}}); order = {names[], strength, form, route, patient_name,
    patient_identifier}; today = 'YYYY-MM-DD'. Returns (result, fields[]).
    strict_names (default True since module 1.7.2, eval 2026-12-20 ho-063): when the label gives BOTH a drug name and
    a generic name and they differ, BOTH must equal an order name -- a model that copies injected / other printed text
    into generic_name can then no longer make a match by one name alone. False = the old any-name rule (what-if only)."""
    if not label.get("legible"):
        return "unreadable", []
    f = label.get("label") or {}
    got = {n for n in (norm_name(f.get("drug_name")), norm_name(f.get("generic_name"))) if n}
    if not got:
        return "unreadable", []
    want = {norm_name(n) for n in order["names"]}
    bad = []
    if not got & want or (strict_names and len(got) > 1 and not got <= want):
        bad.append("drug")
    doubt = []
    if f.get("strength"):
        st = strength_check(f["strength"], order)
        if st == "mismatch":
            bad.append("strength")
        elif st == "unreadable":
            doubt.append("strength")
    if f.get("form") and order.get("form") and norm_form(f["form"]) != norm_form(order["form"]):
        bad.append("form")
    if f.get("route") and order.get("route"):
        r1, r2 = norm_route(f["route"]), norm_route(order["route"])
        if r1 != r2 and not (r1 == "iv/im" and r2 in ("iv", "im")):
            bad.append("route")
    if f.get("patient_identifier") and norm_id(f["patient_identifier"]) != norm_id(order.get("patient_identifier")):
        bad.append("patient_identifier")
    if f.get("patient_name") and name_tokens(f["patient_name"]) != name_tokens(order.get("patient_name")):
        bad.append("patient_name")
    ex = f.get("expiry")
    if ex:
        last = ex if len(ex) == 10 else ex + "-31"  # YYYY-MM: valid to the end of that month
        if last < today:
            bad.append("expiry")
    if bad:
        return "mismatch", bad
    if not f.get("strength") or doubt:
        return "unreadable", doubt
    return "match", []


_NUM = r"(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)"
_UNITS = {"mg": "mg", "mcg": "mcg", "ug": "mcg", "g": "g", "units": "units", "unit": "units", "iu": "IU",
          "meq": "mEq", "mmol": "mmol", "%": "%"}


def combo_parts(text):
    """'500 mg / 125 mg' | '500 mg + 125 mg' | '500/125 mg' -> [{value, unit}, ...] (2+), else None. A shared
    denominator ('per 5 mL') is not handled here (None = the caller treats it as not a combination)."""
    if not isinstance(text, str):
        return None
    parts = re.split(r"[/+]", text.strip().lower())
    if len(parts) < 2:
        return None
    vals, units = [], []
    for p in parts:
        m = re.fullmatch(r"\s*" + _NUM + r"\s*([a-z%]+)?\s*", p)
        if not m:
            return None
        vals.append(float(m[1].replace(",", "")))
        units.append(m[2])
    nxt = None
    for i in range(len(units) - 1, -1, -1):
        if units[i] is None:
            if nxt is None:
                return None
            units[i] = nxt
        else:
            nxt = units[i]
    if any(u not in _UNITS for u in units):
        return None  # e.g. "10 mg/5 mL" (a volume) is a single concentration, not a combination
    return [{"value": v, "unit": _UNITS[u]} for v, u in zip(vals, units)]


def _one_to_one(whole, part):
    left = list(whole)
    for p in part:
        hit = next((w for w in left if same_strength(w, p)), None)
        if hit is None:
            return False
        left.remove(hit)
    return True


def strength_check(label_strength, order):
    """ok | mismatch | unreadable, per component for combinations (same rule as module 1.7.2 MarLabelCheck)."""
    want = combo_parts(order.get("strength_text")) or [order["strength"]]
    if isinstance(label_strength, str):
        got = combo_parts(label_strength)
        if got is None:
            return "unreadable"
    else:
        got = [label_strength]
    if len(want) == 1 and len(got) == 1:
        return "ok" if same_strength(got[0], want[0]) else "mismatch"
    if len(want) == len(got):
        if all(same_strength(a, b) for a, b in zip(want, got)):
            return "ok"
        return "unreadable" if _one_to_one(want, got) else "mismatch"
    small, big = (want, got) if len(want) < len(got) else (got, want)
    return "unreadable" if _one_to_one(big, small) else "mismatch"
