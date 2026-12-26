# Usability and plain-language review of the phone app, 2026-12-25

Reviewer: humanizer agent. Status: for the owner to rank; nothing here has been changed in code.
Reviewed: source at commit `c96d61b` (episodes module 1.9.5) and the current screenshots. The live system was not opened.
Known and left out: BUG-0403, 0404, 0405, 0406.

**33 findings: 26 that need no special approval (H1 to H26) and 7 that need the owner (O1 to O7).** Each list is ranked by effect on the user.
"Seen" means a screenshot shows it. "Code" means it was read in the code and not watched on a phone.
Paths are under `src/frontend/esm-agenticmrs-ui/src/`. Quoted words are the current or proposed screen text.

## Fix first

1. **H1**: New order, Review and Order for cosign say nothing when allergies are not recorded or did not load.
2. **H2**: a request to stop a medicine is listed under "Not active yet", but the patient is still on that medicine.
3. **H3**: one stray tap or swipe closes the sheet with a new staff member's one-time password, and it cannot be shown again.
4. **H4**: on long sheets, Save is below the fold and the title scrolls away. One change to the shared sheet fixes most of them.
5. **H5**: the patient header lists only the severe allergies, under a label that reads as the full list.

## Taps for the main task

Counted from the code, without typing. The camera or file chooser counts as one tap.

| Area | Path | Taps | Could be |
|---|---|---|---|
| Add a licence from a scan | Settings: Credentialing, person, Add, Scan document, pick, Save | 6 (7 if a warning shows) | 6 |
| Renew an expiring record | Credentialing, alert, scroll, record, Scan document, pick, Save | 6 and a scroll | 5, no scroll (H11) |
| Add an application | Credentialing, person, Add, open "For", choose, Save | 6 | 6 |
| Request a reference | Credentialing, person, Add, Save, Request reference, Send in the mail app, Yes | 7 | 7 |
| Turn ordering off | Credentialing, person, Mark not credentialed, reason, Confirm | 5 | 5 |
| Add staff with a login | Credentialing, Add staff member, role, Add staff member, Done | 5 (6 with Copy password) | same |
| First password | Three password boxes, Save new password | 1 | 1, with two boxes (O3) |
| New medicine template | Order templates, New, Medicine, search box, product, dose box, how often, how long, Save | 9 (the spec says 8, without the box taps) | 8 if the search box takes the focus |
| Clinician uses a template | Tap the chip | 1 | 1 |
| Ordering blocked | The form can be filled up to Review; only Sign is off | several wasted | 0 (H8) |
| Request stop | Request stop, reason, Send for cosign | 3 | 3 |
| Cosign | Today tile, row, Cosign | 3 | 3 |
| Return an order | Tile, row, Return to, Return, with a typed reason | 4 and typing | 5, no typing (O6) |
| Supervising doctor at sign-in | Keep (doctor already saved) | 1 | 1 |
| Dictate a note | Dictate, Stop, Save note | 3 | 3 |
| Ask the assistant by voice | Mic, Stop, Send | 3 | 3 |
| Correct a dose on the order form | Change to ... | 1 | 1 |
| Correct a dose when cosigning | Edit and cosign, Change to ..., Cosign order | 3 | 3 |

## Findings that need no special approval

### Safety and lost work

**H1. Missing allergy information is silent when ordering and cosigning** (seen)
- Where: `chart/order-new.component.tsx:1272-1280` and `2423-2430`; `screens/cosign.component.tsx:279` and `436-440`; `screens/patient-header.component.tsx:43-47`.
- Now: a failed or unfinished allergy read becomes an empty list, so no chip, no line and no allergy match appear. "Not recorded" and "No known allergies" also look the same: blank. For the same test patient, Medicines says "Allergies not recorded. Ask the patient before you give a medicine." (`chart/light-04-medicines.png`), while Review and send shows nothing (`nursing/light-06-send-for-cosign.png`).
- Why: the prescriber can read the blank as "no allergies". The copy guide (3.2) forbids showing the two as the same blank.
- Change: use the states Medicines due already has (`chart/medicines-due.component.tsx:357-396`), in the header chip and above the order lines:
  - Failed: "Allergies didn't load. Try again before you order." with Try again. On cosign: "... before you cosign."
  - Not recorded: "Allergies not recorded. Ask the patient before you order."
  - Confirmed none: "No known allergies"
  - Loading: "Loading allergies..."
- Blocking Sign in these states is a separate decision: O1.

**H2. Stop requests are described as "not active"** (seen)
- Where: `screens/cosign-lists.component.tsx:324`; `screens/cosign.component.tsx:95`.
- Now: "Not active yet. Nothing goes to the lab or pharmacy until a doctor cosigns." sits above "Stop Omeprazole Co 20mg". The cosigner's list says "None of these is active yet".
- Why: for a stop request the opposite is true. The medicine is active and still being given.
- Change: choose the line from the rows shown.
  - Only new orders: keep the current words.
  - Only stop requests: "Stop requests. These orders are still active until a doctor cosigns."
  - Both: "New orders are not active yet. Orders with a stop request are still active. Both wait for a doctor to cosign."
  - On stop rows, change the chip to "Still active, stop requested".

**H3. The one-time password can be lost by accident** (code)
- Where: `credentialing/add-staff.component.tsx:542-547` (`onClose={onDone}`); `credentialing/credentialing-home.component.tsx:257-267`.
- Now: the X, a tap outside, a swipe down, Escape and the phone's Back all count as Done and drop the password. No password reset was found in the phone code.
- Change: only the Done button closes at once. Any other close asks "Close without the password?" / "It can't be shown again. Copy it or write it down first." Buttons: "Keep it open", "Close".

**H4. On long sheets, Save is off the screen and the title scrolls away** (seen)
- Where: `kit/overlays.component.tsx:252-325`; `kit/kit.scss:919-932`. Affects Add staff member (`add-staff.component.tsx:322`), the credential, application and reference sheets (`credential-sheets.component.tsx:592`, `861`, `984`), the template form when its options are already loaded (`template-form-sheet.component.tsx:457`) and Give dose (`medicines-due.component.tsx:1417`).
- Now: only `full` or "held" sheets keep the buttons in place. In `credentialing/light-04-add-staff.png` no button is visible. In `nursing/light-02-give-dose.png` the patient's name has scrolled off while the nurse reads the dose.
- Why: extra scrolling on every save, and the right-patient check is out of sight at the moment of giving. It also breaks our own rule (`docs/design/patterns/thumb-zone.md`, "Sheet footer, docked").
- Change: in the shared `Sheet`, dock the title and footer whenever the content is taller than the sheet. In Give dose, put the patient's name and ID in the sheet's fixed top line, beside the medicine.

**H5. The header allergy chip leaves out non-severe allergies** (code)
- Where: `chart/order-new.component.tsx:1273-1278`; `screens/patient-header.component.tsx:47-50`.
- Now: with one severe and two moderate allergies, the chip reads "Allergies: Peanut". Review and the cosign screen list all of them.
- Change: "Allergies: Peanut (severe), Penicillin, Latex". If space is short: "Allergies: Peanut (severe) +2 more".

**H6. A missed dose shows a time without its day** (seen)
- Where: `chart/medicines-due.component.tsx:656` and `682`; the late line at `1612`.
- Now: at 03:51 the list shows "Metformin 1000mg 14:30 · Overdue 13 h 21 min". That 14:30 was yesterday.
- Why: a nurse on nights can read it as this afternoon's dose and must work out the day from the hours.
- Change: when the day is not today, show "Yesterday 14:30", also in the spoken label and in "Late: due yesterday 14:30, window closed 15:30".

**H7. Orders are acknowledged without seeing the dose** (seen)
- Where: `screens/orders-to-acknowledge.component.tsx:113`; `resources/order-ack.resource.ts:323`.
- Now: "Amlodipine · Drug Order" with an Acknowledge button. The dose is only in the chart. The prescriber's name is already loaded but not shown.
- Change: "Amlodipine 5 mg · oral · once daily" and "Ordered by Dr Kim". Drop "Drug Order". The phone's data type has no dose field, so check first whether the list reply carries one; if not, hand it to the schema agent.

**H8. The ordering-blocked screen repeats itself, contradicts itself and lets the work start** (seen)
- Where: `resources/ordering-status.resource.ts:180`; `chart/order-new.component.tsx:1073`, `1464` and `1476`.
- Now: the red box ends "An expired licence doesn't do this." In the screenshot the reason just above is "Licence renewal not yet verified". The same message repeats at the bottom as a green "Info" note, and "Review order" stays active, so a full order can be built that can't be signed.
- Change: end the box with "To turn ordering back on, ask {{administrator term, see H24}}." and remove the licence sentence here. It already appears on the admin's Ordering card. Make the bottom note a warning that says "Ordering is off for you." and disable Review order. Keep the Refer tab usable if referrals are still allowed. The rule for who may order does not change; only the phone stops offering a step that cannot be finished. If the owner counts that as a permissions change, only the wording goes ahead.

**H9. Closing the template form throws the entries away** (code)
- Where: `order-templates/template-form-sheet.component.tsx:459` and `470`.
- Now: Cancel, X, a tap outside or a swipe closes the form at once. The credential and add-staff sheets ask first.
- Change: use the same discard guard: "Discard what you entered?" / "Keep editing" / "Discard".

### Credentialing and staff

**H10. Overdue applications are called "Expired" and are missing from the person's banner** (code)
- Where: `credentialing/shared.component.tsx:69-72` and `105-113`; `credentialing/staff-detail.component.tsx:166-167` and `302`.
- Now: "Recredentialing ... was due 5 days ago" gets the chip "Expired". On the person's page an overdue application counts as neither expired nor due soon, so there may be no banner. Other results: "1 expired, 0 due soon.", "is due in 1 days", "was due 1 days ago".
- Change: chip "Overdue" for applications. Banner built from the parts that are not zero: "1 expired, 1 application overdue, 2 due soon." Add the one-day forms: "is due tomorrow", "was due yesterday".

**H11. A renewal alert opens the top of the person's page, not the record** (code)
- Where: `credentialing/credentialing-home.component.tsx:123`.
- Now: after tapping "BLS certification ... expired 10 days ago", the admin scrolls past Ordering and the summary to find the record.
- Change: pass the record and open its edit sheet directly, with Scan document at the top.

**H12. A refused save is not shown next to Save on applications and references** (code)
- Where: `credentialing/credential-sheets.component.tsx:866-875` and `989-998`; compare the credential sheet at `605`.
- Now: the reason appears only at the top of the sheet, so Save seems to do nothing. BUG-0382 fixed this for credentials only.
- Change: add the same `SaveRefusedNote` to both footers.

**H13. Note dictation stops without warning, and a failure loses the recording** (code)
- Where: `notes-ai/dictation.component.tsx:172-174`, `193` and `220`; limit of 110 seconds in `config-schema.ts:605`.
- Now: "Recording. Speak, then tap Stop." does not mention the limit. The assistant's mic does ("Recording 0:05 of 0:30"). If speech-to-text fails, up to 110 seconds must be said again.
- Change: "Recording 0:05 of 1:50. Speak, then tap Stop." When the limit is reached: "Stopped at 1:50. Tap Dictate to go on." After a failure, keep the audio in memory and offer "Try again" without re-recording.

**H14. Scanning a document replaces typed values without showing the old ones** (code)
- Where: `credentialing/credential-sheets.component.tsx:502-504` and `519`.
- Now: AI values overwrite what the admin typed or what the saved record held. The hint says only "Suggested - check it".
- Change: when a value was replaced: "Suggested. Was {{old value}}." with a small "Undo" button on that field.

**H15. Requesting a reference assumes a mail app opened** (code)
- Where: `credentialing/staff-detail.component.tsx:176` and `557-560`.
- Now: "Your mail app opened an email to {{name}}." appears even when the phone has no mail app.
- Change: "We asked your mail app to open an email to {{name}}. Did you send it?" Add "No email opened? Copy the text", which copies the address, subject and message.

**H16. Review does not name the supervising doctor** (code)
- Where: `chart/order-new.component.tsx:2232` and `2603`.
- Now: a mid-level sees "Sign order places it now, under your name". The supervising doctor, who is recorded on the order, appears only when one is missing.
- Change: add a line in the review card: "Supervising doctor: {{name}}" with "Change".

**H17. "Active" has three meanings in the staff list, and unverified licences look settled** (part seen)
- Where: `credentialing/credentialing-home.component.tsx:147` and `186-190`; `credentialing/staff-detail.component.tsx:276-281`.
- Now: the filter says Active or Inactive (works here or not). A row can show "Not credentialed" next to a green "Active" (credential status). An unverified licence shows "Active" and nothing about verification.
- Change: filter "Working here" / "Deactivated". Row chips "Ordering off" and "Licence active". On a record with no verified date, add a neutral chip "Not verified yet".

**H18. Cosigning a stop looks the same as cosigning an order** (seen)
- Where: `screens/cosign.component.tsx:257` and `401`.
- Now: the title is "Order for cosign" and the button is "Cosign", whether it starts or stops a medicine.
- Change: title "Stop request" and button "Cosign stop" when every line is a stop.

**H19. "This person may already be here" leads nowhere** (code)
- Where: `credentialing/add-staff.component.tsx:376-390`.
- Now: "Open Credentialing to check them" is shown inside Credentialing. The only way to check is to close the sheet and lose the form.
- Change: make each match a row that opens that person, after the usual discard question. Words: "Staff with the same name and date of birth. Nothing was added. Tap one to check, or add anyway if this is a different person." For an inactive match add: "They were deactivated. You may only need to reactivate them."

**H20. Ordering warnings are shown for staff who never order** (code)
- Where: `credentialing/add-staff.component.tsx:339` and `585`; `credentialing/staff-detail.component.tsx:312`.
- Now: every role gets "They can't order until you mark them credentialed." Registration Clerk, Lab Technician and Credentialer have no ordering in their role files.
- Why: the admin may mark a clerk credentialed for no reason.
- Change: show the line only for roles that order or send orders. For the others: "This role doesn't place orders."

**H21. The dose notice on cosign does not say what to do** (code)
- Where: `screens/cosign.component.tsx:473`; `components/dose-check.component.tsx:95`.
- Now: "This medicine is 500 mg per tablet. Check the dose and unit." with no buttons.
- Change: on this screen add "To correct it, tap Edit and cosign. Or return it to {{sender}}."

**H22. Removing a record needs a typed reason** (code)
- Where: `credentialing/credential-sheets.component.tsx:291`.
- Change: use reason chips, as on Deactivate and Retire: "Added by mistake", "Wrong person", "Duplicate", "Other".

**H23. Password rules sit below all three boxes** (code)
- Where: `screens/set-password.component.tsx:257-280`.
- Why: with the keyboard open the rules and Show passwords are probably hidden, so people guess and get refused.
- Change: move the rules directly under "New password", and Show passwords above the boxes.

**H24. Five names for the person to ask** (code)
- Where: across the app. Counted in the source: "clinic admin" 110, "system administrator" 23, "system admin" 20, "admin" 9, "medical staff office" 1.
- Why: staff don't know whether these are the same person.
- Change: use "clinic admin" everywhere, and "system administrator" only for server setup. Decide which one handles ordering and lost passwords, then use it in H8 and H3.

**H25. A referee who says no can't be recorded** (code)
- Where: `credentialing/credential-sheets.component.tsx:932-939`.
- Now: the "Declined" chip exists, but no control sets it. The row keeps offering "Ask again".
- Change: add "They declined" beside "Upload letter" on a requested reference.

**H26. Small wording fixes** (part seen)

| Where | Now | Proposed |
|---|---|---|
| `credentialing/staff-detail.component.tsx:753` | "Confirm" | The action itself: "Mark not credentialed", "Deactivate", "Reactivate" |
| `credentialing/staff-detail.component.tsx:331-351` | A dash for empty facts | "Not recorded" |
| `credentialing/staff-detail.component.tsx:487` | "Scan one when you add a licence or registration." | "Tap Upload document, or scan one when you add a licence." |
| `credentialing/staff-detail.component.tsx:899` | Shows the AI model's name | "Read by AI. Checked by {{name}} on {{date}}." Keep the model name in History |
| `messages/messages.component.tsx:359` | "No email on file" alone at the top of every chat | Show nothing |
| `messages/messages.component.tsx:195` | "add your messaging key to your staff record" | "Ask your clinic admin to turn on messages for you." |
| `messages/messages.component.tsx:46` | "Yesterday" written in code, so never translated | Use the translation file |
| `screens/supervised-list.component.tsx:186`, `246` | "mid-levels" | "mid-level providers" |

## Findings that need owner approval

| No. | Touches | Finding | Proposal |
|---|---|---|---|
| O1 | Clinical logic | Sign and Cosign stay available when allergies failed to load, so the allergy match never ran (`chart/order-new.component.tsx:1284-1285`, `screens/cosign.component.tsx:286`). H1 only makes this visible. | While allergies have not loaded, keep Sign and Cosign off for medicines: "Allergies didn't load. Try again to sign." Decide separately whether "not recorded" needs a reason. |
| O2 | Clinical logic | "Call next" follows priority, then wait. In the queue screenshot the patient with "Critical: HR 118, Temp 38.7, RR 24" is last, and the confirm sheet does not mention them (`queue/queue.component.tsx:420-432`). | Keep the order, but add to the sheet: "{{name}} is also waiting and has critical vitals." with "Call {{name}} instead". |
| O3 | Authentication | A new user types the 16-character temporary password to sign in, then again on the next screen (`screens/set-password.component.tsx:215-229`). | Carry it over in memory from the sign-in just made and show two boxes. Security should review this first. |
| O4 | Permissions, authentication | A lost temporary password means finding a system administrator. No reset was found on the phone (`credentialing/add-staff.component.tsx:574`). | "Make a new temporary password" on the staff page, for whoever the owner chooses. |
| O5 | Clinical logic | The dose notice appears only when the number equals the strength (`resources/order-defaults.ts:180`). "500 tablets" of a 500 mg tablet is caught; "1000 tablets" is not. The rule is still a draft. | Decide on a wider rule, for example a limit on tablets per dose, with clinical sign-off. |
| O6 | Clinical wording | Returning an order always needs a typed reason (`screens/cosign.component.tsx:603-614`). | Reason chips, for example "Check the dose", "Already ordered", "Not needed", "Other". The owner approves the list. |
| O7 | Credentialing policy | Records expired for more than 365 days leave the alert list (`knowledgebase/credentialing/alerts.json:12`). The list can then say "Nothing expires in the next 90 days." (`credentialing/credentialing-home.component.tsx:109`). | Keep expired records listed until they are renewed or removed. If not, say "Nothing expired in the last year or expires in the next 90 days." |

## What works well

- Request stop: three taps, plain reasons, and it says twice that nothing changes yet.
- Voice never sends or saves by itself, and unclear words are left out of the box.
- Templates are never pre-selected, and the form lists what was filled in.
- Most errors say what happened, what to do next, and whether anything was saved.
- Medicines due handles all the allergy states. It is the model for H1.

## Not checked

- The live app. The phone bundle `6ba8057a85dc` was not compared with this source.
- Real phones, one-handed use, screen readers, contrast, large text and dark mode.
- Most of the screenshots: 27 of the 65 were opened, all in light mode. No screenshot was found of the one-time password, first password, scan result, reference, application or dose notice screens, so those findings come from code.
- Server behaviour behind the texts, beyond a quick look at alert levels.
- Reading level of patient texts, and translations other than English.
- Chart, queue, nursing and messages were checked only briefly. Lab, dispensing, checkout, appointments, registration, consults, immunizations and growth were not reviewed.
- Whether a finding is already in an older task. Only a short search of the board was made.
