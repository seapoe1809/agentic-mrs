# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY25 (BUG-0211): synthetic PDF fixtures of a set size (one page "Zzwu synthetic test report" + an
uncompressed filler stream), and a text file named .pdf. No patient data.
usage: python3 -I tests/e2e/tools/verify26_fixtures.py <dir>
(JPEG / PNG fixtures: ImageMagick `convert ... plasma:fractal +noise Gaussian`, see TASK-0064 VERIFY25 notes.)"""
import os
import random
import sys


def pdf(path, size):
    rnd = random.Random(25)
    text = b'BT /F1 18 Tf 72 720 Td (Zzwu synthetic test report - not a real patient) Tj ET'
    objs = [
        b'<< /Type /Catalog /Pages 2 0 R >>',
        b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        b'<< /Length %d >>\nstream\n' % len(text) + text + b'\nendstream',
        b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ]
    head = b'%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'
    base = len(head) + sum(len(o) + 30 for o in objs) + 400
    fill = max(0, size - base)
    objs.append(b'<< /Length %d >>\nstream\n' % fill + bytes(rnd.getrandbits(8) for _ in range(fill)) + b'\nendstream')
    out = bytearray(head)
    offs = []
    for i, o in enumerate(objs, 1):
        offs.append(len(out))
        out += b'%d 0 obj\n' % i + o + b'\nendobj\n'
    x = len(out)
    out += b'xref\n0 %d\n0000000000 65535 f \n' % (len(objs) + 1)
    for o in offs:
        out += b'%010d 00000 n \n' % o
    out += b'trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (len(objs) + 1, x)
    open(path, 'wb').write(out)
    return len(out)


if __name__ == '__main__':
    d = sys.argv[1]
    os.makedirs(d, exist_ok=True)
    for name, size in (('zzwu-0.3mb.pdf', 300_000), ('zzwu-4.5mb.pdf', 4_718_592), ('zzwu-6mb.pdf', 6_291_456)):
        print(name, pdf(os.path.join(d, name), size))
    open(os.path.join(d, 'zzwu-fake.pdf'), 'w').write('Zzwu synthetic text file, not a PDF.\n' * 40)
    print('zzwu-fake.pdf', os.path.getsize(os.path.join(d, 'zzwu-fake.pdf')))
