export const meta = {
  name: 'verify-change',
  description: 'Fresh multi-lens verification of one deployed change at a pinned URL + sha: design-system rows (one agent per rule group, Baseline floors included), craft review by eye, design fidelity against the Figma frame or reference, screenshot review, flows, widths x locales, accessibility, adversarial refuter. Returns PASS / BLOCK / PARTIAL with evidence and a not-measured list.',
  whenToUse: 'Closing a BUILT row that touches several pages or needs more than one lens. Args: {url, sha, task, pages, rulesPath, rows, maxAgents, flows, design?: {<page>: <Figma frame URL or reference>}, groups?: ["SP","TY"], widths?, locales?, date?, scratchDir?, browserAgents?}. rows and maxAgents come from .claude/tools/verify-plan.mjs; maxAgents is the count the user said yes to. At most 40 lens agents and 10 refuters per run. One page, one lens: use the verifier agent directly.',
  phases: [
    { title: 'Pin', detail: 'confirm the URL serves the sha' },
    { title: 'Measure', detail: 'one fresh verifier per lens and page' },
    { title: 'Refute', detail: 'every BLOCK gets a second independent refuter' },
    { title: 'Verdict', detail: 'computed in code from the evidence' },
  ],
}

// Script API: https://code.claude.com/docs/en/workflows (meta literal, agent/parallel/pipeline/phase/log,
// global args and budget; no filesystem, no clock or random calls). Agents run as the project's `verifier` type
// (.claude/agents/verifier.md), so its model line decides the model: measure, then pin. The cheap stages
// (pin, refute) pass a lower effort; measuring stages keep the agent's own.
// Why each part exists: fresh cold verifier, pin URL+sha, harness first,
// negative control, BLOCKs re-derived by a second reader, not-measured list.

const A = args || {}
if (!A.url || !A.sha) throw new Error('verify-change needs args.url (deployed preview, not localhost) and args.sha')
// The verdict file's name carries the first 7 characters of the sha, which the VERIFIED gate requires (verify-g3 N10).
if (!/^[0-9a-f]{7,40}$/i.test(String(A.sha))) throw new Error('verify-change needs args.sha as a commit sha of 7 to 40 hex characters')
const sha7 = String(A.sha).slice(0, 7).toLowerCase()
// Text that came from an agent goes into the verdict file on one line, with any "VERDICT:" defused: the gate reads a
// line starting VERDICT, and only the first line may carry one (verify-g3 N2).
const one = (x) => String(x == null ? '' : x).replace(/[\r\n\u2028\u2029\u0085]+/g, ' ').replace(/VERDICT(\W*:)/gi, 'verdict$1').trim()
// The file the ✅ VERIFIED gate reads (registry.mjs verdictFound): <registryDir>/reports/<ID>-verify-<sha7>.md with
// "VERDICT: PASS · <url> · <sha> · <date>" as its first VERDICT line. Built on every exit, PARTIAL ones included; only
// a PASS line can close the task. The script cannot write files. A PASS is written by one more verifier agent
// (writeVerdict below); a BLOCK or PARTIAL text the main session writes there itself.
function verdictFileOf(head, lines) {
  return {
    name: A.task && /^[A-Z]+-\d+$/.test(String(A.task)) ? `${A.task}-verify-${sha7}.md` : null,
    ...(A.task ? {} : { why_no_name: 'pass args.task (the row ID) to get the file name the gate reads' }),
    text: [`# Verify ${one(A.task || '')} · verify-change`.trimEnd(), '', `VERDICT: ${head} · ${one(A.url)} · ${String(A.sha).toLowerCase()} · ${one(A.date || 'date not given')}`, ...lines.map(one), ''].join('\n'),
  }
}
const pages = Array.isArray(A.pages) && A.pages.length ? A.pages : [A.url]
const rulesPath = A.rulesPath || '.claude/rules/design-system.md'
const flows = Array.isArray(A.flows) ? A.flows : []
// Not under .claude/: writes there are protected paths, never auto-approved (permission-modes.md "Protected paths").
const scratch = A.scratchDir || `PM/.scratch/verify/${String(A.sha).slice(0, 12)}`
const BROWSER_AGENTS = Math.max(1, Math.min(4, Number(A.browserAgents) || 2)) // cap browsers on one machine
const TYPE = A.agentType || 'verifier'
const design = A.design && typeof A.design === 'object' ? A.design : {}
const onlyGroups = Array.isArray(A.groups) && A.groups.length ? A.groups : null
const BUDGET = typeof budget !== 'undefined' && budget && budget.total ? budget : null
// Hard maxima per run, the same numbers as .claude/tools/verify-plan.mjs (a test checks they match). The user sees
// that tool's count first and passes it as maxAgents; the run never starts more agents than that.
const MAX_LENS = 40, MAX_REFUTERS = 10
const MAX_AGENTS = Number(A.maxAgents)
if (!(MAX_AGENTS > 0)) throw new Error('verify-change needs args.maxAgents: run .claude/tools/verify-plan.mjs, show the user its PLAN line, and pass its maxAgents only after their yes')
// The rules rows come in args, read by verify-plan.mjs in code (cross-check C-19: an agent that only copied the table
// to the script was a relay, and a lazy copy could drop rows unseen, C-17).
if (!Array.isArray(A.rows)) throw new Error('verify-change needs args.rows: run .claude/tools/verify-plan.mjs and pass the args it prints')

const S = (extra) => ({ type: 'object', ...extra })
const STR = { type: 'string' }
const NOT_MEASURED = { type: 'array', items: S({ properties: { what: STR, why: STR }, required: ['what', 'why'] }) }
const FINDING = S({
  properties: {
    severity: { type: 'string', enum: ['BLOCK', 'WARN'] },
    rule: STR, page: STR, width: { type: 'number' }, locale: STR,
    expected: STR, measured: STR, evidence: STR, method: STR,
  },
  required: ['severity', 'rule', 'expected', 'measured', 'evidence', 'method'],
})
const LENS = S({
  properties: {
    harness_ok: { type: 'boolean' },
    harness: STR,
    negative_control: S({ properties: { what: STR, caught: { type: 'boolean' }, evidence: STR }, required: ['what', 'caught', 'evidence'] }),
    findings: { type: 'array', items: FINDING },
    passes: { type: 'array', items: S({ properties: { rule: STR, evidence: STR }, required: ['rule', 'evidence'] }) },
    not_measured: NOT_MEASURED,
    coverage: STR,
  },
  required: ['harness_ok', 'harness', 'negative_control', 'findings', 'passes', 'not_measured', 'coverage'],
})
const PIN = S({
  properties: {
    pinned: { type: 'boolean' },
    served_sha_evidence: STR,
    known_hangs: { type: 'array', items: STR },
    not_measured: NOT_MEASURED,
  },
  required: ['pinned', 'served_sha_evidence', 'not_measured'],
})
const WROTE = S({ properties: { written: { type: 'boolean' }, content: STR }, required: ['written', 'content'] })
const REFUTE = S({
  properties: { remeasured: { type: 'boolean' }, refuted: { type: 'boolean' }, method: STR, evidence: STR },
  required: ['remeasured', 'refuted', 'method', 'evidence'],
})

const COMMON = `Target: ${A.url} at sha ${A.sha}. You are a fresh verifier: you did not build this and have no stake in it passing. Nothing the builder reported is evidence.
Before any browser read: install .claude/tools/measure.js (see its header), emulate the width, and check harnessOk in the SAME call that measures. harnessOk false twice = stop browser work and list it under not_measured with the harness output.
Read computed style, text ink or served pixels, never class names or source. Run a negative control (window.__cw.selfTest(), or a known-bad input for your lens) and report whether it was caught.
Write partial findings to ${scratch}/<your label>.md as you go. Open your own page (isolatedContext = your label); never resize or drive another session's page. Anything you could not measure goes in not_measured with the reason.`

// Run thunks with at most n at once (browser cap). Start order follows finish times, so a resumed
// run may re-run some agents instead of reading them from cache.
async function limited(n, thunks) {
  const out = new Array(thunks.length)
  let next = 0
  async function lane() { while (next < thunks.length) { const i = next++; try { out[i] = await thunks[i]() } catch (e) { out[i] = null } } }
  await Promise.all(Array.from({ length: Math.min(n, thunks.length) }, lane))
  return out
}

// A PASS closes a task only when a verifier agent is on record as the writer of the file (registry.mjs verdict asks
// the report-written hook's record): the session that ordered this run must not write its own PASS. So on PASS one
// more verifier agent writes the text computed here, unchanged, and returns what it read back; the script compares
// the two, and text that did not arrive unchanged is reported as not written. `started`: agents this run has started.
// Whether that agent's write reaches the hook that makes the record is not known (hooks inside a workflow were never
// recorded), and the script cannot look. So every PASS result carries the one route that works either way, in the
// words registry.mjs uses for it (`unproven`, NEXT): if_unproven.
const IF_UNPROVEN = `start one verifier agent (Agent tool) on ${sha7}: its own report, written with the Write tool as ${A.task || '<ID>'}-verify-${sha7}-r2.md, closes the task (registry.mjs verdict ${A.task || '<ID>'} <that report>). Use it when registry.mjs verdict answers "unproven" for this file, or when written is false; never write or change a PASS yourself`
async function writeVerdict(file0, started) {
  const file = { ...file0, if_unproven: IF_UNPROVEN }
  if (!file.name) return { ...file, written: false, why_not_written: file.why_no_name }
  const path = `${String(A.reportsDir || '.claude/reports').replace(/\/+$/, '')}/${file.name}`
  if (started >= MAX_AGENTS) return { ...file, path, written: false, why_not_written: `no agent left of the ${MAX_AGENTS} the user accepted` }
  let back = null
  try {
    back = await agent(`You are the last step of a verification run. Its verdict was computed in code from the other agents' evidence; your only job is to put it on disk. With the Write tool, write exactly the text between the two marker lines (not the markers) to ${path}, a path from the project's main folder (overwrite a file that is there). Change nothing: no word, no line, nothing added. Then read the file with the Read tool and return its text as "content", without line numbers, and written=true. Judge nothing and run no other command.\n<<<VERDICT-FILE\n${file.text}VERDICT-FILE>>>`,
      { label: 'write-verdict', phase: 'Verdict', schema: WROTE, agentType: TYPE, effort: 'low' })
  } catch (e) { back = null }
  const same = !!back && back.written === true && String(back.content).replace(/\s+$/, '') === file.text.replace(/\s+$/, '')
  return { ...file, path, written: same, ...(same ? {} : { why_not_written: back ? 'the file the agent read back is not the text computed here' : 'the writing agent died' }) }
}

const widths = Array.isArray(A.widths) && A.widths.length ? A.widths : [320, 390, 768, 1024, 1440, 1710, 1920, 2560]
const locales = Array.isArray(A.locales) && A.locales.length ? A.locales : ['default']
const allRows = A.rows
const rowText = (r) => `- ${r.id}: ${r.rule}${r.value ? ` = ${r.value}` : ''} | how: ${r.how}`
// Rows judged by looking (how = "screenshot review") get their own lens; the rest split by group (SP, TY, CO …),
// so one agent measures a handful of rows, not the whole table, and a PASS is reachable.
// A row whose rule or value still holds an unfilled {{…}} is not a rule yet (design-system.md, D14). Blank is not
// skip: a Baseline row (BL-n, public floors with a source) that "backs" it holds the page to its floor meanwhile.
// Only an unfilled row no Baseline row backs is listed as "not measurable: unfilled"; it never makes a PASS impossible.
// A Baseline row whose backed rows are all filled is superseded by the project's values; one that backs nothing always applies.
const isUnfilled = (r) => /\{\{[^}]*\}\}/.test(`${r.rule} ${r.value || ''}`)
const isBaseline = (r) => /^BL-\d+$/.test(String(r.id))
const backsOf = (r) => ((/\(backs ([^)]+)\)/.exec(r.rule) || [])[1] || '').split(/,\s*/).filter(Boolean)
const baseRows = allRows.filter(isBaseline)
const projRows = allRows.filter((r) => !isBaseline(r))
const backerOf = (id) => baseRows.find((b) => backsOf(b).includes(id))
const heldToBaseline = projRows.filter((r) => isUnfilled(r) && backerOf(r.id)).map((r) => ({ id: r.id, via: backerOf(r.id).id }))
const unfilled = projRows.filter((r) => isUnfilled(r) && !backerOf(r.id)).map((r) => ({ id: r.id, why: 'not measurable: unfilled' }))
const superseded = baseRows.filter((b) => backsOf(b).length && backsOf(b).every((id) => projRows.some((r) => r.id === id && !isUnfilled(r))))
const activeBase = baseRows.filter((b) => !superseded.includes(b)).map((b) => {
  const held = heldToBaseline.filter((h) => h.via === b.id).map((h) => h.id)
  return held.length ? { ...b, rule: `${b.rule} [floor for unfilled ${held.join(', ')}]` } : b
})
const ruleRows = [...projRows.filter((r) => !isUnfilled(r)), ...activeBase]
const looked = ruleRows.filter((r) => /screenshot review/i.test(r.how))
const groups = {}
for (const r of ruleRows.filter((x) => !looked.includes(x))) {
  const g = String(r.id).split('-')[0] || 'rows'
  // Baseline floors run whatever args.groups says: they are what catches a page with no padding at all.
  if (!onlyGroups || onlyGroups.includes(g) || g === 'BL') (groups[g] = groups[g] || []).push(r)
}
// Groups outside args.groups are out of scope, not unmeasured: the caller scoped the run to the rows the change touches.
// A named group the table does not have (a typo such as "sp", or a group with only unfilled rows) measures nothing:
// it is listed as not measured, so the run cannot PASS on it (verify-g3 N1).
const knownGroups = new Set(ruleRows.map((r) => String(r.id).split('-')[0]))
const unknownGroups = onlyGroups ? onlyGroups.filter((g) => !knownGroups.has(g)) : []
const outOfScope = onlyGroups ? [...new Set(ruleRows.map((r) => String(r.id).split('-')[0]))].filter((g) => !onlyGroups.includes(g) && g !== 'BL') : []
// Craft lens: one agent per page (all three widths in it), judging by the kit's own audit dimensions, a managed file
// installed with this workflow. Nothing is read from the user's home folder (cross-check C-3: a path to the author's
// personal skill made every run PARTIAL on any other machine).
const CRAFT = '.claude/skills/verify-task/craft-audit.md'
// The project's own audit skills, optional (clockwork.json verify.craftSkills; verify-plan passes them as args.craftSkills).
const CRAFT_EXTRA = Array.isArray(A.craftSkills) && A.craftSkills.length ? `, then the project's own audit skills: ${A.craftSkills.map(String).join(', ')}` : ''
const BASE_NOTE = 'Baseline rows (BL-n): install measure.js, emulate each width the row names, run window.__cw.baselineScan() and read the list the row names; every item in it is a finding with its numbers (BLOCK), unless it falls under the exemption the row itself states. '

// One task per lens x page (flows: one per flow). Each is independent, so they run without a barrier.
// The adversarial refuter goes first so a token budget never drops it.
const tasks = []
tasks.push({ lens: 'adversarial', page: pages.join(', '), prompt: `Lens: adversarial refuter. Your only job is to prove this change broken. Diff ${A.sha} against its parent: what did the fix over-reach into, what must not have changed, which other pages match the changed selectors or components (measure them too), which cross-page drift appeared. Every claim you make is a measurement with numbers.` })
for (const page of pages) {
  for (const [g, rows] of Object.entries(groups)) tasks.push({ lens: `design-system ${g}`, page, prompt: `Lens: design-system rows ${g} on ${page}. ${g === 'BL' ? BASE_NOTE : ''}Measure EVERY row below with its "how" method (locale ${locales[0]}) at 390 and 1440, and at every width the row itself names; "@W" in a row means all of ${widths.join(', ')}. (The responsive lens covers every width for overflow and cut text.) A row you cannot measure goes in not_measured; never pass it by reading source.\n${rows.map(rowText).join('\n')}` })
  if (design[page]) tasks.push({ lens: 'design-fidelity', page, prompt: `Lens: design fidelity on ${page} against its design source ${design[page]}. Fetch the frame with the Figma tools (get_screenshot for the picture, get_design_context or get_metadata for sizes) or open the reference. Emulate the frame's width. Compare rendered geometry with the frame: position, width and height of each section, heading, image and button; gaps and padding; font size, weight and line height. Take your own screenshot at that width and look at both side by side. Each difference over 2px, or any element missing, moved or added, is a finding with both numbers.` })
  if (looked.length) tasks.push({ lens: 'screenshot-review', page, prompt: `Lens: screenshot review on ${page}. Take viewport screenshots at 390 and 1440 (never full-page), open each image and look at it. Judge each row below by what you see, naming the element and the screenshot; a pass needs the screenshot path as evidence.\n${looked.map(rowText).join('\n')}` })
  tasks.push({ lens: 'craft', page, prompt: `Lens: craft review on ${page}, by eye, as a senior designer would. First read ${CRAFT} (the audit dimensions and what makes a finding a BLOCK)${CRAFT_EXTRA}; ${rulesPath} wins wherever they differ. At 390, 768 and 1440 (this one agent does all three): viewport screenshots only (never full-page), scroll through the whole page, open each image and look at it. Judge execution, never the design choice: an unusual layout, asymmetry, bold or sparse composition, or the absence of a hero, eyebrow or cards is never a finding by itself. Report every obvious craft defect: text or a control touching the screen edge or its box edge, missing or cramped padding, uneven spacing between like elements, edges that should line up and do not, a heading nearer the block above than its own text, stretched images, default-looking UI (browser-default buttons, fields, fonts or lists). Each finding names the element, the width and the screenshot path; a BLOCK also needs a number read with styles() or baselineScan(), a look without a number is a WARN. A pass needs the screenshot paths as evidence.` })
  tasks.push({ lens: 'responsive-locales', page, prompt: `Lens: responsive + locales on ${page}. For each width in ${widths.join(', ')} and each locale in ${locales.join(', ')}: overflowScan, textCut, images (imageResolution), anchors. Name the widths and locales covered and not covered.` })
  tasks.push({ lens: 'accessibility', page, prompt: `Lens: accessibility on ${page}. renderedContrast on all text (needsPixelCheck items: two screenshots with hideInk, report the floor), focus ring after real Tab presses (focusState), targetSizes, pause control on auto-moving content, fragment targets (anchorLanding). Widths: 390 and 1440 minimum.` })
}
for (const f of flows) {
  const name = typeof f === 'string' ? f : f.name
  tasks.push({ lens: 'functional-flow', page: name, prompt: `Lens: functional flow "${name}": ${JSON.stringify(f)}. Drive it end to end in the browser as the real user would. Proof is the downstream record (CRM row, stored file, email in the test inbox, analytics event arriving), never the UI toast or an HTTP 2xx. Before any write: state the blast radius, use only test accounts/markers named in the flow, clean up and read back. If you cannot read the downstream store with your tools, the flow is NOT MEASURED.` })
}
// Over the maxima: refuse here, before any agent (verify-g3 N10: the pin used to run first).
if (tasks.length > MAX_LENS || 1 + tasks.length > MAX_AGENTS) {
  return { verdict: 'PARTIAL', url: A.url, sha: A.sha, date: A.date || null, reason: `not run: ${tasks.length} lens agents is over ${tasks.length > MAX_LENS ? `the ${MAX_LENS} maximum per run` : `the ${MAX_AGENTS} agents the user accepted`}; pass groups or fewer pages, and run verify-plan.mjs again`,
    confirmed_blocks: [], unconfirmed_blocks: [], refuted: [], warnings: [], passes: 0, not_measured: [{ what: 'every lens', why: 'over the agent maximum; nothing was measured' }],
    verdict_file: verdictFileOf('PARTIAL', ['NOT MEASURED: every lens · over the agent maximum; nothing was started']) }
}
let refuteSlots = Math.min(MAX_REFUTERS, MAX_AGENTS - 1 - tasks.length)
const refuteMax = refuteSlots
// Cost is stated up front, so nobody launches a multi-million-token run by accident (about 150k tokens per lens agent).
log(`verify-change: ${tasks.length} lens agent(s) + 1 pin + up to ${refuteSlots} refuter(s), one per BLOCK, about ${(tasks.length * 0.15).toFixed(1)}M tokens (estimate, ~150k each), plus the measure.js install each browser agent re-types per page load (~30 KB, assumed ~9k output tokens each time, not measured). ${Object.keys(groups).length} rule group(s) x ${pages.length} page(s), plus 1 craft agent per page (3 widths in one agent); pass args.groups to measure only the rows the change touches.`)
// No silent caps: with a token target set (budget.total), keep what fits (about 150k tokens per lens agent) and
// list the rest as not measured.
const dropped = []
phase('Pin')
const pin = await agent(`${COMMON}
Job: pin the target before anyone measures. (1) Prove ${A.url} serves sha ${A.sha}: find the deployment id or build marker in the served HTML/headers and match it to the sha (git log -1 ${A.sha}); name the method. If you cannot prove it, pinned=false. (2) List known instrument hangs for this site you find in the rules or reports (e.g. networkidle0, full-page screenshots).`,
  { label: 'pin', phase: 'Pin', schema: PIN, agentType: TYPE, effort: 'low' })

if (!pin || !pin.pinned) {
  return {
    verdict: 'PARTIAL', url: A.url, sha: A.sha, date: A.date || null,
    reason: pin ? `could not prove the URL serves the sha: ${pin.served_sha_evidence}` : 'pin agent died',
    confirmed_blocks: [], unconfirmed_blocks: [], refuted: [], warnings: [], passes: 0,
    not_measured: [{ what: 'everything', why: 'target not pinned to the sha; a verdict on another build is not a verdict' }],
    verdict_file: verdictFileOf('PARTIAL', [`NOT MEASURED: everything · ${pin ? `could not prove the URL serves the sha: ${pin.served_sha_evidence}` : 'pin agent died'}`]),
  }
}
const hangs = (pin.known_hangs || []).length ? `Known instrument hangs, avoid them: ${pin.known_hangs.join('; ')}.` : ''
if (BUDGET) {
  const fit = Math.max(1, Math.floor(BUDGET.remaining() / 150000))
  if (tasks.length > fit) { dropped.push(...tasks.splice(fit)); log(`token budget: ${dropped.length} lens task(s) not run: ${dropped.map((t) => `${t.lens} on ${t.page}`).join('; ')}`) }
}

phase('Measure')
const results = await limited(BROWSER_AGENTS, tasks.map((t, i) => async () => {
  const label = `${t.lens.replace(/\s+/g, '-')}-${i}`
  let r = null
  try {
    r = await agent(`${COMMON}\n${hangs}\n${t.prompt}\nTime-box: stop starting new checks at about 70% of your turns and return what you have.`,
      { label, phase: 'Measure', schema: LENS, agentType: TYPE })
  } catch (e) { r = null }
  if (!r) return { task: t, label, dead: true }
  const blocks = r.findings.filter((f) => f.severity === 'BLOCK')
  // Second, independent reader for every BLOCK, one after another inside this lane, so the browser cap holds.
  // Past the refuter maximum a BLOCK stays unconfirmed (PARTIAL), never dropped.
  const verdicts = []
  for (const [j, f] of blocks.entries()) {
    if (refuteSlots <= 0) { verdicts.push({ over: true }); continue }
    refuteSlots--
    let v = null
    try { v = await agent(`Target: ${A.url} at sha ${A.sha}. You are a second, independent verifier. Another agent claims this BLOCK:\n${JSON.stringify(f)}\nTry to refute it with a DIFFERENT method from "${f.method}" (a different instrument, width, or the source of truth: design file, rules row, served HTML). Install .claude/tools/measure.js and check harnessOk before any browser read. remeasured=true only if you took your own measurement; refuted=true only if it contradicts the claim.`,
    { label: `refute-${label}-${j}`, phase: 'Refute', schema: REFUTE, agentType: TYPE, effort: 'medium' }) } catch (e) { v = null }
    verdicts.push(v)
  }
  return { task: t, label, r, blocks: blocks.map((f, j) => ({ ...f, lens: t.lens, second: verdicts[j] })) }
}))

phase('Verdict')
const confirmed = [], unconfirmed = [], refuted = [], warnings = [], notMeasured = [], lenses = []
let passes = 0
for (const t of dropped) notMeasured.push({ what: `${t.lens} on ${t.page}`, why: 'not run: the token budget ran out' })
// No design rule read at all (wrong rulesPath, an empty table, rows lost on the way): nothing of the design system was
// measured, so the run cannot PASS (cross-check C-17).
for (const g of unknownGroups) notMeasured.push({ what: `design-system rows ${g}`, why: `args.groups names ${g}, which the rules table has no rule rows for (groups: ${[...knownGroups].join(', ') || 'none'})` })
if (!ruleRows.length) notMeasured.push({ what: 'design-system rows', why: `no rule rows read from ${rulesPath}` })
for (const res of results) {
  if (!res || res.dead) {
    const t = res ? res.task : { lens: 'unknown', page: '' }
    notMeasured.push({ what: `${t.lens} on ${t.page}`, why: 'agent died or was stopped' })
    lenses.push({ lens: t.lens, page: t.page, ran: false })
    continue
  }
  const { task, r } = res
  const instrumentOk = r.harness_ok && r.negative_control.caught
  lenses.push({ lens: task.lens, page: task.page, ran: true, harness_ok: r.harness_ok, negative_control: r.negative_control, coverage: r.coverage })
  notMeasured.push(...r.not_measured.map((n) => ({ what: `${task.lens} on ${task.page}: ${n.what}`, why: n.why })))
  if (instrumentOk) passes += r.passes.length
  else if (r.passes.length) notMeasured.push({ what: `${task.lens} on ${task.page}: ${r.passes.length} passes`, why: r.harness_ok ? 'negative control not caught: instrument unproven' : `harness failed: ${r.harness}` })
  warnings.push(...r.findings.filter((f) => f.severity === 'WARN').map((f) => ({ ...f, lens: task.lens })))
  for (const b of res.blocks) {
    if (b.second && b.second.over) unconfirmed.push({ ...b, why: `not re-measured: over the ${MAX_REFUTERS}-refuter maximum of this run` })
    else if (!b.second) unconfirmed.push({ ...b, why: 'second refuter died' })
    else if (!b.second.remeasured) unconfirmed.push({ ...b, why: `second reader could not re-measure: ${b.second.evidence}` })
    else if (b.second.refuted) refuted.push(b)
    else confirmed.push(b)
  }
}

const verdict = confirmed.length ? 'BLOCK' : (notMeasured.length || unconfirmed.length || passes === 0) ? 'PARTIAL' : 'PASS'
// The rows nobody could measure (unfilled, no Baseline row) are part of the verdict line, never a footnote.
const scopeNote = onlyGroups && verdict === 'PASS' ? ` (scoped to ${onlyGroups.join(', ')}${outOfScope.length ? `; not measured in this run: ${outOfScope.join(', ')}` : ''})` : ''
const verdictLine = `${verdict}${scopeNote}${unfilled.length ? ` · not measurable (unfilled, no baseline): ${unfilled.map((u) => u.id).join(', ')}` : ''}${heldToBaseline.length ? ` · held to Baseline: ${heldToBaseline.map((h) => `${h.id}→${h.via}`).join(', ')}` : ''}`
log(`verify-change ${verdictLine} · ${confirmed.length} confirmed BLOCK, ${unconfirmed.length} unconfirmed, ${refuted.length} refuted, ${notMeasured.length} not measured`)
const verdictText = verdictFileOf(verdictLine.split(' · ')[0], [
  `BLOCK findings: ${confirmed.length ? confirmed.map((b) => `${b.rule} · ${b.page || ''} · ${b.width || ''} · expected ${b.expected} · measured ${b.measured} · ${b.method} · ${b.evidence}`).join(' | ') : 'none'}`,
  `Passes: ${passes}`,
  `Unconfirmed BLOCKs: ${unconfirmed.length ? unconfirmed.map((b) => `${b.rule}: ${b.why}`).join(' | ') : 'none'}`,
  `NOT MEASURED: ${notMeasured.length ? notMeasured.map((n) => `${n.what} · ${n.why}`).join(' | ') : 'none'}`,
  ...(outOfScope.length ? [`OUT OF SCOPE: ${outOfScope.join(', ')}`] : []),
  ...(unfilled.length ? [`NOT MEASURABLE: ${unfilled.map((u) => u.id).join(', ')}`] : []),
  `Detail: ${scratch}/`,
])
const verdictFile = verdict === 'PASS' ? await writeVerdict(verdictText, 1 + tasks.length + (refuteMax - refuteSlots)) : verdictText
return {
  verdict, verdict_line: verdictLine, verdict_file: verdictFile, url: A.url, sha: A.sha, date: A.date || null, served_sha_evidence: pin.served_sha_evidence,
  widths, locales, pages, confirmed_blocks: confirmed, unconfirmed_blocks: unconfirmed, refuted, warnings,
  passes, not_measured: notMeasured, unfilled_rows: unfilled, scoped: !!onlyGroups, out_of_scope: outOfScope.map((g) => `design-system rows ${g}`),
  baseline: { held: heldToBaseline, superseded: superseded.map((b) => b.id), applied: activeBase.map((b) => b.id) }, lenses, scratch,
}
