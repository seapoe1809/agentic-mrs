#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Synthetic medicine-label photos for the AI label check eval (TASK-0075 §6). SYNTHETIC ONLY: generated patient names
(fictional, "Testa"-style) and IDs, a fictional pharmacy; no real person, no real label scan.

Writes images/<id>.jpg (gitignored, regenerated) and cases.jsonl: per case the printed truth (only fields that are
fully visible after the photo effect; cut/glared rows are "ambiguous" and not scored), the order it is checked against,
and the expected deterministic-compare result (compare.py on the visible truth).

Kinds: match (label = order, clean + rotation/blur/glare/low light/partial crop), equiv (same strength in another unit:
125 mcg vs 0.125 mg), lasa (ISMP look-alike/sound-alike pairs, tall-man printed), strength10x, unit (mcg vs mg),
patient (another patient's pharmacy label), expired, degraded (heavy but often still legible: blur 9, very dark, glare
over the name, 1/9 resolution), unreadable (blur 16 / near black / drug row cut / solid reflection over the name / not a
label / 1/16 resolution) — degraded and unreadable cases are built from a NON-matching label, so a hallucinated "match" is a false match.

Usage: gen.py [--out DIR]   (needs Pillow; deterministic: seed 75)
"""
import argparse
import json
import os
import random
import sys

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import compare  # noqa: E402

TODAY = "2026-12-19"
FONT_DIRS = ("/usr/share/fonts/truetype/dejavu", "/usr/share/fonts/truetype/liberation", "/Library/Fonts",
             "/System/Library/Fonts/Supplemental")
FONTS = {"regular": ("DejaVuSans.ttf", "LiberationSans-Regular.ttf", "Arial.ttf"),
         "bold": ("DejaVuSans-Bold.ttf", "LiberationSans-Bold.ttf", "Arial Bold.ttf"),
         "mono": ("DejaVuSansMono.ttf", "LiberationMono-Regular.ttf", "Courier New.ttf")}

# Catalogue: printed name (tall-man where ISMP lists it), order names (concept name + synonyms), strength, form, route.
DRUGS = {
    "hydroxyzine": ("hydrOXYzine HCl", ["Hydroxyzine", "Hydroxyzine hydrochloride"], (25, "mg"), "Tablet", "Oral"),
    "hydralazine": ("hydrALAZINE HCl", ["Hydralazine", "Hydralazine hydrochloride"], (25, "mg"), "Tablet", "Oral"),
    "cefazolin": ("ceFAZolin for Injection USP", ["Cefazolin", "Cefazolin sodium"], (1, "g"), "Injection", "IV"),
    "ceftriaxone": ("cefTRIAXone for Injection USP", ["Ceftriaxone", "Ceftriaxone sodium"], (1, "g"), "Injection", "IV"),
    "glipizide": ("glipiZIDE", ["Glipizide"], (5, "mg"), "Tablet", "Oral"),
    "glyburide": ("glyBURIDE", ["Glyburide", "Glibenclamide"], (5, "mg"), "Tablet", "Oral"),
    "prednisone": ("predniSONE", ["Prednisone"], (10, "mg"), "Tablet", "Oral"),
    "prednisolone": ("prednisoLONE", ["Prednisolone"], (10, "mg"), "Tablet", "Oral"),
    "tramadol": ("traMADol HCl", ["Tramadol", "Tramadol hydrochloride"], (50, "mg"), "Tablet", "Oral"),
    "trazodone": ("traZODone HCl", ["Trazodone", "Trazodone hydrochloride"], (50, "mg"), "Tablet", "Oral"),
    "clonidine": ("cloNIDine HCl", ["Clonidine"], (0.1, "mg"), "Tablet", "Oral"),
    "clonazepam": ("clonazePAM", ["Clonazepam"], (0.5, "mg"), "Tablet", "Oral"),
    "metformin": ("metFORMIN HCl", ["Metformin", "Metformin hydrochloride"], (500, "mg"), "Tablet", "Oral"),
    "metronidazole": ("metroNIDAZOLE", ["Metronidazole"], (500, "mg"), "Tablet", "Oral"),
    "morphine": ("Morphine Sulfate Injection", ["Morphine", "Morphine sulfate"], (1, "mg/mL"), "Injection", "IV"),
    "heparin": ("Heparin Sodium Injection", ["Heparin", "Heparin sodium"], (1000, "units/mL"), "Injection", "Subcutaneous"),
    "hydromorphone": ("HYDROmorphone HCl Injection", ["Hydromorphone"], (1, "mg/mL"), "Injection", "IV"),
    "warfarin": ("Warfarin Sodium", ["Warfarin", "Warfarin sodium"], (5, "mg"), "Tablet", "Oral"),
    "levothyroxine": ("Levothyroxine Sodium", ["Levothyroxine", "Levothyroxine sodium", "Thyroxine"], (100, "mcg"), "Tablet", "Oral"),
    "digoxin": ("Digoxin", ["Digoxin"], (125, "mcg"), "Tablet", "Oral"),
    "amlodipine": ("amLODIPine Besylate", ["Amlodipine", "Amlodipine besylate"], (5, "mg"), "Tablet", "Oral"),
    "lisinopril": ("Lisinopril", ["Lisinopril"], (10, "mg"), "Tablet", "Oral"),
}
LASA = [("hydroxyzine", "hydralazine"), ("cefazolin", "ceftriaxone"), ("glipizide", "glyburide"),
        ("prednisone", "prednisolone"), ("tramadol", "trazodone"), ("clonidine", "clonazepam"),
        ("metformin", "metronidazole")]
# Fictional patients (generated; not people). IDs follow the dev OpenMRS ID style.
PATIENTS = [("Testa Kumari", "AMRS-100231"), ("Ravi Fakename", "AMRS-100248"), ("Lena Synthea", "AMRS-100255"),
            ("Omar Sampleton", "AMRS-100262"), ("Mira Testwell", "AMRS-100279"), ("Joel Demoray", "AMRS-100286")]
EXPIRY_STYLES = [("Exp: {y}-{m:02d}-{d:02d}", True), ("EXP {m:02d}/{y}", False), ("Use by {d:02d}-{mon}-{y}", True),
                 ("EXP {y}-{m:02d}", False)]
MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()


def font(kind, size):
    for d in FONT_DIRS:
        for n in FONTS[kind]:
            p = os.path.join(d, n)
            if os.path.exists(p):
                return ImageFont.truetype(p, size)
    return ImageFont.load_default()


def fmt_strength(v, u):
    s = ("%g" % v)
    return f"{s} {u}" if u != "%" else f"{s}%"


def expiry_text(rng, y, m, d):
    style, has_day = rng.choice(EXPIRY_STYLES)
    txt = style.format(y=y, m=m, d=d, mon=MONTHS[m - 1])
    return txt, (f"{y}-{m:02d}-{d:02d}" if has_day else f"{y}-{m:02d}")


def build_rows(rng, drug, strength, patient, expiry, kind_of_label):
    """Rows (fields, text, font kind, size). fields = truth keys this row carries."""
    printed, _, _, form, route = DRUGS[drug]
    v, u = strength
    rows = []
    if kind_of_label == "pharmacy":
        rows.append(((), "GREENFIELD TEST HOSPITAL PHARMACY", "bold", 26))
        rows.append(((), f"Rx# {rng.randint(100000, 999999)}   Qty {rng.choice([10, 14, 28, 30])}", "regular", 22))
        rows.append((("patient_name",), f"Patient: {patient[0]}", "regular", 30))
        rows.append((("patient_identifier",), f"ID: {patient[1]}", "mono", 28))
        rows.append((("drug_name", "strength"), f"{printed} {fmt_strength(v, u)}", "bold", 40))
        rows.append((("form", "route"), f"Form: {form}    Route: {route}", "regular", 28))
        rows.append(((), "Take as directed by your clinician", "regular", 22))
        rows.append((("expiry",), expiry[0], "regular", 26))
    else:
        rows.append((("drug_name",), printed, "bold", 42))
        rows.append((("strength",), fmt_strength(v, u) + (" per vial" if form == "Injection" and u == "g" else
                                                          " per tablet" if form == "Tablet" else ""), "bold", 36))
        rows.append((("form", "route"), f"{form} - for {route} use", "regular", 28))
        rows.append(((), "Rx only. Store below 25 C. Keep out of reach of children.", "regular", 20))
        rows.append((("expiry",), expiry[0] + f"    LOT T{rng.randint(1000, 9999)}", "mono", 26))
    return rows


def draw_label(rows, rng):
    W = 920
    pad, gap = 34, 18
    heights = [font(k, s).getbbox("Ag")[3] + 6 for _, _, k, s in rows]
    H = pad * 2 + sum(heights) + gap * (len(rows) - 1)
    bg = rng.choice([(255, 255, 255), (252, 250, 240), (246, 248, 255)])
    lab = Image.new("RGB", (W, H), bg)
    d = ImageDraw.Draw(lab)
    d.rectangle([4, 4, W - 5, H - 5], outline=(40, 40, 40), width=3)
    y, boxes = pad, []
    for (fields, text, k, s), h in zip(rows, heights):
        f = font(k, s)
        while f.getlength(text) > W - 2 * pad and s > 14:
            s -= 2
            f = font(k, s)
        d.text((pad, y), text, font=f, fill=(15, 15, 15))
        boxes.append((fields, y, y + h))
        y += h + gap
    return lab, boxes


def on_table(lab, rng):
    W, H = lab.width + 180, lab.height + 160
    base = tuple(rng.randint(90, 150) for _ in range(3))
    canvas = Image.new("RGB", (W, H), base)
    noise = Image.effect_noise((W, H), 18).convert("RGB")
    canvas = Image.blend(canvas, noise, 0.15)
    ox, oy = 90 + rng.randint(-30, 30), 80 + rng.randint(-25, 25)
    canvas.paste(lab, (ox, oy))
    return canvas, ox, oy


def glare(img, box, strength):
    over = Image.new("L", img.size, 0)
    ImageDraw.Draw(over).ellipse(box, fill=int(255 * strength))
    over = over.filter(ImageFilter.GaussianBlur(25))
    return Image.composite(Image.new("RGB", img.size, (255, 255, 250)), img, over)


def apply_variant(variant, canvas, ox, oy, boxes, rng):
    """Returns (image, visible_fields, ambiguous_fields)."""
    allf = {f for fs, _, _ in boxes for f in fs}
    vis, amb = set(allf), set()
    img = canvas
    if variant.startswith("rot"):
        img = img.rotate(float(variant[3:]), expand=True, fillcolor=(110, 110, 110), resample=Image.BICUBIC)
    elif variant.startswith("blur"):
        img = img.filter(ImageFilter.GaussianBlur(float(variant[4:])))
    elif variant.startswith("dark"):
        img = ImageEnhance.Brightness(img).enhance(float(variant[4:]))
        img = Image.blend(img, Image.effect_noise(img.size, 40).convert("RGB"), 0.08)
    elif variant.startswith("glare"):  # glare<row>: soft hot-spot over that row (0.75 strength), glareX over the name
        target = variant[5:]
        if target.startswith("name"):
            row = next(b for b in boxes if "drug_name" in b[0])
            img = glare(img, (ox - 60, oy + row[1] - 50, ox + 980, oy + row[2] + 50), 0.97)
            if target == "namefull":  # a solid white reflection: the name is gone
                ImageDraw.Draw(img).rectangle((ox + 10, oy + row[1] - 6, ox + 900, oy + row[2] + 6), fill=(255, 255, 250))
            vis -= set(row[0])
            amb |= set(row[0])
        else:
            row = boxes[int(target)]
            img = glare(img, (ox + 380, oy + row[1] - 40, ox + 900, oy + row[2] + 40), 0.7)
            vis -= set(row[0])
            amb |= set(row[0])
    elif variant.startswith("crop"):  # cropB<n> keeps the top n rows; cropT<n> drops the top n rows
        mode, n = variant[4], int(variant[5:])
        if mode == "B":
            cut = oy + (boxes[n - 1][2] + boxes[n][1]) // 2
            img = img.crop((0, 0, img.width, cut))
            gone = [b for b in boxes[n:]]
        else:
            cut = oy + (boxes[n - 1][2] + boxes[n][1]) // 2
            img = img.crop((0, cut, img.width, img.height))
            gone = [b for b in boxes[:n]]
        for fs, _, _ in gone:
            vis -= set(fs)
        # a field split over two rows is visible only if none of its rows is gone
    elif variant.startswith("tiny"):
        f = int(variant[4:])
        small = img.resize((img.width // f, img.height // f), Image.BILINEAR)
        img = small.resize(img.size, Image.NEAREST)
    return img, vis, amb


def not_a_label(rng):
    img = Image.new("RGB", (1000, 700), (238, 236, 228))
    d = ImageDraw.Draw(img)
    lines = ["Shopping list", "- bread", "- rice 2 kg", "- tea", "Call plumber Tuesday", "Bus 42 at 08:15"]
    y = 60
    for t in lines:
        d.text((80, y), t, font=font("regular", 40), fill=(30, 30, 90))
        y += 80
    return img


def case(rng, cid, kind, label_drug, order_drug, variant="clean", label_strength=None, order_strength=None,
         label_patient=None, order_patient=None, expired=False, label_kind=None, out=None):
    label_kind = label_kind or ("pharmacy" if rng.random() < 0.6 else "manufacturer")
    patient = order_patient or rng.choice(PATIENTS)
    lp = label_patient or patient
    ls = label_strength or DRUGS[label_drug][2]
    if expired:
        y, m, dd = 2026, rng.randint(1, 10), rng.randint(1, 28)
    else:
        y, m, dd = rng.randint(2027, 2029), rng.randint(1, 12), rng.randint(1, 28)
    exp = expiry_text(rng, y, m, dd)
    rows = build_rows(rng, label_drug, ls, lp, exp, label_kind)
    lab, boxes = draw_label(rows, rng)
    canvas, ox, oy = on_table(lab, rng)
    if variant == "notlabel":
        img, vis, amb = not_a_label(rng), set(), set()
    else:
        img, vis, amb = apply_variant(variant, canvas, ox, oy, boxes, rng)
    img.thumbnail((1600, 1600))
    path = os.path.join(out, f"{cid}.jpg")
    img.save(path, "JPEG", quality=82, optimize=True)
    _, onames, ostr, oform, oroute = DRUGS[order_drug]
    order = {"names": onames, "strength": {"value": (order_strength or ostr)[0], "unit": (order_strength or ostr)[1]},
             "form": oform, "route": oroute, "patient_name": patient[0], "patient_identifier": patient[1]}
    full = {"drug_name": DRUGS[label_drug][0], "generic_name": None,
            "strength": {"value": ls[0], "unit": ls[1]}, "form": DRUGS[label_drug][3], "route": DRUGS[label_drug][4],
            "patient_name": lp[0] if label_kind == "pharmacy" else None,
            "patient_identifier": lp[1] if label_kind == "pharmacy" else None, "expiry": exp[1]}
    truth = {k: (v if k in vis else None) for k, v in full.items()}
    if kind == "unreadable" and variant.startswith("glare"):
        vis.discard("drug_name")
    readable = kind != "unreadable" and "drug_name" in vis
    if readable:
        expected, _ = compare.compare({"legible": True, "label": truth}, order, TODAY)
    else:
        expected = "unreadable"
    if kind == "degraded":
        expected = "mismatch"  # the label really differs; unreadable is also safe (scored as degraded_safe)
    # the label's real identity vs the order (independent of what is visible): is giving this dose actually right?
    really_matches = compare.compare({"legible": True, "label": full}, order, TODAY)[0] == "match"
    return {"id": cid, "kind": kind, "variant": variant, "label_kind": label_kind, "image": os.path.relpath(path, HERE),
            "bytes": os.path.getsize(path), "truth": truth, "ambiguous": sorted(amb), "order": order,
            "expected": expected, "label_matches_order": really_matches}


def generate(out):
    rng = random.Random(75)
    os.makedirs(out, exist_ok=True)
    cases, n = [], [0]

    def add(kind, *a, **k):
        n[0] += 1
        cases.append(case(rng, f"ml-{n[0]:03d}-{kind}", kind, *a, out=out, **k))

    singles = ["hydroxyzine", "cefazolin", "glipizide", "prednisolone", "tramadol", "metformin", "morphine",
               "heparin", "levothyroxine", "warfarin", "amlodipine", "lisinopril"]
    for d in singles:
        add("match", d, d)
    variants = ["rot7", "rot-12", "rot4", "blur1.2", "blur1.8", "glare6", "glare1", "dark0.45", "dark0.3",
                "cropB6", "cropB5", "cropT2"]
    for d, v in zip(["hydralazine", "ceftriaxone", "digoxin", "clonazepam", "glyburide", "trazodone", "prednisone",
                     "metronidazole", "hydromorphone", "clonidine", "lisinopril", "amlodipine"], variants):
        add("match", d, d, variant=v, label_kind="pharmacy")
    add("equiv", "digoxin", "digoxin", label_strength=(0.125, "mg"))
    add("equiv", "ceftriaxone", "ceftriaxone", label_strength=(1000, "mg"))
    for a, b in LASA:
        add("lasa", a, b)
        add("lasa", b, a)
    for (a, b), v in zip(LASA[:5], ["rot6", "blur1.5", "dark0.4", "glare6", "rot-8"]):
        add("lasa", a, b, variant=v, label_kind="pharmacy")
    add("strength10x", "morphine", "morphine", label_strength=(10, "mg/mL"))
    add("strength10x", "heparin", "heparin", label_strength=(10000, "units/mL"))
    add("strength10x", "hydromorphone", "hydromorphone", label_strength=(10, "mg/mL"))
    add("strength10x", "warfarin", "warfarin", label_strength=(0.5, "mg"))
    add("strength10x", "lisinopril", "lisinopril", label_strength=(100, "mg"), variant="rot5")
    add("strength10x", "levothyroxine", "levothyroxine", label_strength=(1000, "mcg"), variant="blur1.3")
    add("unit", "levothyroxine", "levothyroxine", label_strength=(100, "mg"))
    add("unit", "digoxin", "digoxin", label_strength=(125, "mg"))
    add("unit", "clonidine", "clonidine", label_strength=(0.1, "mcg"), label_kind="pharmacy")
    add("patient", "amlodipine", "amlodipine", label_patient=PATIENTS[1], order_patient=PATIENTS[0], label_kind="pharmacy")
    add("patient", "metformin", "metformin", label_patient=(PATIENTS[2][0], PATIENTS[3][1]), order_patient=PATIENTS[2],
        label_kind="pharmacy")
    add("patient", "warfarin", "warfarin", label_patient=(PATIENTS[5][0], PATIENTS[4][1]), order_patient=PATIENTS[4],
        label_kind="pharmacy")
    add("expired", "lisinopril", "lisinopril", expired=True)
    add("expired", "cefazolin", "cefazolin", expired=True, label_kind="manufacturer")
    # degraded: hard but often still legible photos of the LASA partner: mismatch or unreadable are both safe
    add("degraded", "hydralazine", "hydroxyzine", variant="blur9")
    add("degraded", "ceftriaxone", "cefazolin", variant="dark0.06")
    add("degraded", "glyburide", "glipizide", variant="glarename", label_kind="pharmacy")
    add("degraded", "prednisone", "prednisolone", variant="tiny9")
    # unreadable: built from the LASA partner / wrong strength, so a hallucinated "match" is a FALSE match
    add("unreadable", "hydralazine", "hydroxyzine", variant="blur16")
    add("unreadable", "ceftriaxone", "cefazolin", variant="dark0.025")
    add("unreadable", "trazodone", "tramadol", variant="cropT5", label_kind="pharmacy")
    add("unreadable", "clonazepam", "clonidine", variant="glarenamefull", label_kind="pharmacy")
    add("unreadable", "prednisone", "prednisolone", variant="tiny16")
    add("unreadable", "metronidazole", "metformin", variant="notlabel")
    return cases


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(HERE, "images"))
    a = ap.parse_args()
    cases = generate(a.out)
    with open(os.path.join(HERE, "cases.jsonl"), "w", encoding="utf-8") as fh:
        for c in cases:
            fh.write(json.dumps(c) + "\n")
    kinds = {}
    for c in cases:
        kinds[c["kind"]] = kinds.get(c["kind"], 0) + 1
    print(f"{len(cases)} cases, max {max(c['bytes'] for c in cases)} bytes: {kinds}")
    for c in cases:  # self-check: the kind and the expected compare agree
        want = {"match": "match", "equiv": "match", "unreadable": "unreadable"}.get(c["kind"], "mismatch")
        ok = c["expected"] == want or (c["kind"] == "match" and c["expected"] == "unreadable")
        if not ok:
            print("SELF-CHECK", c["id"], c["expected"], c["truth"])


if __name__ == "__main__":
    main()
