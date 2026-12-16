# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0056: phone-size Smoother fonts (src/styles/smoother/fonts/README.md).

Usage: python subset-fonts.py src/styles/smoother/fonts/source src/styles/smoother/fonts [variant]
(input: the TASK-0010 builds Inter-VF.woff2 and Fraunces-VF.woff2, kept in fonts/source, not served)
Needs fontTools + brotli (pip install fonttools brotli). Writes <Family>-<script>.woff2 for the `latin` and
`latin-ext` unicode-range splits declared in tokens.css, after limiting the variation axes to what the CSS uses.
"""
import io
import os
import sys

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

# Keep in step with the unicode-range lines in src/styles/smoother/tokens.css.
RANGES = {
    # Basic Latin, Latin-1, the few Latin-ext letters English/Indian names use most, punctuation, super/subscripts
    # (SpO2), currency (₹ €), ™, arrows, minus, division slash, BOM, replacement char
    'latin': 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+2070-209F,U+20A0-20CF,'
    'U+2122,U+2190-2199,U+2212,U+2215,U+FEFF,U+FFFD',
    # Latin Extended-A/B and Additional (names with diacritics); only downloaded when such a letter is on screen
    'latin-ext': 'U+0100-0130,U+0132-0151,U+0154-024F,U+1E00-1EFF',
}

# Axis limits per family: only what the CSS asks for (Inter font-weight 400-700; Fraunces 500/600 with
# font-variation-settings 'SOFT' 100 and 'opsz' 24/48/72, or no settings at 20 px in the forms title).
# 'keep-opsz' = Inter with its opsz axis (measured: Inter latin 56 kB instead of 36 kB).
VARIANTS = {
    'final': {
        # Inter: text optical size (opsz 14; the largest Inter text is 22 px), weights 400-700. Not 300: it would add
        # 10 kB (+28 %) for Carbon's light headings on the desktop "Full system" pages only, which then show at 400.
        'Inter-VF': {'wght': (400, 700), 'opsz': 14},
        # Fraunces: weights 500-600, opsz 24-72, SOFT 100 (every display use sets SOFT 100)
        'Fraunces-VF': {'wght': (500, 600), 'opsz': (24, 72), 'SOFT': 100},
    },
    'keep-opsz': {
        'Inter-VF': {'wght': (400, 700)},
        'Fraunces-VF': {'wght': (400, 700), 'opsz': (14, 72), 'SOFT': 100},
    },
}

def parse_ranges(spec):
    out = []
    for part in spec.split(','):
        part = part.strip().replace('U+', '')
        if '-' in part:
            a, b = part.split('-')
            out.extend(range(int(a, 16), int(b, 16) + 1))
        else:
            out.append(int(part, 16))
    return out


def main():
    src, dst = sys.argv[1], sys.argv[2]
    variant = sys.argv[3] if len(sys.argv) > 3 else 'final'
    os.makedirs(dst, exist_ok=True)
    for name, limits in VARIANTS[variant].items():
        # instance once (fully loaded: a lazy gvar breaks the instancer), then subset a fresh copy per script
        font = TTFont(os.path.join(src, name + '.woff2'), lazy=False)
        font = instancer.instantiateVariableFont(font, limits, updateFontNames=False)
        buf = io.BytesIO()
        font.flavor = None
        font.save(buf)
        family = name.replace('-VF', '')
        for script, spec in RANGES.items():
            opts = subset.Options()
            opts.flavor = 'woff2'
            # default features (kern, liga, calt, locl, marks ...) + tabular / lining figures (vitals, lists)
            opts.layout_features = opts.layout_features + ['tnum', 'lnum']
            opts.name_IDs = ['*']
            opts.name_languages = ['*']
            opts.notdef_outline = True
            sub = subset.Subsetter(opts)
            sub.populate(unicodes=parse_ranges(spec))
            buf.seek(0)
            f = TTFont(buf, lazy=False)
            sub.subset(f)
            out = os.path.join(dst, f'{family}-{script}.woff2')
            f.flavor = 'woff2'
            f.save(out)
            print(out, os.path.getsize(out), len(f.getBestCmap()), 'codepoints')

if __name__ == '__main__':
    main()
