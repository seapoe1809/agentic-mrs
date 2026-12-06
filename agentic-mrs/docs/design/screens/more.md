# Screen spec: More

Status: **built (TASK-0011), needs human review** · Owner: humanizer · Kit: `../patterns/mobile-kit.md`

Profile card (round avatar, person name, username · roles). **Work location** row → sheet with login locations (filter field
when > 8); one tap switches the session location (O3 framework call) and shows "Location changed to X." **Appearance**:
segmented System / Light / Dark (`data-theme` on `<html>`; "Applies to AgenticMRS screens on this phone. The full desktop view
stays light."). **Open full desktop view** → stock O3 home, redirect off for this tab. **Sign out** (ghost, danger colour, bottom,
never in the easy zone) → confirm sheet "Sign out of AgenticMRS on this phone?" (Stay signed in / Sign out) → O3 `/logout`, recent
patients cleared. Footer "AgenticMRS · built on OpenMRS". Locations error: warning + Try again.

## TASK-0028 changes (2026-12-06)
- **Work location** is a dropdown in a card (no sheet): current place shown, list opens below (search when > 8, 48 px rows),
  admin "Add location" at the end. A change also becomes the default for the next sign-in. See `phone-shell-t28.md` §2.
- **Open full desktop view** removed (phone first): the only way is the top-right account menu → **Full system**.
- The about line shows the logo.
