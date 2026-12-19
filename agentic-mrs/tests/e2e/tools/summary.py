# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY26 (copy of verify25_summary.py; writes per config, + noorder, didntload)
ui-tester VERIFY25 (copy of verify24_summary.py): print the key numbers from tests/e2e/artifacts/ut-verify26 (read-only).
Maintained tool (TASK-0068, was verify26_summary.py): reads tests/e2e/artifacts/$E2E_RUN (default latest).
Usage: [E2E_RUN=ut-verify26] python3 -I tests/e2e/tools/summary.py [tap|nav|cls|deeplink|matrix|axe]"""
import json
import os
import sys
from collections import defaultdict

A = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'artifacts', os.environ.get('E2E_RUN') or 'latest')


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



def writes():
    last = {}
    for d in rows('results/writes.jsonl'):
        if d['id'] == '_state':
            continue
        cfg = d['run'].split(' ', 1)[1] if ' ' in d.get('run', '') else '390x844-light'
        last[(cfg, d['login'], d['id'])] = d
    by = defaultdict(lambda: defaultdict(list))
    for (cfg, lg, i), d in last.items():
        by[(cfg, lg)][d['verdict']].append(i)
    for lg, v in sorted(by.items()):
        print(lg, {k: (len(x) if k in ('WORKS', 'not exercised') else x) for k, x in v.items()})


def regrade(d):
    """VERIFY25 grader (same rule as the spec after the :80 run): 201 + one more file on the server; resized photo <= 900 KB
    .jpg; 6 MB = no request + copy or Upload disabled; fake = bad-file copy, nothing stored. Toasts are listed, not
    required (an identical toast still on screen is reused without a DOM change)."""
    import re
    st = [x['status'] for x in d['post']]
    raw = d['raw']
    kb = int((re.search(r'(\d+) KB', d['fileLine'] or '') or [0, 99999])[1])
    if d['expect'] == 'blocked on phone':
        return 'PASS' if not st and (any('larger than' in a for a in d['alerts']) or d.get('uploadEnabled') is False) and not raw else 'FAIL'
    if d['expect'] == 'plain bad-file copy':
        return 'PASS' if any(re.search(r'could not be read|Only photos|Choose a PDF', a) for a in d['alerts']) and not raw and d['serverAdded'] == 0 else 'FAIL'
    if d['expect'] == 'resized 201':
        return 'PASS' if st == [201] and kb <= 900 and re.search(r'\.jpe?g', d['fileLine'] or '') and d['serverAdded'] == 1 and not raw else 'FAIL'
    return 'PASS' if st == [201] and d['serverAdded'] == 1 and not raw else 'FAIL'


def uploads():
    for d in rows('results/uploads.jsonl'):
        if 'file' in d:
            d['verdict'] = regrade(d) if d['verdict'] in ('PASS', 'FAIL') else d['verdict']
            print(f"{d['port']:6} {d['login']:18} {d['where']:13} {d['file']:16} {d['verdict']:5} post={[ (x['status'], round(x['bytes']/1048576, 2)) for x in d['post']]} line={d['fileLine']!r} toast={d['toast'][:40]!r} alerts={[a[:50] for a in d['alerts']]} raw={d['raw']} {d.get('detail','')[:80]}")
        elif d.get('check') in ('offline', 'lost reply', 'listed', 'cleanup'):
            print(f"{d['port']:6} {d['login']:18} {d.get('where','')!s:13} {d['check']:10} " + str({k: v for k, v in d.items() if k not in ('run', 'port', 'login', 'where', 'check', 'shot')})[:220])


def dispense():
    for d in rows('results/dispense.jsonl'):
        print(d['login'], d['roles'], 'privs', d['privileges'], 'GetUsers', d['getUsers'], 'InventoryDispensing', d['inventoryDispensing'], 'pageErrors', d['pageErrors'])
        for s in d['steps']:
            print('   ', s['verdict'], s['name'], str(s['detail'])[:140], [(h['m'], h['status']) for h in s['http']])


def noorder():
    for d in rows('results/noorder.jsonl'):
        print(d['cfg'], d['login'], d['verdict'], d['found'], 'pageErrors', d['pageErrors'])


def didntload():
    for d in rows('results/didntload.jsonl'):
        if 'route' in d:
            if d['found']:
                print(d.get('cfg'), d['login'], d['route'], d['found'][:3], 'notForRole', d['notForRole'])
        else:
            print('SESSION', d.get('cfg'), d['login'], 'tiles', d.get('tiles'), 'billCritical', d.get('billCriticalRequests'), 'console403', d.get('console403'))


def routes():
    for d in rows('results/routes.jsonl'):
        if 'route' in d:
            print(d.get('cfg'), d['login'], d['route'], d['verdict'], d['at'], d.get('backLink'), d['text'][:90])


if __name__ == '__main__' and len(sys.argv) > 1 and sys.argv[1] in ('writes', 'uploads', 'dispense', 'routes', 'noorder', 'didntload'):
    {'writes': writes, 'uploads': uploads, 'dispense': dispense, 'routes': routes, 'noorder': noorder, 'didntload': didntload}[sys.argv[1]]()
    sys.exit(0)

if __name__ == '__main__':
    {'held': held, 'ack': ack, 'tap': tap, 'nav': nav, 'cls': cls, 'deeplink': deeplink, 'matrix': matrix, 'axe': axe}[sys.argv[1] if len(sys.argv) > 1 else 'tap']()
