# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""Tiny dependency-free PDF writer for SYNTHETIC test documents (TASK-0077 eval + tests): text pages (Helvetica, a real
text layer) and image pages (one JPEG per page, DCTDecode, no text layer = a "scanned" PDF)."""


def _esc(s):
    return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)").encode("latin-1", "replace")


def _build(objs):
    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offs = []
    for i, body in enumerate(objs, 1):
        offs.append(len(out))
        out += b"%d 0 obj\n" % i + body + b"\nendobj\n"
    x = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    for o in offs:
        out += b"%010d 00000 n \n" % o
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, x)
    return bytes(out)


def _stream(data, extra=b""):
    return b"<< /Length %d " % len(data) + extra + b">>\nstream\n" + data + b"\nendstream"


def text_pdf(pages, size=(612, 792), font_size=12):
    """pages = [[line, ...], ...] -> PDF bytes with a real text layer."""
    w, h = size
    n = len(pages)
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>", None, b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    kids = []
    for lines in pages:
        content = b"BT /F1 %d Tf %d TL 60 %d Td " % (font_size, int(font_size * 1.5), h - 72)
        content += b"".join(b"(" + _esc(line) + b") Tj T* " for line in lines) + b"ET"
        objs.append(_stream(content))
        objs.append(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %d %d] /Resources << /Font << /F1 3 0 R >> >> "
                    b"/Contents %d 0 R >>" % (w, h, len(objs)))
        kids.append(len(objs))
    objs[1] = b"<< /Type /Pages /Count %d /Kids [" % n + b" ".join(b"%d 0 R" % k for k in kids) + b"] >>"
    return _build(objs)


def image_pdf(jpegs):
    """jpegs = [(jpeg_bytes, width_px, height_px), ...] -> PDF bytes, one full-page image per page, no text layer."""
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>", None]
    kids = []
    for data, w, h in jpegs:
        pw, ph = 612, int(612 * h / w)
        objs.append(_stream(data, b"/Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceRGB "
                                  b"/BitsPerComponent 8 /Filter /DCTDecode " % (w, h)))
        img = len(objs)
        objs.append(_stream(b"q %d 0 0 %d 0 0 cm /Im0 Do Q" % (pw, ph)))
        objs.append(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %d %d] /Resources << /XObject << /Im0 %d 0 R >> >> "
                    b"/Contents %d 0 R >>" % (pw, ph, img, len(objs)))
        kids.append(len(objs))
    objs[1] = b"<< /Type /Pages /Count %d /Kids [" % len(jpegs) + b" ".join(b"%d 0 R" % k for k in kids) + b"] >>"
    return _build(objs)
