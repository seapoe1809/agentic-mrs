# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
# usage: python3 -I gen.py <out.csv>   (reads live-roles-20261216.json = pre-change dump, privs.json = live catalog,
# both next to this script; writes effective.json next to it)
import json,os,sys
H=os.path.dirname(os.path.abspath(__file__))
r={x['display']:x for x in json.load(open(os.path.join(H,'live-roles-20261216.json')))['results']}
catalog=set(n['name'] for n in json.load(open(os.path.join(H,'privs.json'))))
high=set(p['display'] for p in r['Privilege Level: High']['privileges'])
# Corrective v2 (2026-12-17, orchestrator decision under the owner's 2026-12-16 approval): privileges the live journeys
# need that Privilege Level: High held before. Each must be in High (checked below), so v2 is still a net narrowing.
APPT_READ=["View Appointments","View Appointment Services"]
QUEUE_WRITE=["Manage Queue Entries","Get Queue Rooms"]
BEDS=["Get Beds","Assign Beds","Get Admission Locations"]
V2={"Application: Uses Patient Summary":APPT_READ+["View Attachments"],
    "Application: Writes Clinical Notes":["Create Attachments"],
    "Application: Enters Vitals":["Create Attachments"],
    "Application: Enters ADT Events":BEDS,
    "Application: Registers Patients":QUEUE_WRITE+APPT_READ+["Manage Appointments"],
    # (superseded v2 generator) the Edit Encounters / Edit Observations scope note for the lab tech now lives in gen_v4.py (SEC-1305, moved 2026-12-18)
    "Application: Enters Lab Results":["Edit Encounters","Create Attachments"],
    "Organizational: Doctor":QUEUE_WRITE,
    "Organizational: Nurse":QUEUE_WRITE}
READ=["Get Patients","View Patients","Get People","View People","Get Patient Identifiers","View Patient Identifiers","Get Visits","Get Visit Types","Get Visit Attribute Types","Get Encounters","View Encounters","Get Encounter Roles","Get Observations","View Observations","Get Concepts","View Concepts","Get Concept Sources","View Concept Sources","Get Concept Reference Terms","Get Concept Map Types","Get Concept Attribute Types","Get Orders","View Orders","Get Order Frequencies","Get Care Settings","Get Order Sets","Get Order Set Attribute Types","Get Allergies","View Allergies","Get Conditions","Get Problems","View Problems","Get Diagnoses","Get Diagnoses Attribute Types","Get Notes","Get Patient Programs","View Patient Programs","Get Programs","View Programs","Get Providers","Get Location Attribute Types","Get Queues","Get Queue Entries","Get Forms","View Forms","View OrderTemplates","View Navigation Menu","Patient Dashboard - View Demographics Section","Patient Dashboard - View Encounters Section","Patient Dashboard - View Forms Section","Patient Dashboard - View Graphs Section","Patient Dashboard - View Overview Section","Patient Dashboard - View Patient Summary","Patient Dashboard - View Regimen Section","Patient Overview - View Allergies","Patient Overview - View Problem List","Patient Overview - View Programs","Patient Overview - View Patient Actions"]
DEMO=["Get Patients","View Patients","Get People","View People","Get Patient Identifiers","View Patient Identifiers","Get Visits","Get Visit Types","Get Visit Attribute Types","Get Encounters","View Encounters","Get Concepts","View Concepts","Get Providers","Get Location Attribute Types","Get Queues","Get Queue Entries","View Navigation Menu","Patient Dashboard - View Demographics Section"]
roles=[ # uuid, name, desc, inherited, privileges
("564b560e-3fe8-4829-8be4-68ddb40cf106","Application: Uses Patient Summary","Reads the patient chart (TASK-0057: read only, no Privilege Level: High)",[],READ),
("93a9c2f8-9296-488f-9451-43667e1c4d7f","Application: Writes Clinical Notes","Writes clinical notes and forms (TASK-0057)",[],["Add Encounters","Edit Encounters","Add Observations","Edit Observations","Add Visits","Edit Visits","Edit Notes","Form Entry"]),
("2d09a0e2-240a-4dd7-9c3e-9e2cd2cb2d1f","Application: Records Allergies","Records and edits allergies; void = Organizational: Doctor (TASK-0057)",[],["Add Allergies","Edit Allergies"]),
("dc978fe8-b574-4e11-be54-626ae2d28ed8","Application: Enters ADT Events","Visits, admission, transfer, discharge (TASK-0057)",[],["Add Visits","Edit Visits","Add Encounters","Edit Encounters"]),
("eba658df-fa88-4dab-b000-57e1e5cb2e43","Application: Enters Vitals","Enters vitals and nursing observations (TASK-0057)",[],["Add Encounters","Add Observations","Edit Observations"]),
("9873dba9-484f-42c2-a98d-f224bd65117a","Application: Edits Existing Encounters","Edits existing encounters (TASK-0057)",[],["Edit Encounters","Edit Observations"]),
("58f60da3-03bd-4b57-bb3c-429b50f6939b","Application: Registers Patients","Registers patients, edits demographics, starts visits (TASK-0057)",[],DEMO+["Add Patients","Edit Patients","Add People","Edit People","Add Patient Identifiers","Edit Patient Identifiers","Add Visits","Edit Visits","Add Relationships","Edit Relationships","Add Observations"]),
("5c0a1f57-0057-4a10-9a01-000000000001","Application: Enters Lab Results","Starts lab work and enters results (TASK-0057)",[],["Add Encounters","Add Observations","Edit Observations","Edit Orders"]),
("5c0a1f57-0057-4a10-9a01-000000000002","Application: Takes Payments","Bills and takes payments; no refunds or discount approval (TASK-0057, AC-5)",[],DEMO+["Get Orders","View Orders","App: View Cashier App","App: Access Cashier Tasks","Task: Create new bill","View Cashier Bills","Manage Cashier Bills","View Cashier Metadata","Reprint Receipt"]),
("4ef1f0f9-fee6-414b-910d-28e17df345c2","Organizational: Doctor","Doctor",["Application: Records Allergies","Application: Writes Clinical Notes","Application: Enters ADT Events","Application: Uses Patient Summary"],["App: Service Queues Clinician","App: Can generate a Visit Summary","Add Orders","Edit Orders","Edit Diagnoses","Delete Diagnoses","Edit Conditions","Delete Conditions","Add Problems","Edit Problems","Remove Problems","Remove Allergies","Add Patient Programs","Edit Patient Programs","Add Relationships","Edit Relationships","Delete Relationships"]),
("2749cd1b-251a-4d8b-bc35-0165f2b1af3e","Organizational: Nurse","Nurse",["Application: Records Allergies","Application: Enters ADT Events","Application: Uses Patient Summary","Application: Enters Vitals"],["App: Service Queues Clinician","App: Can generate a Visit Summary","Add Patient Programs","Edit Patient Programs","Add Relationships","Edit Relationships"]),
("fab43ac4-79bc-4f3d-805b-bd3a82ce41e9","Organizational: Registration Clerk","Registration Clerk",["Application: Registers Patients"],["App: Service Queues Clerk"]),
("5c0a1f57-0057-4a10-9a01-000000000003","Organizational: Lab Technician","Lab technician (TASK-0057)",["Application: Uses Patient Summary","Application: Enters Lab Results"],[]),
("5c0a1f57-0057-4a10-9a01-000000000004","Organizational: Cashier","Cashier / biller (TASK-0057)",["Application: Takes Payments"],[]),
]
FORBID={"Manage Roles","Manage Privileges","Edit User Passwords","Add Users","Delete Users","Manage Global Properties","Manage Modules","Manage RESTWS","Manage Providers","Edit Users","Get Users","Manage Scheduler"}
bad=[]
for n,add in V2.items():
    for p in add:
        if p not in high: bad.append((n,p,'v2 addition not held by Privilege Level: High before'))
roles=[(u,n,d,inh,pr+[p for p in V2.get(n,[]) if p not in pr]) for u,n,d,inh,pr in roles]
for u,n,d,inh,pr in roles:
    for p in pr:
        if p not in catalog: bad.append((n,p,'not on server'))
        if p in FORBID: bad.append((n,p,'forbidden'))
if bad: print(bad); sys.exit(1)
def q(s): return '"'+s.replace('"','""')+'"' if (',' in s or '"' in s) else s
lines=["Uuid,Void/Retire,Role name,Description,Inherited roles,Privileges,_order:2000"]
for u,n,d,inh,pr in roles:
    lines.append(",".join([u,"FALSE",q(n),q(d),q("; ".join(inh)),q("; ".join(dict.fromkeys(pr)))])+",")
open(sys.argv[1],'w').write("\n".join(lines)+"\n")
# effective sets + diff table
eff={}
def effective(name):
    row=[x for x in roles if x[1]==name]
    if not row: return set(p['display'] for p in r.get(name,{}).get('privileges',[]))
    s=set(row[0][4])
    for i in row[0][3]: s|=effective(i)
    return s
for name in ["Organizational: Doctor","Organizational: Nurse","Organizational: Registration Clerk","Organizational: Lab Technician","Organizational: Cashier","Application: Uses Patient Summary","Application: Writes Clinical Notes"]:
    e=effective(name); before=high|set(p['display'] for p in r.get(name,{}).get('privileges',[])) if name in r else set()
    print(f"{name}: {len(e)} effective (was {len(before)}); added vs today: {sorted(e-before)}")
json.dump({n:sorted(effective(n)) for _,n,_,_,_ in roles},open(os.path.join(H,'effective.json'),'w'),indent=1)
