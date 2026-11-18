---
# Path-scoped: https://code.claude.com/docs/en/memory#path-specific-rules
paths:
  - "**/*.{css,scss,sass,less}"
  - "**/*.{tsx,jsx,vue,svelte}"
  - "**/*.twig"
  - "**/{templates,parts,patterns,template-parts,blocks}/**/*.{php,html}"
  - "**/theme.json"
  - "**/tailwind.config.*"
---

# Design system: current rules

Project-owned rules. The kit ships no taste: only the Baseline (public floors) and rows that restate a public standard are active; every other row is a choice this project makes, `{{decide per project}}` until the user sets it. A row with an unfilled `{{…}}` is not a rule yet: verifiers hold the page to the Baseline row that backs it, and list a row no Baseline backs as not measurable (no value, no baseline). Fill it from the design source; "decide per project" = the user's value. Delete a row the project does not want.

## How to use this file
- **Tokens are the only source of sizes and colours** (`{{token file}}`); a raw hex, px or ms in a component is a finding.
- **Change a rule by rewriting its row**, Source ending `reversed <YYYY-MM-DD> <CD-n>`; history: the decision rows (CLIENT `## Confirmed Decisions`; solo: DECISIONS.md). Search the code for the old rule; one task lists pages built on it.
- Rows state what shipped. Reuse a ruling on the same shape of choice. This project's rule beats any skill's. No source, no row: Source is a public standard or the decision row (`{{CD-n}}`) that set it.
- **Measure**: fresh verifier, live page, `.claude/tools/measure.js`; @W = each RW-1 width, @L = each RW-2 locale. Code is not evidence.

## Baseline (applies until the project sets its own value)
Public floors, not taste: a page under them looks unfinished whatever the design. No layout, component or section order is required (no hero, eyebrow, card or body-then-button pattern); unusual and creative layouts are expected. "backs X" = holds while row X is unfilled; a filled X replaces it. A row that backs nothing always applies. Where sources differ the stricter floor is kept, noted in Source. Phone < 600px, tablet 600–839, desktop ≥ 840 (Material 3 breakpoints).

| Rule | Value / token | How to measure | Source |
|---|---|---|---|
| BL-1 No text or control inside the side gutter; full-bleed images and backgrounds exempt | phone 16px · tablet and desktop 24px | baselineScan().edges at 320, 390, 768, 1024, 1440, 2560 | https://m3.material.io/foundations/layout/breakpoints/compact (16dp; /medium, /expanded, /large-extra-large: 24dp) |
| BL-3 A button's label never nears its edge (backs CM-5) | 16px left and right | baselineScan().buttons at 390, 1440 | https://m3.material.io/components/buttons/specs (small button padding 24dp in M3, 16dp in M3 Expressive: the smaller is the floor) |
| BL-4 Card content inset from the card's painted edge, every side | 16px | baselineScan().cards at 390, 1440 | https://m3.material.io/components/cards/specs (left/right padding 16dp; top/bottom not given, the same floor is used) |
| BL-5 Field text inset and field height | 16px (12px beside an icon) · 44px tall | baselineScan().fields at 390, 1440 | https://m3.material.io/components/text-fields/specs (left/right padding 16dp, 12dp with icons); height: https://developer.apple.com/design/human-interface-guidelines/buttons (hit region ≥ 44x44 pt) and https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html (44 by 44 CSS px, AAA); M3's 56dp container is a default, not a minimum, so CM-3 (44) stands |
| BL-6 Line height of wrapping body text | ≥ 1.5 × font size | baselineScan().lineHeight @W | https://www.w3.org/WAI/WCAG22/Understanding/visual-presentation.html (≥ 1.5) |
| BL-8 Gap between neighbouring targets; links inside running text exempt | 8px | baselineScan().targets at 390 | https://m3.material.io/foundations/designing/structure (8dp) |
| BL-9 Body text line length (backs SP-5) | ≤ 80 characters | baselineScan().measure @W | https://www.w3.org/WAI/WCAG22/Understanding/visual-presentation.html (≤ 80); https://m3.material.io/foundations/layout/breakpoints/overview says 40-60, a design choice, not a floor |
| BL-10 Images keep their proportions; cover and contain crops are fine | drawn ratio = file ratio (1px) | baselineScan().images @W | https://developer.mozilla.org/en-US/docs/Web/CSS/object-fit (fill stretches) |

## Spacing and layout
| Rule | Value / token | How to measure | Source |
|---|---|---|---|
| SP-1 Every gap is a step of one spacing scale, named by use | `{{decide per project: the scale}}` | styles() gaps @W are steps | `{{CD-n}}` |
| SP-2 Section padding is the section's size token, never at the call site | `{{decide per project: section size}}` | equal hero padding-top @W | `{{CD-n}}` |
| SP-3 Gap between sections by meaning | `{{decide per project: steps}}` | gap() between sections | `{{CD-n}}` |
| SP-4 Container widths, chosen per block | `{{decide per project: prose · wide · full}}` | styles() max-width @W | `{{CD-n}}` |
| SP-5 Prose line length | `{{decide per project: characters}}` | characters per body line @W | `{{CD-n}}` |
| SP-6 A bleeding section's text column | `{{decide per project}}` | SP-5 at 1440, 1920, 2560 | `{{CD-n}}` |
| SP-7 One token per shared axis and distance | `{{decide per project: --axis-*}}` | edge x table @W, difference 0 | `{{CD-n}}` |
| SP-8 Content alignment inside equal-height grids | `{{decide per project}}` | space above vs below per card @W @L | `{{CD-n}}` |
| SP-9 Badly wrapping text: wider box or smaller type | `{{decide per project}}` | width vs a nowrap probe | `{{CD-n}}` |
| SP-10 After a resize, recheck both axes | `{{decide per project}}` | width, height, gap() before, after | `{{CD-n}}` |
| SP-11 No sideways scroll, no clipped text (reflow) | 0px at 320 | overflowScan() @W @L | https://www.w3.org/WAI/WCAG22/Understanding/reflow.html |
| SP-12 Maximum width of buttons and fields in a wide container | `{{decide per project}}` | styles() width above `{{first breakpoint}}` | `{{CD-n}}` |
| SP-13 Breakpoints, each named by what changes | `{{decide per project: width → change}}` | every served media query listed | `{{CD-n}}` |

## Typography
| Rule | Value / token | How to measure | Source |
|---|---|---|---|
| TY-1 Sizes only from the type scale | `{{decide per project: --text-*}}` | styles() font-size per role @W | `{{CD-n}}` |
| TY-2 Smallest body size on phones | `{{decide per project}}` | smallest body size at 320, 390 | `{{CD-n}}` |
| TY-3 Faces and weights per role | `{{decide per project: role → face, weight}}` | styles() per role | `{{CD-n}}` |
| TY-4 Design-file weights mapped to the build's face | `{{decide per project: design → build weight}}` | styles() weights; textCut @W @L | `{{CD-n}}` |
| TY-5 Longest body paragraph before it is broken up | `{{decide per project: lines at 1440}}` | lines per paragraph at 1440 | `{{CD-n}}` |

## Colour and contrast
| Rule | Value / token | How to measure | Source |
|---|---|---|---|
| CO-1 Colour only as tokens, no raw literals; colour space: decide per project | `{{space · --color-*}}` | literals vs tokens per folder | `{{CD-n}}` |
| CO-2 Colour proportions and number of accents | `{{decide per project}}` | accent pixel share per section, 1440 | `{{CD-n}}` |
| CO-3 Gradients: where allowed, which hues | `{{decide per project}}` | hue of each gradient stop | `{{CD-n}}` |
| CO-4 Text 4.5:1 (3:1 at ≥24px or ≥18.66px bold); on photos vs the lightest pixel; per state, role | 4.5 / 3 | renderedContrast(); photos: 2 frozen shots, hideInk, worst glyph | https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html |
| CO-5 Disabled controls: readable, no hover reaction | `{{decide per project: --ink-disabled}}` | contrast; no :hover matches :disabled | `{{CD-n}}` |
| CO-6 Colour schemes offered (light, dark or both) | `{{decide per project}}` | dark-scheme emulation | `{{CD-n}}` |

## Components and states
| Rule | Value / token | How to measure | Source |
|---|---|---|---|
| CM-1 Compose the project's primitives | `{{decide per project: library}}` | lint ratchet count only falls | `{{CD-n}}` |
| CM-2 Which of loading, empty, error, success states each view has | `{{decide per project}}` | force each, screenshot | `{{CD-n}}` |
| CM-3 Targets 44×44 (24 = the AA floor, exemption stated) | 44px | targetSizes({min: 44}) at 390 | https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html; https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html |
| CM-4 A visible focus indicator on everything focusable, 3:1 vs surface | 3:1 | real Tab presses, focusState() | https://www.w3.org/WAI/WCAG22/Understanding/focus-visible.html; https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html |
| CM-5 Label position in buttons and links | `{{decide per project: padding per size}}` | ink vs box centre ≤1px | `{{CD-n}}` |
| CM-6 Button labels wrap or not | `{{decide per project}}` | 1 line @W @L | `{{CD-n}}` |
| CM-7 Button heights and widths in a pair | `{{decide per project}}` | styles() height per pair | `{{CD-n}}` |
| CM-8 What may appear on hover only | `{{decide per project}}` | touch emulation at 1024 | `{{CD-n}}` |
| CM-9 A repeated interaction is one exported constant | `{{decide per project}}` | search the code: one definition | `{{CD-n}}` |
| CM-10 N-across rows fit the longest label per locale and their item count | `{{decide per project}}` | label lines, last-row fill @W @L | `{{CD-n}}` |
| CM-11 Auto-moving content has a pause control | WCAG 2.2.2 | pause by keyboard | https://www.w3.org/WAI/WCAG22/Understanding/pause-stop-hide.html |

## Motion
| Rule | Value / token | How to measure | Source |
|---|---|---|---|
| MO-1 Durations and easings only from tokens | `{{decide per project: --duration-*}}` | search the code for literals | `{{CD-n}}` |
| MO-2 Hover, focus, press timing: decide per project | `{{ms · easing}}` | transition per state | `{{CD-n}}` |
| MO-3 Entry animations: allowed start states | `{{decide per project}}` | animationStates() | `{{CD-n}}` |
| MO-4 Motion started by interaction can be turned off (prefers-reduced-motion) | end state only | emulate reduced motion: end state only | https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions.html |
| MO-5 Reveal technique on text and on media | `{{decide per project}}` | per frame in a real scroll, longest locale | `{{CD-n}}` |
| MO-6 Hover backplates, moving hovers: decide per project, each a CM-9 pattern | `{{where}}` | forced :hover | `{{CD-n}}` |

## Responsive widths and locales
| Rule | Value / token | How to measure | Source |
|---|---|---|---|
| RW-1 Test widths; a fix names the widths and locales it covers and misses | 320 360 390 430 768 1024 1280 1440 1536 1710 1920 2560 `{{+ the user's monitor}}` | device emulation; innerWidth | https://www.w3.org/WAI/WCAG22/Understanding/reflow.html (320 CSS px); measure.js widthsTable |
| RW-2 Locales, longest first | `{{decide per project: locales}}` | every page in each | `{{CD-n}}` |
| RW-3 What reveals on hover, and on touch | `{{decide per project}}` | touch emulation at 1024 | `{{CD-n}}` |
| RW-4 One landscape touch check | `{{decide per project: e.g. 844×390}}` | nothing hidden vs portrait | `{{CD-n}}` |
| RW-5 Which strings are translated | `{{decide per project}}` | per-locale scan; href vs label | `{{CD-n}}` |

## Imagery
| Rule | Value / token | How to measure | Source |
|---|---|---|---|
| IM-1 Served image resolution vs its drawn width | `{{decide per project: e.g. 2×}}` | imageResolution() @W | `{{CD-n}}` |
| IM-2 srcset and sizes on every img; sizes = drawn size | `{{decide per project}}` | DOM scan | https://developer.mozilla.org/en-US/docs/Web/HTML/Element/img |
| IM-3 Check EXIF orientation before judging a crop; a replaced image gets a new path | `{{decide per project}}` | EXIF Orientation tag (any EXIF reader); new URL | `{{CD-n}}` |
| IM-4 Know what each raster in a design frame is | `{{decide per project}}` | open each asset full size | `{{CD-n}}` |
| IM-5 Text alternatives for every meaningful image; they state only sourced facts | - | alt vs sources | https://www.w3.org/WAI/WCAG22/Understanding/non-text-content.html |

## Banned patterns
| Rule | Value / token | How to measure | Source |
|---|---|---|---|
| BAN-1 Visual patterns this project bans | `{{decide per project}}` | screenshot review; search the code for each | `{{CD-n}}` |
| BAN-2 Control styles this project bans | `{{decide per project}}` | screenshot review | `{{CD-n}}` |
| BAN-3 Heading and eyebrow patterns this project bans | `{{decide per project}}` | eyebrow vs heading | `{{CD-n}}` |
| BAN-4 Pages that carry no decoration | `{{decide per project}}` | screenshot review | `{{CD-n}}` |
| BAN-5 How a reference design may be used | `{{decide per project}}` | height + words, both pages | `{{CD-n}}` |
