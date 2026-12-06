# Screen spec: Settings

Status: **built (TASK-0019), needs human review** · Owner: humanizer / setup · Kit: `../patterns/mobile-kit.md`

Route `/settings`. You reach it from More → More tools → **Settings**, or from the top-left menu → This app → **Settings**. App bar: "Settings" with a back chevron (falls back to More).

**Assistant engine** section:
- Intro line: "Which AI answers the Assistant. It only suggests: nothing is saved until you confirm."
- One radio group (kit `.choice` rows: 48 px, check mark plus weight, so colour is never the only signal). Each row shows:
  - **MedGemma — on this computer**: "Messages stay on this computer. Private, a little slower." It also shows the model name.
  - **Claude Code — dev only**: "Cloud model through the developer's login. Test data only, never real patients."
  - **Auto**: "Claude Code first, then MedGemma, then simple rules."
- Each row has a status badge (the one alert design: icon plus word):
  - Reachable (success)
  - Not reachable / Model not installed / Not installed (warning)
  - Off on this server (neutral)
  - For Auto: Reachable if any engine is, otherwise "Simple rules only".
- When there has been a real call, a line under the badge reports the last answer: "Last answer took 2.3 s", "Last try was too slow" or "Last try failed".
- Below the group: "Tried in this order: Claude Code → MedGemma → simple rules." followed by "Chosen in Settings." or "Server default."
- A ghost **Check again** button re-probes the engines.
- **Read-only** (the user is not a System Developer, from the gateway's `canEdit`): the line "Only a system administrator can change this." is shown, the radios are `aria-disabled` and the group is `aria-readonly`. Tapping does nothing.
- Saving: tapping a row saves at once. The row shows "Saving…", then a toast "Assistant engine: <name>." Errors appear as a warning toast:
  - 403: "Only a system administrator can change this."
  - 409: "That engine is not available on this server."
  - anything else: "Didn't save. Try again."
- Loading shows a skeleton of 3 rows. On a load error: warning + Try again. If the AI is off on the server: an info alert.
