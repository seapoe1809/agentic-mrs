# Screen spec: Tasks

Status: **built (TASK-0011), needs human review** · Owner: humanizer · Kit: `../patterns/mobile-kit.md`

Read-only work list for the shift, safety first: (1) **Critical results today** (lab Observations today whose backend
interpretation is in `criticalInterpretationCodes`; patient, test, value + unit, time, "Critical high/low" badge) → summary;
(2) **Waiting in queue** (open queue entries with a waiting status; wait in minutes, queue name, priority badge) → summary;
(3) **Ready for payment** (bills with status PENDING) → checkout (read-only, hands off to Billing). Each section has its own
skeleton, empty ("No critical lab results today." / "Nobody is waiting in a queue right now." / "No bills are waiting for
payment."), error with "Try again" (critical-results failure is a critical alert), queue-module-missing and no-billing-access
states. Acknowledging a critical result (J3.3) is not built: it needs the clinical acknowledgement workflow.

TASK-0015: the critical list reads every lab result of the day first (W-01): success "No critical lab results today.
Checked N lab results today." only when all were checked; otherwise the critical alert "Couldn't check all of today's lab
results" (with what was found so far, and "n+" in the head). Queue and bills are fully paged with "Showing the first N"
(W-02) and follow the location chips (queue only, W-05). "Open queue: call in, done" opens the Queue screen (`queue.md`).
Rows carry the W-16 safety badges.
