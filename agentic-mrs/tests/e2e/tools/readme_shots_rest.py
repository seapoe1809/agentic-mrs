#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""README screenshot fixtures over REST only (no database access). Same fixtures as readme_shots_data.py; use a NEW run dir.

  python3 -I tests/e2e/tools/readme_shots_rest.py setup   <run dir> [part ...]
  python3 -I tests/e2e/tools/readme_shots_rest.py cleanup <run dir>   -> void / retire / withdraw all it made, then check over REST
"""
import json, os, re, sys, urllib.parse
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify32_data as v  # noqa: E402
import readme_shots_data as d  # noqa: E402

get = lambda u: d.call('GET', u)[1] or {}
res = lambda u: (get(u) or {}).get('results', []) if isinstance(get(u), dict) else []


def sql(q):  # the few look-ups of the shared helpers, answered over REST
    m = re.match(r"select uuid from drug where name = '(.+?)'", q)
    if m:
        return [[r['uuid']] for r in res('drug?q=' + urllib.parse.quote(m[1]) + '&v=custom:(uuid,name)') if r['name'] == m[1]]
    m = re.match(r"select c\.uuid from drug d join concept c .*d\.uuid = '(.+?)'", q)
    if m:
        return [[get(f'drug/{m[1]}?v=custom:(concept:(uuid))')['concept']['uuid']]]
    m = re.match(r"select pa\.value_reference .*p\.uuid = '(.+?)'", q, re.S)
    if m:
        at = get(f'provider/{m[1]}?v=custom:(attributes:(value,voided,attributeType:(uuid)))').get('attributes', [])
        return [[a['value']] for a in at if a['attributeType']['uuid'] == d.NPUB_ATTR and not a.get('voided')][:1]
    m = re.match(r"select uuid, retired from order_template where name = '(.+)'", q)
    if m:
        rows, i = [], 0
        while (more := res(f'ordertemplates/orderTemplate?v=custom:(uuid,name,retired)&includeAll=true&limit=100&startIndex={i}')):  # over 100 retired ones by now
            rows, i = rows + more, i + len(more)
        return [[r['uuid'], '1' if r.get('retired') else '0'] for r in rows if r['name'] == m[1]]
    if re.match(r"select count\(\*\) from provider where identifier", q):
        return [['1']]  # retired rows keep their identifier: always take a new one
    raise SystemExit('no REST answer for: ' + q[:120])


def pick(skip):
    """an adult and a child: Synthea names, no open visit, no allergy, no active order"""
    out = {}
    for name in ('Smith', 'Jones', 'Kub', 'Wal', 'Ber', 'Sch', 'Gut', 'Hil', 'Ro', 'Mar', 'Le', 'Ka', 'Be'):
        for p in res(f'patient?q={name}&v=custom:(uuid,person:(display,age,dead))&limit=30'):
            pe, u = p['person'], p['uuid']
            if u in skip or pe['dead'] or len(re.findall(r'[A-Za-z]\d+', pe['display'])) < 2 or re.search('test', pe['display'], re.I):
                continue
            k = 'adult' if 30 <= (pe['age'] or 0) <= 80 else 'kid' if 2 <= (pe['age'] or 0) <= 15 else None
            if not k or k in out or res(f'visit?patient={u}&includeInactive=false&v=custom:(uuid)') or res(f'patient/{u}/allergy?v=custom:(uuid)'):
                continue
            if res(f'order?patient={u}&status=active&v=custom:(uuid)'):
                continue
            out[k] = u
            if len(out) == 2:
                return out['adult'], out['kid']
    raise SystemExit(f'no patients found: {out}')


v.sql, v.pick_patients = sql, pick
WHY = 'README%20screenshots%20cleanup'


def dele(kind, u, who='admin'):
    print(' ', kind, u, d.call('DELETE', f'{kind}/{u}?reason={WHY}', who=who)[0])


def cleanup(run):
    cr = json.load(open(os.path.join(run, 'readme-created.json')))
    for p in cr.get('pending', []):
        if (get(f'agenticmrs/pendingorder/{p}')).get('status') == 'PENDING':
            print('  withdraw', p, d.call('POST', f'agenticmrs/pendingorder/{p}/withdraw', {'reason': 'README screenshots cleanup'}, who='nurse')[0])
    for c in cr.get('consult', []):
        print('  consult', c, d.call('POST', f'agenticmrs/consult/{c}/withdraw', {'reason': 'README screenshots cleanup'}, who='doctor')[0])
    for who, a in cr.get('ack', []):
        dele('agenticmrs/orderack', a, who)
    for p in cr.get('provider', []):  # active + credentialed first, then retired
        for path, b in (('ordering', {'privileges': 'credentialed', 'reason': 'README cleanup'}), ('reactivate', {'reason': 'README cleanup'})):
            d.call('POST', f'agenticmrs/credentialing/provider/{p}/{path}', b, who='super_admin')
    mar = {}
    f = os.path.join(run, 'mar', 'created-g.json')
    if os.path.exists(f):
        mar = json.load(open(f))
    for o in mar.get('order', []):
        d.call('POST', f'agenticmrs/order/{o}/undo-complete', {})
    visits = cr.get('visit', []) + mar.get('visit', [])
    encs = cr.get('encounter', []) + mar.get('encounter', [])
    for u in visits:
        encs += [e['uuid'] for e in get(f'visit/{u}?v=custom:(encounters:(uuid,voided))').get('encounters', []) if not e.get('voided')]
    for e in dict.fromkeys(encs):
        dele('encounter', e)
    for p, a in mar.get('allergy', []):
        print('  allergy', a, d.call('DELETE', f'patient/{p}/allergy/{a}')[0])
    for u in visits:
        dele('visit', u)
    for kind in ('credential', 'application', 'reference'):
        for u in cr.get(kind, []):
            print(' ', kind, u, d.w.cred('DELETE', f'{kind}/{u}?reason={WHY}')[0])
    for t in cr.get('ordertemplate', []):
        dele('ordertemplates/orderTemplate', t, 'super_admin')
    for kind in ('provider', 'user', 'person'):
        for u in cr.get(kind, []):
            dele(kind, u)
    for u in mar.get('drug', []):
        dele('drug', u)
    left = {}
    for kind, us, k in (('encounter', dict.fromkeys(encs), 'voided'), ('visit', visits, 'voided'), ('person', cr.get('person', []), 'voided'),
                        ('provider', cr.get('provider', []), 'retired'), ('user', cr.get('user', []), 'retired'), ('drug', mar.get('drug', []), 'retired'),
                        ('ordertemplates/orderTemplate', cr.get('ordertemplate', []), 'retired')):
        left[kind] = [u for u in us if get(f'{kind}/{u}?v=full').get(k) is False]
    left['order'] = [o for o in mar.get('order', []) if get(f'order/{o}?v=custom:(uuid,voided)').get('voided') is False]
    left['allergy'] = [a for p, a in mar.get('allergy', []) if a in [x['uuid'] for x in res(f'patient/{p}/allergy?v=custom:(uuid)')]]
    left['pending'] = [p for p in cr.get('pending', []) if get(f'agenticmrs/pendingorder/{p}').get('status') == 'PENDING']
    left['consult'] = [(c, get(f'agenticmrs/consult/{c}').get('status')) for c in cr.get('consult', [])]
    print('LEFT ACTIVE', json.dumps(left))


if __name__ == '__main__':
    if len(sys.argv) < 3 or sys.argv[1] not in ('setup', 'cleanup'):
        raise SystemExit(__doc__)
    if sys.argv[1] == 'cleanup':
        cleanup(sys.argv[2])
    else:  # `mar` runs in this process, so that it uses the REST answers above
        def mar(R):
            run = os.path.join(R.run, 'mar')
            v.TAG = 'synthetic'
            v.setup('g', run)
            fx = json.load(open(os.path.join(run, 'fixtures-g.json')))
            R.put('mar', {'P': fx['P']['uuid'], 'visit': fx['P']['visit']})
        d.mar = mar
        d.setup(sys.argv[2], sys.argv[3:])
