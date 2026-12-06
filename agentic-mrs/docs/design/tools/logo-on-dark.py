# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
#
# Usage: python3 docs/design/tools/logo-on-dark.py docker/frontend/agenticmrs-logo.svg docker/frontend/agenticmrs-logo-on-dark.svg
# Builds the on-dark logo variant from the new owner logo: same 1408x768 canvas/paths, background removed,
# low-saturation greys inverted into the dark range, dark navy wordmark lifted to a light tint. Heart and bar unchanged.
import re,sys,colorsys
src,dst=sys.argv[1],sys.argv[2]
s=open(src).read()
def hexc(r,g,b): return '#%02X%02X%02X'%tuple(max(0,min(255,round(x*255))) for x in (r,g,b))
def remap(col):
    r,g,b=[int(col[i:i+2],16)/255 for i in (1,3,5)]
    h,l,sat=colorsys.rgb_to_hls(r,g,b)
    if sat<0.15:
        l2=0.10+(1-l)*0.75   # near-white -> near page dark; mid greys stay mid
        return hexc(*colorsys.hls_to_rgb(h,l2,sat*0.6))
    if 0.55<h<0.75 and l<0.6:
        l2=min(0.93,1.05-l)  # navy wordmark -> light, cool cream
        return hexc(*colorsys.hls_to_rgb(h,l2,min(sat,0.35)))
    return col
out=[]
first=True
def sub(m):
    global first
    if first and m.group(2).upper()=='#F5F6F1':
        first=False
        return ''   # background rectangle: transparent on dark
    return '<path d="%s" fill="%s"'%(m.group(1),remap(m.group(2).upper()))
body=re.sub(r'<path d="([^"]*)" fill="(#[0-9A-Fa-f]{6})"',sub,s)
body=body.replace('<!-- Generator: visioncortex VTracer 1.0.0-alpha.4 -->','<!-- Generator: visioncortex VTracer 1.0.0-alpha.4. On-dark variant (TASK-0028): background removed, greys and wordmark re-toned for dark pages; derived from agenticmrs-logo.svg. -->',1)
open(dst,'w').write(body)
