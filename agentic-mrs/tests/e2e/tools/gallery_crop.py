#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""README gallery crops: above-the-fold of the screens spec captures -> docs/screenshots/ (360 px wide).

  python3 tests/e2e/tools/gallery_crop.py docs/design/screens/<date>

Light shots come from phone-390x844-light (or personas/, already viewport size), cropped to the 390x844 viewport and
scaled to 360x779; dark shots from phone-360x800-dark, cropped to 360x800. Synthea / generated data only.
"""
import os, sys
from PIL import Image

LIGHT = {
    'light-00-login': '00-login', 'light-01-today': '01-today', 'light-02-patients': '02-patients', 'light-04-queue': '04-queue',
    'light-09-lab': '09-lab', 'light-10-summary': '10-summary', 'light-11b-chart-assistant': '11b-chart-assistant',
    'light-12-vitals': '12-vitals', 'light-15-orders-new': '15-orders-new', 'light-17-notes-new': '17-notes-new',
    'light-25-checkout': '25-checkout', 'light-26-vitals-history': '26-vitals-history', 'light-27-assistant': '27-assistant',
    'light-30-dispensing': '30-dispensing', 'light-33-ward': '33-ward',
}
PERSONAS = {
    'light-12-manage-queues': 'manage-queues', 'light-13-clerk-note': 'clerk-note', 'light-14-lab-tech-bar': 'lab-tech-bar',
    'light-15-role-gate': 'role-gate', 'light-13-results': 'results-viewport', 'light-16-send-for-cosign': 'send-for-cosign',
    'light-17-awaiting-cosign': 'awaiting-cosign', 'light-18-orders-to-acknowledge': 'orders-to-acknowledge',
    'light-19-supervisor-pick': 'supervisor-pick',
    # Consults & medicines row (ui-tester-screens-mar.spec.ts, 2026-12-20)
    'light-20-consults': 'consults', 'light-21-medicines-due': 'medicines-due', 'light-22-give-dose': 'give-dose',
    'light-23-mark-done': 'mark-done',
}
DARK = {'dark-01-today': '01-today', 'dark-04-queue': '04-queue', 'dark-10-summary': '10-summary', 'dark-11b-chart-assistant': '11b-chart-assistant'}


def crop(src, dst, vw, vh, ow, oh):
    im = Image.open(src).convert('RGB')
    s = im.width / vw  # device scale factor
    im = im.crop((0, 0, im.width, min(im.height, round(vh * s))))
    im.resize((ow, oh), Image.LANCZOS).save(dst, optimize=True)


def main():
    root = sys.argv[1]
    here = os.path.dirname(os.path.abspath(__file__))
    out = os.path.normpath(os.path.join(here, '..', '..', '..', 'docs', 'screenshots'))
    done, missing = [], []
    jobs = [(k, os.path.join(root, 'phone-390x844-light', v + '.png'), 390, 844, 360, 779) for k, v in LIGHT.items()]
    jobs += [(k, os.path.join(root, 'personas', v + '.png'), 390, 844, 360, 779) for k, v in PERSONAS.items()]
    jobs += [(k, os.path.join(root, 'phone-360x800-dark', v + '.png'), 360, 800, 360, 800) for k, v in DARK.items()]
    for name, src, vw, vh, ow, oh in jobs:
        if not os.path.exists(src):
            missing.append(src)
            continue
        crop(src, os.path.join(out, name + '.png'), vw, vh, ow, oh)
        done.append(name)
    print(f'{len(done)} written to {out}; missing: {missing or "none"}')


if __name__ == '__main__':
    main()
