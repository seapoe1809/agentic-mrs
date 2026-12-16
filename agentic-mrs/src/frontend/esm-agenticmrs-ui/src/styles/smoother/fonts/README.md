# Self-hosted fonts (TASK-0010, ADR 0004)

Both fonts are licensed under the SIL Open Font License 1.1 (full text next to each file). They are served
from our own origin. The app never requests Google Fonts or any other font CDN.

| File | Family | Axes kept | Source | Licence |
|---|---|---|---|---|
| `Fraunces-latin.woff2` (46 kB), `Fraunces-latin-ext.woff2` (24 kB) | Fraunces (display, `.bignum`) | `opsz` 24–72, `wght` 500–600; `SOFT` pinned to 100, `WONK` to 0 | `google/fonts` `ofl/fraunces/Fraunces[SOFT,WONK,opsz,wght].ttf` (sha256 `177ff6c0…abbb`) | `OFL-Fraunces.txt` |
| `Inter-latin.woff2` (36 kB), `Inter-latin-ext.woff2` (10 kB) | Inter (UI) | `wght` 400–700; `opsz` pinned to 14 (text) | `rsms/inter` release v4.1, `web/InterVariable.woff2` (sha256 `693b77d4…a8e3`) | `OFL-Inter.txt` |

TASK-0056 (phone bytes): one file per script, declared with `unicode-range` in `../tokens.css`, `font-display: swap`.
A phone downloads only the `-latin` files (82 kB together; the two full files were 250 kB). The `-latin-ext`
files load only when a letter from Latin Extended-A/B (e.g. a name with Š, ő, ł) is on screen.

- `latin`: U+0000-00FF, ı, Œœ, modifier letters, general punctuation, super/subscripts (SpO₂), currency (₹ €), ™,
  arrows, −, ∕, BOM, U+FFFD.
- `latin-ext`: U+0100-024F (minus the three above), U+1E00-1EFF.
- Axes are cut to what the CSS uses. Inter 400–700: Carbon's 300 headings on the desktop "Full system" pages show
  at 400 (keeping 300 would add 10 kB to every phone). Inter at the text optical size: the largest Inter text is
  22 px (keeping the `opsz` axis would add 20 kB). Fraunces is only used at 500/600 with `'SOFT' 100` and `'opsz'`
  24/48/72, or with no setting on the 20 px form title (now drawn at opsz 24, SOFT 100 like every other display use).
- Layout features: the subsetter defaults (kern, liga, calt, locl, marks, fractions) plus `tnum` / `lnum` (tabular
  figures in vitals and lists).
- Devanagari, Tamil, Bengali ... are not in these files (they never were): they fall back to the system font stack
  in `--font-sans`. Add Noto Sans subsets here, as their own `unicode-range` faces, when patient-facing Indic text
  ships (today `translations/` has English only).

`source/` keeps the TASK-0010 builds (`Inter-VF.woff2`, `Fraunces-VF.woff2`: Latin, Latin-1, Latin Extended-A and
the symbols above, all axes). They are inputs only; nothing references them.

Rebuild: `python tools/subset-fonts.py src/styles/smoother/fonts/source src/styles/smoother/fonts` (needs fontTools +
brotli; it instances the axes with `varLib.instancer`, then subsets each script to woff2). To rebuild `source/` from
upstream: `fonttools varLib.instancer <Fraunces>.ttf WONK=0 wght=400:700`, then `pyftsubset --unicodes=<the set
above> --layout-features='*' --flavor=woff2` on both files. Keeping the original family names is allowed: neither
copyright line declares a Reserved Font Name (checked 2026-12-03), so OFL condition 3 does not require a rename
for these subset/instanced builds. Re-check if a newer upstream version adds one.
