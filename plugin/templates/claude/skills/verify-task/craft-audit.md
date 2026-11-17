# Craft audit: what the craft lens looks at

Read by the craft lens of the `verify-change` workflow (one agent per page, at 390, 768 and 1440). Managed file: the project's own rules live in `.claude/rules/design-system.md`, which wins wherever the two differ.

Judge execution, never the design choice: an unusual layout, asymmetry, a bold or sparse composition, or the absence of a hero, eyebrow or cards is never a finding by itself. Viewport screenshots only, never full-page; scroll the whole page and open every image you take.

| Dimension | Look for | A number that makes it a BLOCK |
|---|---|---|
| Edges | Text or a control touching the screen edge or its own box edge | `baselineScan().edges`, `.cards`, `.buttons`: inset below the floor |
| Padding | Missing or cramped padding inside sections, cards, buttons, fields | `styles()` padding against the design-system row or Baseline floor |
| Rhythm | Uneven spacing between like elements (cards in a row, list items, sections) | `gap()` between siblings: differences over 2px |
| Alignment | Edges that should line up and do not (headings, columns, buttons in a row) | left or right edges of the elements: differences over 2px |
| Grouping | A heading nearer the block above than its own text | `baselineScan().headings`: space above ÷ space below ≤ 1 |
| Type | Wrong hierarchy (a sub-heading larger than its heading), cut or overflowing text, lines far too long | `styles()` font sizes; `textCut()`; `baselineScan().measure` |
| Images | Stretched, blurry or badly cropped images | `baselineScan().images`; `imageResolution()` |
| Defaults | Browser-default buttons, fields, fonts or lists left unstyled | `styles()` showing the user-agent value |
| Widths | A layout that breaks at one of the three widths: overlap, sideways scroll, a column too narrow to read | `overflowScan()`; element widths |

Each finding names the element, the width and the screenshot path. A BLOCK needs the number from the right-hand column; a look without a number is a WARN. A pass needs the screenshot paths as evidence.
