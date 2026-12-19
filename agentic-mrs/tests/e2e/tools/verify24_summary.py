# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY24 (copy of verify23_summary.py): print the key numbers from tests/e2e/artifacts/ut-verify24 (read-only).
Usage: python3 -I tests/e2e/tools/verify24_summary.py [tap|nav|cls|deeplink|matrix|axe]"""
import json
import os
import sys
from collections import defaultdict

A = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'artifacts', 'ut-verify24')


def rows(name):
    p = os.path.join(A, name)
    if not os.path.exists(p):
        return []
    out = []
    for line in open(p):
        try:
            out.append(json.loads(line))
        except ValueError:
            pass
    return out


def tap():
    for d in rows('results.jsonl'):
        if d.get('kind') != 'v22-tap':
            continue
        dj = ', '.join(f"{x['f']}({x['mark'].split(' ')[0]}) {x['start']}-{x['end']} {x['prio']}" for x in d.get('dockJs', []))
        print(f"{d['port']} {d['id']:13} {d['when']:5} t200={d.get('text200')} dock={d['dockAt']} tap={d['tapAt']} frame={d['frameAfterTapMs']} real={d['realAfterTapMs']} "
              f"cls={d.get('clsSum')} clsSettle={d.get('clsAfterSettleSum')} slots={d.get('slots')} step2={d.get('firstStep2At')} writes={d['writes']} axe={len(d['axe'])}")
        print('     dockJs:', dj)
        if d['id'] in ('finish-visit', 'add-to-queue'):
            st = [x.split(' [')[0] for x in d['states']]
            fts = sorted({x.split('|ft=')[1].split('|')[0] for x in st if '|ft=' in x and '|real|' in x})
            print('     real-state footer tops:', fts, ' last:', st[-1] if st else None)
            print('     clsEntries:', d['cls'])


def held():
    for d in rows('results.jsonl'):
        if d.get('kind') != 'v24-held-a11y':
            continue
        print(f"{d['port']} {d['cfg']} {d['id']:13} t200={d.get('text200')} held={d['held']} watched={d['watched']} seriousCrit={[v['id'] for v in d['all'] if v['impact'] in ('serious', 'critical')]} "
              f"bodyBeforeFoot={d['bodyBeforeFoot']} reserveFocused={d['reserveFocused']} outside={d['outside']} writes={d['writes']}")
        print('     body:', {k: v for k, v in (d.get('body') or {}).items() if k != 'reserves'}, 'reserves:', (d.get('body') or {}).get('reserves', [])[:2])
        print('     order:', d['order'][:9])


def ack():
    for d in rows('results/ack.jsonl'):
        print(f"{d['cfg']} {d['login']:18} switch={d['switch']} keys={d['scopeKeys']} verdict={d['verdict']} shownOn={d['shownOn']} inAppLoads={d.get('inAppLoads')} inAppProbes={d.get('inAppProbeCount')} probeOk={d['probeOk']} "
              f"allProbes={d['probeCount']}/{d.get('pageLoads')} loads other={d['otherAckRequests']} ackConsole={d['ackConsoleErrors']} axe={ {k: len(v) for k, v in d['axe'].items()} }")
    for d in rows('results/ack-requests.jsonl'):
        print('  matrix session', d['cfg'], d['login'], 'loads', d.get('loads'), 'orderack', len(d['requests']), sorted(set(x.split(' ')[1] for x in d['requests'])), 'ackConsole', d['consoleErrors'][:2])


def nav():
    for d in rows('results.jsonl'):
        if d.get('kind') == 'v22-nav':
            print(f"{d['port']} {d['patient']:8} run{d['run']} allergies={d['allergiesMs']} vitals={d['vitalsMs']} dock={d['dockMs']} useful={d['usefulMs']} slots={d.get('slots')} et={(d.get('conn') or {}).get('et')} writes={d['writes']}")
        if d.get('kind') == 'v22-nav-summary':
            print('  SUMMARY', d['port'], d['patient'], 'allergies', d['allergiesMedian'], 'vitals', d['vitalsMedian'], 'dock', d['dockMedian'], 'rest', d.get('restMedian'))


def cls():
    for d in rows('results.jsonl'):
        if d.get('kind') == 'v22-cls':
            print(f"{d['port']} {d['cfg']} {d['link']:22} run{d['run']} cls={d['cls']} body={d['bodyShift']} held={d['heldShift']} dlg={d['dlgAt']} vs={d.get('vsAt')} content-after-sheet={d.get('contentAfterSheetMs')} "
                  f"beforeStep2={d['sheetReadsBeforeStep2']} step2={d['firstStep2']} reads={d['sheetReads']} writes={d['writes']}")


def deeplink():
    for f in ('regress.jsonl', 'regress-h2.jsonl'):
        for d in rows(f):
            if d.get('kind') != 'v11-deeplink':
                continue
            s = d.get('sheet') or {}
            print(f"{f} {d['project']} {d['link']:18} {d['net']:6} cls={d['cls']} release={d['releaseMs']} slots={d['slotShownMs']} dlg={d['dlgT']} content={s.get('contentMs')} "
                  f"visitRead={s.get('visitRead')} reads={[r.get('start') for r in s.get('sheetReads', [])]}->{[r.get('end') for r in s.get('sheetReads', [])]} step2={s.get('firstStep2')} readsBefore={s.get('readsBeforeStep2')} writes={d['writes']}")


def matrix():
    m = defaultdict(lambda: defaultdict(list))
    for d in rows('results/matrix.jsonl'):
        m[(d['cfg'], d['login'])][d['verdict']].append(d['id'])
    for k, v in sorted(m.items()):
        print(k, {x: (len(y) if x.startswith('ok') else y) for x, y in v.items()})


def axe():
    t = defaultdict(lambda: [0, 0, []])
    for d in rows('results/axe.jsonl'):
        k = (d['cfg'], d['login'])
        t[k][0] += 1
        if d['violations']:
            t[k][1] += 1
            t[k][2].append((d['screen'], d['violations']))
    for k, v in sorted(t.items()):
        print(k, 'screens', v[0], 'with serious/critical', v[1], v[2][:3])


if __name__ == '__main__':
    {'held': held, 'ack': ack, 'tap': tap, 'nav': nav, 'cls': cls, 'deeplink': deeplink, 'matrix': matrix, 'axe': axe}[sys.argv[1] if len(sys.argv) > 1 else 'tap']()
