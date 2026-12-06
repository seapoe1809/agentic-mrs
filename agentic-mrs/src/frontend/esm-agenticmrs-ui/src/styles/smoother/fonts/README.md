# Self-hosted fonts (TASK-0010, ADR 0004)

Both fonts are licensed under the SIL Open Font License 1.1 (full text next to each file). They are served
from our own origin. The app never requests Google Fonts or any other font CDN.

| File | Family | Axes kept | Source | Licence |
|---|---|---|---|---|
| `Fraunces-VF.woff2` | Fraunces (display, `.bignum`) | `opsz` 9–144, `wght` 400–700, `SOFT` 0–100 (`WONK` pinned to 0) | `google/fonts` `ofl/fraunces/Fraunces[SOFT,WONK,opsz,wght].ttf` (sha256 `177ff6c0…abbb`) | `OFL-Fraunces.txt` |
| `Inter-VF.woff2` | Inter (UI) | `opsz` 14–32, `wght` 100–900 | `rsms/inter` release v4.1, `web/InterVariable.woff2` (sha256 `693b77d4…a8e3`) | `OFL-Inter.txt` |

Both are subset to Latin, Latin-1, Latin Extended-A, general punctuation, super/subscripts (SpO₂), arrows, ×, −,
and the ₹ € currency signs (fontTools `pyftsubset`, layout features kept, woff2). Scripts outside that set
(Devanagari, Tamil, Bengali ...) fall back to the system font stack in `--font-sans`; add Noto Sans subsets here
when patient-facing Indic text ships.

Rebuild: `fonttools varLib.instancer <Fraunces>.ttf WONK=0 wght=400:700`, then `pyftsubset --unicodes=<set above>
--layout-features='*' --flavor=woff2` on both files. Keeping the original family names is allowed: neither
copyright line declares a Reserved Font Name (checked 2026-12-03), so OFL condition 3 does not require a rename
for these subset/instanced builds. Re-check if a newer upstream version adds one.
