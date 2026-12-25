#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""ui-tester VERIFY39 (BUG-0366 on bundle 9d13b83a3c49, episodes 1.7.10). Dev DB only, generated patients only ("Ivo Zzvk...").

  python3 -I tests/e2e/tools/verify39_data.py setup <tag> <run dir>  -> <run dir>/v33-<tag>.json, outpatient as-needed orders,
      Paracetamol 500 mg every 4 h as needed, activated 30 min ago, never given:
      pp  condition "pain"     (tap Pain -> obs 109 = "pain")
      pf  condition "pain"     (tap Fever -> obs 109 = "Fever")
      pu  condition "  PAIN "  (padded upper case; one Pain chip, saves the order's own text)
      pi  condition "Itching"  (not a fixed reason: own first chip, tap saves "Itching")
  python3 -I tests/e2e/tools/verify39_data.py upload <run dir> [n]  -> lab_tech PNG POST /attachment n times (default 10) through
      the gateway (same multipart shape as smoke_v7), one synthetic patient + visit; rows -> results/v39-upload.jsonl; every
      attachment purged, patient voided after.
Cleanup of the v33-*.json sets: verify33_data.py cleanup <run dir>.
"""
import datetime, json, os, struct, subprocess, sys, tempfile, uuid, zlib
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify32_data as v  # noqa: E402
import verify33_data as w  # noqa: E402

PW = json.load(open(os.path.join(v.ROOT, 'tests', 'e2e', '.personas.local')))['password']


class Set39(w.Set):
    def prn(self, key, when, cond):
        pt = self.d['patients'][key]
        u = str(uuid.uuid4())
        pt['orders']['para'] = u
        pt['cond'] = cond
        self.d['order'].append(u)
        o = {'uuid': u, 'type': 'drugorder', 'action': 'NEW', 'patient': pt['uuid'], 'careSetting': v.CARE_OUT, 'orderer': self.prov,
             'drug': v.DRUGS['para'], 'quantity': 10, 'quantityUnits': v.TABLET, 'numRefills': 0, 'urgency': 'ROUTINE', 'dateActivated': v.ts(when),
             'dosingType': 'org.openmrs.SimpleDosingInstructions', 'dose': 1, 'doseUnits': v.TABLET, 'route': v.ORAL, 'frequency': v.Q4H,
             'asNeeded': True, 'asNeededCondition': cond, 'duration': 5, 'durationUnits': v.DAYS, 'instructions': 'VERIFY39 ui-tester (synthetic)'}
        e = v.must(*v.call('POST', 'encounter', {'patient': pt['uuid'], 'encounterType': v.ET_ORDER, 'visit': pt['visit'], 'location': self.loc,
                                                'encounterDatetime': v.ts(when), 'orders': [o],
                                                'encounterProviders': [{'provider': self.prov, 'encounterRole': v.ROLE_CLINICIAN}]}), 'prn order')
        self.d['encounter'].append(e['uuid'])
        stored = v.sql(f"select as_needed_condition from drug_order d join orders o on o.order_id = d.order_id where o.uuid = '{u}'")
        pt['condStored'] = stored[0][0] if stored else None
        self.save()


def setup(tag, run):
    v.CARE_IN = v.CARE_OUT
    s = Set39(tag, run)
    adult = datetime.datetime(1981, 5, 4)
    for key, cond in (('pp', 'pain'), ('pf', 'pain'), ('pu', '  PAIN '), ('pi', 'Itching')):
        s.patient(key, adult)
        s.prn(key, s.t0 - w.M(30), cond)
    print(tag, {k: (p['name'], repr(p.get('condStored'))) for k, p in s.d['patients'].items()})


def png_bytes():
    raw = b'\x00\xff\xff\xff'
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 1, 1, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b''))


def upload(run, n=10):
    os.makedirs(os.path.join(run, 'results'), exist_ok=True)
    out = open(os.path.join(run, 'results', 'v39-upload.jsonl'), 'a')
    s = w.Set('up', run)
    s.patient('up', datetime.datetime(1981, 5, 4))
    p = s.d['patients']['up']
    gw_dir = f"/tmp/agenticmrs-verify39-{datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')}"
    d = tempfile.mkdtemp(prefix='v39-')
    open(os.path.join(d, 'v39.png'), 'wb').write(png_bytes())
    subprocess.run(['docker', 'exec', v.GW, 'mkdir', '-p', gw_dir], check=True)
    subprocess.run(['docker', 'cp', '-q', os.path.join(d, 'v39.png'), f'{v.GW}:{gw_dir}/v39.png'], check=True)
    made, codes = [], []
    for i in range(int(n)):
        cmd = ['docker', 'exec', '-i', v.GW, 'curl', '-s', '-X', 'POST', '-w', '\n%{http_code}', '-K', '-', '-H', 'Accept: application/json',
               '--form-string', f'fileCaption=VERIFY39 ui-tester png {i + 1} (synthetic)', '--form-string', f"patient={p['uuid']}",
               '--form-string', f"visit={p['visit']}", '-F', f'file=@{gw_dir}/v39.png;type=image/png', v.REST + 'attachment']
        r = subprocess.run(cmd, input=f'user = "lab_tech:{PW}"\n'.encode(), capture_output=True, check=True).stdout.decode()
        text, _, code = r.rpartition('\n')
        try:
            j = json.loads(text) if text.strip() else None
        except ValueError:
            j = text[:300]
        uid = j.get('uuid') if isinstance(j, dict) else None
        if uid:
            made.append(uid)
        codes.append(int(code))
        row = {'ts': v.ts(v.now()), 'i': i + 1, 'status': int(code), 'uuid': uid, 'pass': int(code) == 201 and bool(uid),
               'body': '' if uid else str(j)[:300]}
        out.write(json.dumps(row) + '\n')
        print(i + 1, code, uid or str(j)[:200])
    # also pick up any obs stored behind a failed reply
    rows = v.sql(f"select o.uuid from obs o join person pe on pe.person_id = o.person_id where pe.uuid = '{p['uuid']}' and o.voided = 0 and o.value_complex is not null")
    for (u,) in rows:
        if u not in made:
            made.append(u)
    for u in made:
        c = v.call('DELETE', f'obs/{u}?purge=true')[0]
        print('  purge', u, c)
    subprocess.run(['docker', 'exec', v.GW, 'rm', '-rf', gw_dir], check=False)
    print('summary', {c: codes.count(c) for c in sorted(set(codes))})
    out.write(json.dumps({'summary': {str(c): codes.count(c) for c in sorted(set(codes))}, 'n': len(codes)}) + '\n')


if __name__ == '__main__':
    a = sys.argv
    {'setup': lambda: setup(a[2], a[3]), 'upload': lambda: upload(a[2], *a[3:4])}[a[1]]()
