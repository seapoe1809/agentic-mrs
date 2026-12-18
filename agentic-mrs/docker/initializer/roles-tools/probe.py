# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0057 read probes: status of the phone's READ calls per persona (no writes).

usage: python3 -I probe.py <base, e.g. http://localhost/openmrs> <persona password file (.personas.local)> [patientUuid]
Prints one line per persona: endpoint -> HTTP status. Synthea data only.
"""
import base64, json, sys, urllib.request, urllib.error

base, pwfile = sys.argv[1], sys.argv[2]
patient = sys.argv[3] if len(sys.argv) > 3 else '04719978-b3c0-4520-ace1-7976fb167e42'
pw = json.load(open(pwfile))['password']
R = base + '/ws/rest/v1'
PERSONAS = ['physician', 'nurse', 'therapist', 'frontdesk', 'cashier', 'labtech', 'pharmacist']
GETS = [
    'queue?v=default', 'queue-entry?limit=1', 'visit-queue-entry?limit=1', 'queueroom?limit=1',
    'appointmentService/all/default', 'attachment?patient=%s&limit=1' % patient,
    'admissionLocation?v=default', 'bed?limit=1', 'emrapi/inpatient/admission', 'emrapi/inpatient/request?dispositionType=ADMIT,TRANSFER',
    'emrapi/configuration', 'idgen/autogenerationoption?v=default', 'patientflags/patientflag?patient=%s' % patient,
    'medicationdispense?patient=%s&limit=1' % patient, 'relationshiptype?v=default', 'relationship?person=%s' % patient,
    'orderentryconfig', 'orderfrequency?limit=1', 'drug?limit=1', 'orderset?limit=1', 'visittype', 'location?limit=1',
    'locationtag?limit=1', 'program?limit=1', 'programenrollment?patient=%s' % patient, 'form?limit=1',
    'condition?patientUuid=%s' % patient, 'conceptreferencerange?limit=1', 'obs?patient=%s&limit=1' % patient,
    'encounter?patient=%s&limit=1' % patient, 'order?patient=%s&limit=1' % patient, 'visit?patient=%s&limit=1' % patient,
    'patient/%s/allergy' % patient, 'person/%s' % patient, 'provider?limit=1', 'billing/bill?limit=1',
]
POSTS = [('appointments/search', {'startDate': '2026-12-17T00:00:00.000Z'})]


def call(user, path, body=None):
    req = urllib.request.Request(R + '/' + path, data=json.dumps(body).encode() if body is not None else None,
                                 headers={'Authorization': 'Basic ' + base64.b64encode(f'{user}:{pw}'.encode()).decode(),
                                          'Content-Type': 'application/json'})
    try:
        return urllib.request.urlopen(req, timeout=60).status
    except urllib.error.HTTPError as e:
        return e.code


for p in PERSONAS:
    u = 'persona-' + p
    res = {g.split('?')[0]: call(u, g) for g in GETS}
    for path, body in POSTS:
        res['POST ' + path] = call(u, path, body)
    bad = {k: v for k, v in res.items() if v >= 400}
    print(p, 'non-2xx:', json.dumps(bad))
