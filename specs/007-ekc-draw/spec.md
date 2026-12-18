# 007: EKC-aligned pool-to-knockout draw

**Bead:** bc-draw
**Status:** Phase 0. This document is the definition of record for rules R1-R9 and
pinned defaults D1-D8. Once agreed, divergence found later is fixed in **code**,
never by quietly rewriting this spec. Phases 1-5 are checked against it.

**Source of truth:** the DESCRIPTION section of bead `bc-draw`. Where the bead's
append-only NOTES disagree with its description, the description wins (several notes
are explicitly superseded by the 2026-08-09 plan review).

## Problem

A mixed competition (pools then knockout) draws its bracket by flattening the pool
finishers into one list and halving it recursively:

1. `GenerateFinals` emits `poolWinners` passes over the pool list; on pass `r`, pool
   `p` contributes the finisher of rank `(p + r) % poolWinners`. Adjacent slots
   therefore hold **adjacent pools**.
2. `CreateBalancedTree` splits that flat list at the midpoint, recursively.
3. `treeAdjustment` then repairs placement with a **two-node local swap** inside each
   two-level subtree, so that a "-1st" sits above a "-2nd".

`AssignPoolsToCourts` allocates pools to courts in contiguous blocks. Combining that
with step 1 gives four concrete divergences from the reference format:

- **Round-1 pairings are within-court at 2 qualifiers.** Adjacent pools share a
  shiaijo, so our 2-qualifier draw pairs two pools of the same court in round 1, where
  the reference crosses every 2nd place to a partner court.
- **No shiaijo is a contiguous region.** Every court's qualifiers are split across both
  halves of the draw. Measured: 4 pools x 2 qualifiers on 2 courts produces
  `[A-1st B-2nd C-1st D-2nd | B-1st A-2nd D-1st C-2nd]` with pools A,B on court 1 and
  C,D on court 2. Tree page 1 is titled "Shiaijo A" and its roster overlay lists pools
  A and B, but the bracket printed on that page contains C-1st and D-2nd. The page
  title is already wrong today; no page **can** be right until regions exist.
- **Byes fall wherever the recursive halving leaves an odd leaf.** Pool size is never
  considered, and seeding is not consulted. For 7 pools x 2 qualifiers we bye pools A
  and B; the reference byes pools 3 and 7. At 3+ qualifiers the local swap breaks down
  entirely: measured across 2-12 pools, byes land on 2nd and 3rd places while pool
  WINNERS play a round-1 match (at 2, 6, 7, 8, 9, 11 and 12 pools), and a pool's own
  qualifiers can meet as early as round 2.
- **Tree pages do not map onto shiaijo.** `TreePageLayout` only ever returns a power of
  two, and `SubdivideTree` cannot represent a non-power-of-two page count at all: asked
  for 3 pages on a 12-leaf tree it returns `[left half, right half, WHOLE TREE]`, so
  page 3 duplicates every match on pages 1 and 2. Asked for 5 it returns four quarters
  plus the whole tree; for 6, `[Q1, Q2, top half, Q3, Q4, bottom half]`. This path is
  unreachable today only because `TreePageLayout` never asks for a non-power-of-two.

The bracket **shapes** we produce are correct single-elimination brackets. What is
wrong is the pool-to-slot mapping, the bye allocation, and the page-to-shiaijo
correspondence. R3, R4, R6 and R8 are violated today (R5 additionally at 3+
qualifiers); R9 is unenforced.

## Sources

Primary documents. Everything in this spec that is called "the sheet" or "the reference
draw" is decoded from these; anything not traceable to one of them is an operator
decision or an extrapolation, and says so where it appears.

| What | Link |
| --- | --- |
| 34th EKC 2026 (Podgorica) draw sheets, all 7 events | <https://ekc2026.me/wp-content/uploads/2026/05/34ekc2026_podgorica-drawings.pdf> |
| 33rd EKC 2025 draw sheets | <https://www.ekf-eu.com/documents/33EKC2025-DRAWINGS.pdf> |
| 33rd EKC 2025 final placings (the 2026 seeding input) | <https://www.kendo-fik.org/tournament/8473> |
| EKF championship history (all editions' placings; the 2025 seeding input) | <https://www.ekf-eu.com/downloads/ec_history%20-%20kendo.pdf> |
| 19WKC 2024 (Milan) draw sheets, all 4 events | <http://www.kendo-fik.org/wp-content/uploads/2024/05/19WKC-draw-results-20240515.pdf> |
| 17WKC 2018 (Incheon) draw sheets | <https://kendo-fik.org/news/2085> |
| 19WKC 2024 results | <https://wkc2024.com/match-results/> |
| 17WKC 2018 results | <https://kendojidai.com/2018/09/18/result-of-wkc17/> |
| 16WKC 2015 results (the 17WKC seeding input) | <http://www.kendo-fik.org/wkc/16wkc> |

The 2026 PDF is SCANNED -- it carries no text layer, so `pdftotext` returns nothing.
Render it to images (`pdftoppm -r 200 -png`) and read the pages. Layout: 14 pages, one
pools page then one draw page for each of the 7 events, in the order Junior Individual
Female, Junior Individual Male, Junior Team, Ladies Individual, Ladies Team, Men
Individual, Men Team. On a pools page the SEEDED pool is the row highlighted in blue; on
a draw page red/white is the aka/shiro side assignment and carries no seeding meaning.

**Seeding is the previous year's medallists.** Verified across all seven 2026 events
against the 2025 placings: every seeded pool holds a 2025 medallist and every 2025
medallist who entered is seeded (the one absence is Junior Individual Female's 2nd
place, who did not return). Each seeded pool is also its shiaijo's FIRST pool, which is
the structural reason R6 criteria 1 and 3 agree on all real data -- see R6(b).

## Reference draws (34th EKC 2026, Podgorica)

All seven official draw sheets have been decoded: the three Junior events first, and the
four senior events on 2026-08-18. All seven run on **4 courts**, so none of them settles
a non-power-of-two court count; see the pinned defaults for that.

| Event | Pools | Qualifiers | Blocks | Reproduced? |
| --- | --- | --- | --- | --- |
| Junior Individual Female | 7 | 1 | 2,1,2,2 | yes |
| Junior Individual Male | 18 | 1 | 5,5,4,4 | yes |
| Junior Team | 7 | 2 | 4,3,4,3 | yes |
| Ladies Team | 8 | 2 | 4,4,4,4 | yes |
| Ladies Individual | 34 | **per-pool** | 10,8,8,10 | yes (per-pool, bc-qual LP-3a, 2026-08-19) |
| Men Team | 12 | 2 | 6,6,6,6 | yes (R6(c) template, fixed 2026-08-18) |
| Men Individual | 45 | **per-pool** | 13,11,11,12 (order decoded 2026-08-19) | yes (per-pool, bc-qual LP-3a) |

*Resolved 2026-08-19 (bead bc-qual, Phase 0 decode + LP-3a):* both former gaps closed.

- **Per-pool qualifier counts**: the two large individual events send **2** qualifiers
  from a 4-person pool and **1** from a 3-person pool (Ladies 34 pools -> 36 occupants;
  Men 45 -> 47), a rule witnessed in BOTH years (the 2025 juniors had 4-person pools
  sending 2nds; the 2025 seniors, uniform pools of 3, sent zero 2nds).
  `BuildKnockoutDrawPerPool`/`BuildKnockoutDrawPerPoolFromAssignment`
  (`internal/helper/draw_perpool.go`) express this; `BuildKnockoutDraw` keeps its
  single-`poolWinners` signature untouched. Pinned by
  `TestEKCIndividualEventsUsePerPoolQualifierCounts` (both halves: the uniform builder
  cannot reach the sheet counts, the per-pool builder does) and bout-for-bout by
  `draw_ekc_2026_individual_test.go`.
- **Where the crossing 2nds go** (formerly "undecided, deliberately not guessed"): the
  full decode found SEVEN crossings, not two. Six agree on the SAME-HALF NEIGHBOUR
  (B->A, C->D: both 2026 events x2, plus 2025 Junior Ind. Male x2), unlike the TEAM
  events' partner map (A<->C, B<->D); the seventh (2025 Junior Ind. Female, a
  degenerate 6-occupant draw, went B->D) is ignored by operator ruling: the rule is
  uniform at every draw size, no small-draw special case. Implemented as
  `crossNeighbourCourt` (court^1); the A->B / D->C direction is the unwitnessed
  symmetric involution, labelled an extrapolation (oversized pools always sit
  mid-list, so no sheet ever shows an outer-court source). A crossed 2nd takes a
  round-1 FIGHTING slot while there is one; any left over start in round 2 (D4,
  `seatCrossed`).

Two recorded residues: the 2026 Ladies sheet allocates pools 9/8/8/9 where
`AssignPoolsToCourts` front-loads 9/9/8/8, so replaying that exact sheet feeds the
allocation explicitly (`BuildKnockoutDrawPerPoolFromAssignment`); and one aka/shiro
cell (2026 Men F9) is deliberately flipped against the page because the 2025 and 2026
sheets are mutually inconsistent at that position (see the fixture comment).

Round-1 pairings and byes below are transcribed exactly as recorded in the bead. They
are the observed sheet layout, not a derivation. The Junior Individual Male table was
corrected on 2026-09-25 against the PDF itself (page 4): the bead had put a five-pool
court's second pair in the first column.

### A. Junior Individual Male

18 pools, **1 qualifier** per pool. Courts: **A**(1-5) **B**(6-10) **C**(11-14)
**D**(15-18).

| Region | Home pools | First bouts |
|---|---|---|
| Court A | 1, 2, 3, 4, 5 | P2 v P3 in the first column; **P1 byes** to meet its winner, level with P4 v P5 |
| Court B | 6, 7, 8, 9, 10 | P7 v P8 in the first column; **P6 byes** to meet its winner, level with P9 v P10 |
| Court C | 11, 12, 13, 14 | P11 v P12, P13 v P14 (second column) |
| Court D | 15, 16, 17, 18 | P15 v P16, P17 v P18 (second column) |

The sheet's first column holds only P2 v P3 and P7 v P8. Every other first bout,
courts C and D included, is printed one column later, the column before each court's
final.

**Demonstrates:**

- **R3 (court blocks).** Each shiaijo's pools occupy exactly one contiguous region.
- **R4 at 1 qualifier: nothing crosses.** Every round-1 match is between two pools of
  the SAME court (P2 v P3 are both court A). This is the case that refutes any blanket
  "round-1 opponents must come from different courts" rule: cross-court pairing is
  carried by the **crossing qualifiers** (2nds and 3rds), not by round-1 adjacency.
- **R6 (byes are region-local and are a structural consequence).** Courts A and B hold
  5 pools each (odd) and each grants exactly one round-1 bye; courts C and D hold 4
  each and grant none. No pool of court C or D receives a bye whatever its precedence.
- **The region-depth asymmetry is real even at 4 courts.** A 5-pool region needs three
  rounds to produce a court champion; a 4-pool region needs two. The A/B half is one
  round deeper than the C/D half.

### B. Junior Individual Female

7 pools, **1 qualifier** per pool. Courts: **A**(1,2) **B**(3) **C**(4,5) **D**(6,7).
Seeds marked on pools **1, 3 and 4** (three seeds, not four).

- **F1:** P1 v P2 (court A); the winner meets P3 in F4.
- **P3** (court B, its court's ONLY pool, seeded) **byes** to F4.
- **F2:** P4 v P5 (court C); **F3:** P6 v P7 (court D); the winners meet in F5.
- F4 and F5 are the semifinals; their winners contest the final.

Halves: {A, B} and {C, D}. Half 1 holds 3 entrants, half 2 holds 4.

**Demonstrates:**

- **The only reference with unequal pools per court** (2/1/2/2).
- **The region-depth default (D2).** Court B has the fewest pools (1) and got the
  shallowest region: its occupant reaches the half-final having played nothing, while
  court A's occupant plays one match first.
- **R6 criterion 1 (seeded pools first).** The one structural bye in the A/B half went
  to court B's seeded pool.
- Seeds on pools 1, 3, 4 sit on courts A, B, C respectively: **one seeded pool per
  court**, consistent with R2, though with only three seeds this draw does not pin the
  4-seeds-on-4-courts case.

### C. Junior Team

7 pools, **2 qualifiers** per pool. Courts: **A**(1,2) **B**(3,4) **C**(5,6) **D**(7).

| Region | Round-1 | Occupants |
|---|---|---|
| Q1 (court A) | P1#1 v P5#2, P2#1 v P6#2 | 4 |
| Q2 (court B) | **P3#1 byes**, P4#1 v P7#2 | 3 |
| Q3 (court C) | P5#1 v P1#2, P6#1 v P2#2 | 4 |
| Q4 (court D) | **P7#1 byes**, P3#2 v P4#2 | 3 |

**Demonstrates:**

- **R4 (crossing) at 2 qualifiers.** Every **1st** stays in its own court's region;
  every **2nd** crosses to the **partner** court. Partners here are **A-C** and
  **B-D**: court A's pools 1,2 send their 2nds to Q3, court C's pools 5,6 send theirs
  to Q1; court B's pools 3,4 send theirs to Q4, court D's pool 7 sends its 2nd to Q2.
- **R5 (separation) at 2 qualifiers.** Halves are (Q1,Q2) and (Q3,Q4), so partner
  courts sit in **opposite halves** and a pool's 1st and 2nd can only meet in the
  final. Verify on P1: P1#1 in Q1 (half 1), P1#2 in Q3 (half 2).
- **Structure beats preference (R4, last clause).** Court D has one home pool, so Q4 is
  short of home 1sts and must be filled by crossed-in occupants. Two of them come from
  the same source court and meet each other in round 1: **P3#2 v P4#2**, two court-B
  seconds. The construction does not avoid this; it accepts it.
- **R6 (byes) with seeded pools.** The two 3-occupant regions each carry one round-1
  bye, and both went to a **home 1st of a seeded pool**: P3#1 and P7#1. The seeded
  pools' winners were forced into the two odd regions by the court allocation.

### What the three references pin together

| Property | Male | Female | Team |
|---|---|---|---|
| Court region is contiguous (R3) | yes | yes | yes |
| Nothing crosses at 1 qualifier (R4) | yes | yes | n/a |
| 2nds cross to the partner court (R4) | n/a | n/a | yes |
| Partner courts in opposite halves (R5) | n/a | n/a | yes |
| Byes region-local, only where structural (R6/R7) | yes | yes | yes |
| Bye to a seeded pool's 1st (R6-1) | not shown | yes | yes |
| Shallow region to the fewest-pools court (D2) | n/a | yes | n/a |
| Unequal pools per court | no | yes | yes |
| 3 qualifiers (R4c, D3) | never | never | never |

Round-1 byes per region across all three references: court occupancy 1 -> 1 bye,
2 -> 0, 3 -> 1, 4 -> 0, 5 -> 1. All five fit an even split, and the larger blocks decoded
later settle it.

## Rules

Normative keywords are MUST / MUST NOT / SHOULD in the RFC sense. "Region" means the
contiguous subtree of the knockout bracket that belongs to one shiaijo (R3).
"Occupant" means a qualifier placed in a region, whether it is a home 1st or crossed in
under R4.

### R1 Seeds

The operator MUST choose both the seeded competitors/teams and their **order**. The tool
MUST NOT derive seeds from previous results, and MUST NOT accept tied ranks: the
existing distinct-rank seed model is sufficient and both
`domain.ValidateSeedAssignments` and `helper.ApplySeeds` already reject duplicates.

**How many seeds is the operator's choice: any count from zero upwards.** Ranks are
contiguous from 1, so a set is 1..N for whatever N the operator set, and N is neither
fixed at 4 nor capped there. Four is only the count at which **D6**'s half-and-quarter
placement becomes fully determined, and the reference draws include a **three**-seed
one; it is not a minimum, a maximum or a default. R2 and D6 apply to whichever ranks
exist, in rank order.

**The number of seeds MUST NOT change the shape of the draw** (operator ruling,
2026-08-11). Seeds decide only WHICH competitor occupies a slot: they choose the pool a
competitor is drawn into (`PoolSeeding`) and they order R6's claim on a block's bye. A
draw with no seeds at all MUST therefore satisfy R3 to R7 exactly as a seeded one does,
and a draw with 8 seeds MUST have the same shape as the same competition with none.

The shape is a function of exactly three things:

    shape = f(pool count, qualifiers per pool, shiaijo count)

and of nothing else. Not the seeds, and **not the pool sizes** either: sizes feed R6
criterion 2, the oversized-pool bye (**D1**), which likewise chooses who receives a bye
rather than how many byes there are or where they fall. Not, of course, the results,
which do not exist yet.

*Why this is worth stating as a rule.* Everything in that function is known the moment
the pools are formed, so the bracket can be drawn, printed and handed out then, and
nothing that happens afterwards can reshape it. An operator who has posted a bracket
must never see its structure move because a seed was added, a late entry changed a pool
size, or a pool finished. Only names appear.

`TestSeedCountDoesNotChangeDrawShape`, `TestPoolSizesDoNotChangeDrawShape` and
`TestStructuralRulesHoldAtEverySeedCount` measure the three claims.

*Rationale:* seeding is a competitive-protection decision that belongs to the
organising committee, not to a heuristic over data the tool does not hold.

### R2 Seed placement

Seeded pools MUST be distinct, and their qualifiers MUST be spread as widely as the
configuration allows. The **normative statement of the rule is D6**, which is a single
constraint covering every court count; the per-court-count bullets below are worked
examples derived from it, not independent rules:

- **4 or more courts:** one seeded pool per court, each in a different quarter of the
  draw.
- **2 courts:** two seeded pools per court. Seeds **1 and 3** share one half, seeds
  **2 and 4** share the other, each in its own quarter, so the semifinals are **1 v 3**
  and **2 v 4** when the seeds hold (operator decision, 2026-08-09).
- **1 court:** the seeds go in different quarters of the single region.
- **Fewer than 4 pools:** the effective seed count is capped at the pool count, and the
  surplus seed ranks are ignored **with a warning**. It MUST NOT be an error.

Fewer than 4 seeds, **including none at all**, is a normal configuration, not a
degenerate one. The rule applies to whichever ranks are present, in rank order; with
zero seeds it is vacuous and placement falls through to R4 and R6 alone. When the
configuration cannot satisfy every constraint at once, D7 gives the order in which they
give way.

*Reference:* the Female draw places its **three** seeds on three different courts
(A, B, C) and gives one of them the half's only bye. It is a 3-seed draw, so it
corroborates "distinct courts, distinct quarters"; the rank-to-court mapping is pinned
by D6's rank-matching evidence table.

### R3 Court blocks

Each shiaijo's pools MUST occupy exactly ONE contiguous region of the draw, and that
region MUST **be a subtree** of the bracket, not merely a contiguous span of leaves.

*Rationale:* a tree page must be a genuine subtree to print as a bracket (R8). A flat
leaf list halved recursively cannot guarantee a court's region is a subtree for
arbitrary court counts, which is why Phase 4 builds the tree **court-first**: one
subtree per shiaijo over that court's occupants, then combine the court subtrees into
the full bracket. R3 then holds by construction rather than by arithmetic coincidence.

*Reference:* all three draws. Each court block is one region in every one of them.

### R4 Crossing

Courts MUST form **partner pairs** that sit half the bracket apart: A-C and B-D on four
courts, each other on two. Within a pool:

- **(a)** The 1st place MUST stay in its own court's region.
- **(b)** The 2nd place MUST cross to the **partner** court's region.
- **(c)** The 3rd place MUST cross to the **other court pair's** regions, landing in a
  different quarter from both the pool's 1st and its 2nd. At fewer than 4 courts this
  degrades to "a different quarter than both", balancing region sizes. EKC never shows
  3 qualifiers, so this is our extrapolation (operator decision, 2026-08-09); the exact
  placement is pinned in **D3** below, and **D5** continues the same rotation for 4th
  and further qualifiers.
- **(d)** At **1 qualifier** per pool nothing crosses and round-1 matches are
  within-court, exactly as both EKC individual draws show. Because nothing crosses,
  **(e) does not apply**: each shiaijo's region is a single block and **R6** picks its
  bye from the whole region, which is what the male draw prints (court A ran 5 pools as
  one ladder and its first, seeded pool byed).
- **(e)** Below four courts the competition **emulates the structure** rather than
  special-casing it: the pool set is subdivided into **half-blocks that act as partner
  courts**, 1sts staying in their block's half, 2nds crossing to the other (operator
  decision, 2026-08-09). The subdivision repeats towards **four blocks**, so the block
  tree is as far as possible the same object whatever the shiaijo count and the count
  merely selects which level of it is the printable region.

  Two limits stop it.

  **The occupant limit.** Subdivision continues only while every block would still
  average **at least two occupants**. A block left holding ONE occupant byes that
  occupant unconditionally: there is nobody to compare against, so **R6**'s precedence
  never runs and the free round goes to whoever the partition happened to strand. At the
  SHIAIJO level that is legitimate, because it is the operator's own court allocation
  (the Junior Individual Female draw is exactly it), but a block below that level is the
  tool's invention and may not manufacture a bye. Two measured failures fix the limit:
  5 pools at 1 qualifier put A-1st and B-1st in one block and C-1st, D-1st and E-1st
  alone in three, so C-1st byed for being alone while pool A held seed 1; and 3 pools at
  2 qualifiers isolated pool B's winner in one block and its runner-up in another,
  byeing BOTH while two other pool winners played.

  This limit reads the **qualifier** count, not the pool count. It was first written as
  "a block must own at least one pool", which is both too strict (3 pools sending 4
  qualifiers each supply 12 occupants, ample for four blocks) and too loose (5 pools at
  1 qualifier own a pool each and still strand three winners). A block does not own
  pools; it holds qualifiers, and from 2 qualifiers up there are more of the latter
  (operator ruling, 2026-08-10).

  **The nesting limit.** The subdivision is derived by **repeatedly halving** the pool
  list rather than dividing it in one go, because the pool-to-court allocation
  front-loads its remainder and a direct 4-way split of 10 pools (3/3/2/2) does not nest
  inside the 2-way split those same pools get on two courts (5/5).

  See **D8** for where the "identical shape" invariant fails.
- **(f) Structure beats preference.** A region short of home 1sts MAY host crossed-in
  qualifiers meeting each other. This is not a defect to be avoided.

*Reference:* the Team draw for (a), (b) and (f) (Q4 = P3#2 v P4#2); both individual
draws for (d).

### R5 Separation

A pool's qualifiers MUST be separated maximally.

- **At 2 qualifiers:** opposite halves, so they can only meet in the final. This is
  **guaranteed** by R4 plus the partner-courts-in-opposite-halves property, not merely
  attempted.
- **At 3 or more qualifiers:** two of them necessarily share a half (pigeonhole), so
  the rule becomes: **no two qualifiers of one pool in the same quarter**, and the
  earliest possible same-pool reunion pushed as late as the structure allows.
- **Beyond one qualifier per quarter:** the no-two-in-a-quarter guarantee is itself
  pigeonhole-limited. A draw has four quarters, so at **5 or more** qualifiers per pool
  two of them must share one and R5 degrades to the reunion clause alone. **D5** states
  the placement rotation and where the guarantee stops.

**How the guarantee is obtained.** It is **structural**, and it is obtained UPSTREAM of
placement, in the block partition rather than in the layout of any region. The pool set
is subdivided towards **four blocks** (**R4(e)**), so the four quarters of the draw are
whole blocks; **R4** then sends a pool's 1st, 2nd, 3rd and 4th to four different blocks,
and a block holds at most one qualifier of any pool. Nothing is repaired afterwards: the
rule is a property of where the qualifiers were routed, not of how a region's occupants
were ordered once they arrived.

Two constructions that tried to obtain it downstream were removed. Ordering a region's
occupants by rank group left 118 of a 462-instance sweep clashing, because the boundary
between the rank groups is not the quarter boundary. Dealing an already-built region's
occupants into two blocks under a constraint search left 22, because below four shiaijo
there were only two blocks and the quarter boundary fell INSIDE one of them. Both are
the fix-up-pass mistake **D4** already warns about; the fix belongs in the partition.

**The guarantee is now met everywhere the rule claims anything.** The swept range is 3
and 4 qualifiers over 2 to 12 pools on 1, 2 and 4 shiaijo, 462 pool-instances, and the
residual is **zero**. It reached zero in two steps. Subdividing the pool set took it
from 22 to 6. Capping that subdivision by the **occupant** count rather than the pool
count (**R4(e)**) took the last 6, which were all one shape: 3 pools at 4 qualifiers,
where the pool-count cap refused to make four blocks even though 12 qualifiers can fill
them three apiece. The spec previously carried a carve-out legitimising those 6. The
carve-out was an artefact of counting pools instead of qualifiers and has been deleted
rather than restated.

**Where R5 still loses, it loses to itself.** At 5 or more qualifiers per pool the
pigeonhole runs out (four quarters) and only the reunion clause survives; see **D5**. And
at **2 pools with 3 qualifiers** each block necessarily holds two qualifiers of one pool,
so separating them in round 1 costs a bye: **R6** states outright that precedence is a
preference and R3/R4/R5 win, so the bye passes to the better of the two clashing
qualifiers rather than to the block's pool winner. That is the only place a bye outranks
its R6 order, and it is bounded to that one shape.

*Reference:* the Team draw, P1#1 in Q1 against P1#2 in Q3.

### R6 Byes

Bye slots are **BLOCK-LOCAL** (the shiaijo region wherever the region is not subdivided,
and one of its two or four blocks where it is; see **R4(e)** and **D4**). Each structural bye belongs to the block
that owns the slot and MUST be granted to one of **that block's actual occupants**,
including qualifiers that crossed in under R4. The 3rd-place routing therefore shifts
which ladder a qualifier competes in, and its bye eligibility with it (operator
requirement, 2026-08-09: R6 is occupant-based, not pool-based).

A block need NOT own a pool. It may hold only qualifiers that crossed in, in which case
its bye goes to the best of those under **R7**'s ladder; **R4(f)** blesses the shape and
the Junior Team draw prints it. What a block must have is **someone to choose between**:
**R4(e)**'s occupant limit stops the subdivision before a block is left holding one
occupant, because such a block byes it whatever this precedence says.

Within a block, precedence for each structural bye slot:

1. **Home 1st places of seeded pools**, in operator seed order (1, 2, 3, 4).
2. **Home 1st places of oversized pools** (pools whose qualifier plays more pool
   matches than the lightest pool's qualifier; see **D1** for the exact metric), in
   descending load, ties by pool order.
3. **Remaining home 1st places**, in pool order. Pool order is also the printed order:
   the block is laid in it, and the even split (**D4**) says which of those places are
   short. So in a block of 17 the 14th and 15th pools meet in round 1 while the 16th
   and 17th do not. Only criteria 1 and 2 move a winner to another WINNER's shorter
   path. A short path the layout gives a crossed-in finisher goes to the first winner in
   this list who fights round 1, who then stands out of pool order: with 30 pools, two
   qualifiers each and two shiaijo, pool J's winner takes the place pool AD's 2nd would
   have had, last in its block.
4. **Crossed-in 2nd places**, ranked by their own pool's precedence (seed, then size,
   then pool order); then **crossed-in 3rd places** likewise, then any further
   crossed-in ranks in rank order.

Precedence is a **preference, not a guarantee**: R3, R4 and R5 win. A block with no
structural bye MUST grant none regardless of precedence. **How many byes a block has is
D4**; this list only decides who gets them.

One guarantee does hold, at every size and in every mode except the one case **D7** names
(*Oversized send +1* on one shiaijo, 7 pools of which 6 are oversized, and exactly 3
seeds): **a seeded pool's winner never needs more wins than an unseeded pool's winner in
the same block** (operator ruling, 2026-12-16; `grantShorterPaths`, pinned by
`TestStandardDrawIsEven` and `TestOversizedDrawIsEven`).

*Rationale for criterion 2:* in a round-robin pool of n every competitor fights n-1
matches, so a 4-pool winner reaches the knockout on 3 matches against a 3-pool winner's
2. A knockout bye evens both the total match count and the rest interval. This is
**fatigue compensation**, which is why it ranks BELOW seeding (**competitive
protection**) rather than above it.

*Reference:* the Male draw is the criterion-3/structural case (courts A and B, 5 pools
each, one bye each to P1 and P6; courts C and D, 4 pools each, none). The Female and
Team draws are CONSISTENT with criterion 1 (their byes did land on seeded pools'
winners) but do not witness it -- see R6(b).

#### R6(a) Two layers: structure decides WHERE, precedence decides WHO

Bye placement is the composition of two independent rules, in this order, and reading
either one alone produces a wrong model of the draw:

| Layer | Question | Owner | Rule |
| --- | --- | --- | --- |
| 1 | Which blocks carry a bye at all? | occupant count, plus **D2** for the shallow region | a block of `q` occupants owes `NextPow2(q) - q` empty slots (**R7**), split evenly over its halves (**D4**); the shallow slot goes to the court with the fewest pools |
| 2 | Which occupant of such a block takes it? | **R6** | seeded pools' home 1sts, then oversized, then pool order, then crossed-in ranks |

Layer 1 is pure structure: it counts occupants and balances the match load across
shiaijo. It knows nothing about seeding. Layer 2 never creates a bye, it only allocates
one that layer 1 has already produced.

`NextPow2(q) - q` counts the occupants on a **short path**: they need one win fewer than
the rest. A short path prints in one of two ways. Either the occupant meets a round-1
winner (a named bye), or two of them meet each other in round 2 (a late pair, the
P4 v P5 of the Junior Individual Male). The empty slots are one per short occupant in
both cases, so the count does not depend on which way they print. See **D4**.

**Corroboration across all three reference draws.** Every bye on the 34th EKC sheets is
explained by the two layers together, and none needs a third rule:

| Draw | Region | Occupants | Bye | Taken by | Layer 1 says | Layer 2 says |
| --- | --- | --- | --- | --- | --- | --- |
| Female | A, C, D | 2 pools each | no | n/a | full (2 or 4), no bye | not consulted |
| Female | B | 1 pool | yes | P3 | D2: fewest pools → shallow | only occupant |
| Male | A | 5 pools | yes | P1 | 3 + 2 → one named bye, one late pair | first pool |
| Male | B | 5 pools | yes | P6 | 3 + 2 → one named bye, one late pair | first pool |
| Male | C, D | 4 pools each | no | n/a | full (2 or 4), no bye | not consulted |
| Team | A, C | 4 occupants | no | n/a | full (2 or 4), no bye | not consulted |
| Team | B | 3 occupants | yes | P3 1st | short → one bye | first home 1st |
| Team | D | 3 occupants | yes | P7 1st | short → one bye | only home 1st |

Layer 1 accounts for every "no" row on its own, and no seeding assignment can turn one
into a "yes" -- which is the whole content of this section. Note that the layer-2 column
never needs to invoke seeding: that is **R6(b)**, and it is a limitation of the reference
data rather than of the rule.

**Do NOT try to make the seeds bye.** "The top seeds get the byes" is an OUTCOME of the
two layers on most fields, not an independent requirement, and treating it as one leads
directly to two changes that are both wrong:

- Moving seed placement (**R2**) so seeds land in the blocks that happen to be short.
  Seed placement answers a different question (separation, **R5**) and rearranging it to
  chase byes breaks the reference allocations.
- Resizing pools (**D1**) so a seeded pool's block comes out short of a power of two. Pool sizing follows
  from the entry count; bending it to manufacture a bye inverts layer 1's purpose, which
  is to EVEN the match load, not to hand an advantage to a chosen competitor.

When a seeded pool's winner does not bye, the correct reading is that layer 1 left that
block full. Nothing is violated.

**Rank class outranks seeding within layer 2.** Criterion 4 sits below criteria 1-3
wholesale, so an unseeded pool's home 1st byes ahead of a *seeded* pool's crossed-in
2nd. A pool winner outranks a runner-up whatever the runner-up's pool was seeded. The
Team draw prints this: P7's 1st byes in court D while P3's 2nd, which crossed in from a
seeded pool, does not.

#### R6(b) Criterion 1 is an operator requirement, NOT a decoded one

**No reference draw discriminates criterion 1 from criterion 3.** In every one of the
three sheets the seeded pool is also the lowest-numbered pool in its block, so "seeds
first" and "pool order" predict the same bye and the data cannot separate them.
Rebuilding all three reference draws with every seed STRIPPED reproduces their byes
exactly (pinned by `TestEKCReferenceByesSurviveSeedStripping`):

| Draw | Block | Bye | Why it does not discriminate |
| --- | --- | --- | --- |
| Female | B | P3 | the block's ONLY occupant; forced whatever the precedence says |
| Male | A, B | P1, P6 | each is its block's first pool, so criteria 1 and 3 agree |
| Team | B | P3 1st | seeded AND first in pool order among the block's home 1sts |
| Team | D | P7 1st | the block's only home 1st; decided by rank class, not by seeding |

The 2025 sheets extend the coincidence rather than breaking it: the 33rd EKC Men Team
seeds (blue rows) are pools 1, 4, 7 and 10 -- POL, FRA, BEL, ESP -- again each the first
pool of its shiaijo, so criteria 1 and 3 agree there too. (What 2025 DOES discriminate
is the crossed-bye direction, and it goes AGAINST seeding -- see R6(c).)

So criterion 1 rests on the operator requirement of 2026-08-09 (competitive protection:
a seeded competitor should not have to fight an extra round to reach the same point of
the draw), and is corroborated by nothing on the sheets. That is a sound basis for the
rule -- it is the same basis as R1 and R2 -- but it MUST NOT be presented as decoded
from the reference data, and a future decoder must not "confirm" it by pointing at these
draws. What the sheets do pin hard is layer 1: which blocks carry a bye at all.

**The coincidence is not confined to the reference data.** `PoolSeeding` places each
block's top seed in that block's FIRST pool, so criteria 1 and 3 agree on the natural
output of the pipeline too. A test that seeds through `CreatePools` and then checks the
bye landed on the top seed's pool therefore passes whether or not criterion 1 exists.
Confirmed by fault injection: with criterion 1 deleted from `byePrecedenceLess`, the
whole `helper` suite still passes except three cases, and neither
`TestByeGoesToTheHighestPrecedenceOccupantSweep` nor
`TestSixPoolsOneQualifierByesTheTopSeeds` is among them despite both being named for it.

Criterion 1 is therefore witnessed ONLY where the seed-to-pool mapping is set against
pool order: `TestSeededPoolWinnerTakesTheBlockBye` (a hand-built block),
`TestByePrecedenceSeedBeatsPoolOrder` and the seeded rows of
`TestByePlacementLayer2AllocatesOnlyWithinAByeBearingBlock`. When changing R6, run the
injection rather than trusting a green suite: most of the bye coverage is insensitive to
this criterion by construction.

#### R6(c) The block template (defect found and FIXED 2026-08-18)

**Status: implemented; both Men Team sheets reproduce bout-for-bout, sides included.**
The defect was found 2026-08-18 by decoding the senior events; the layout rule was
recovered from ALL EIGHT Men Team blocks across 2025 and 2026 plus both years' seeding
highlights, and implemented the same day (`templateSlots` in helper/draw.go, orientation
from `drawPlan.mirroredBlock`). The defect was not parity-scoped ("even blocks") as an
earlier revision said: a 5-occupant block at 2 qualifiers was wrong too, differently.
Acceptance is `TestEKCMenTeamByes` (2026) and `TestEKC2025MenTeamByes` (2025), formerly
skipped, now green; fault injection confirms exactly those two fail with the template
disabled and only B/D fail with the mirror disabled.

**The template.** At two qualifiers, a block of up to six occupants is TWO sub-blocks,
each headed by a home 1st who byes into the sub-block final:

```
first court of a half:   [h1 BYE | c1 v c2]   [h2 BYE | h3 v c3]
second court of a half:  [h1 BYE | c1 v h2]   [h3 BYE | c2 v c3]
```

h = home 1sts, c = the partner court's 2nds, each in R6's order (seed, then pool size,
then pool order). The second court's template is the first's mirror, and its mixed pair
also swaps aka/shiro (the crossed 2nd takes the top box). Verified bout-for-bout: all
four 2026 blocks and 2025 courts A and C (blocks of 6).

**Vacancies (5-occupant blocks), verified on 2025 courts B and D.** A missing occupant
vacates a PLAYING slot -- bye-head slots are always filled -- and its would-be opponent
byes, so a 5-occupant block prints THREE named byes and ONE round-1 match:

| | homes | crossed | slots | byes | match |
| --- | --- | --- | --- | --- | --- |
| B | 4,5,6 | 10,11 | `[H4,"",C10,H5] [H6,"",C11,""]` | P4#1, P6#1, **P11#2** | P10#2 v P5#1 |
| D | 10,11 | 4,5,6 | `[H10,"",C6,""] [H11,"",C5,C4]` | P10#1, **P6#2**, P11#1 | P5#2 v P4#2 |

On B the short rank is crossed, so the last crossed playing slot (c3) empties; on D it
is homes, so the home playing slot (h2) empties and both home 1sts take the bye heads.

**The crossed bye goes to the WEAKEST crossed.** Both vacancy byes above landed on the
lowest-precedence crossed and both passed over a SEEDED pool's 2nd (B: P11#2 over
P10#2, Spain seeded; D: P6#2 over P4#2, France seeded -- highlights confirmed on the
pools pages). R6-4's forward ranking ("crossed ranked by their own pool's precedence")
is therefore CONTRADICTED for bye allocation, on two independent cells. Whether R7's
degradation ladder ranks forward or backward when byes MUST flow to crossed remains
open -- no sheet shows that case. One residue rests on a single cell: after a crossed
bye is granted, 2025 D fills its remaining playing pair weakest-first (P5#2 above
P4#2). Cosmetic (aka/shiro of one all-crossed pair), pinned in the test, low
confidence.

With those rules, 8/8 blocks reproduce exactly (structure, byes, sides). The named-bye
count is NextPow2(q)-q -- at 2+ qualifiers every empty slot pairs with a real occupant
as a named bye, while at 1 qualifier empties pack into phantom pairs (Junior Individual
Male court A, q=5: ONE named bye). R7's slot arithmetic is unchanged either way.

**Withdrawn claims** (each was committed to this spec and is recorded here so it is not
re-derived):

- *"B/D are unexplained, likely hand adjustments"* -- they are the mirrored orientation
  of the same template, consistent across both years.
- *"The fix is planBlocks subdivision plus a combine restructure"* -- wrong twice. At
  sub-block granularity partnerBlock crossing deals the wrong 2nds: court A's first
  sub-block holds {P7#2, P8#2}, two pools whose homes sit in DIFFERENT partner
  sub-blocks, a shape sub-block partnering cannot produce; crossing is court-level and
  the sub-deal is the template's. And Regions never needed restructuring, because the
  template lives INSIDE a court's block.
- *"2025 court B matches our greedy layout"* -- its pairings coincide, its tree does
  not: F7 (P6#1 v P11#2) sits in the round-2 column, so both its entrants byed. Column
  position IS round depth on these sheets; read it before calling a layout confirmed.
- *"The 3+3 split alone reproduces the sheet"* -- it fixes the bye count but allocates
  within halves, giving P1/P3 where the sheet byes P1/P2.

**Where the fix lives.** Inside the block layout: `templateSlots` (helper/draw.go),
keyed on an orientation `buildBlock`'s caller derives from the block's position in its
half (`mirroredBlock`, read off `halfOrder` so a D2 reorder moves orientation with
printed position). `planBlocks`, `route`, `combine`, `partnerBlock` and `Regions` are
all untouched. Scope is the EVIDENCED shapes: 5-6 occupants with 2-3 home 1sts and 2-3
crossed. Blocks of four or fewer, all 1-qualifier draws, and rank mixes outside that
scope (e.g. 2 homes + 4 crossed at 3 qualifiers) take **D4**'s even split.

*Update (2026-08-19, bc-qual LP-2):* the sentence that stood here ("above six occupants
no sheet constrains the shape") was falsified by the 2025 sheets: the Ladies and Men
Individual draws print UNIFORM 1-qualifier blocks of 9, 10, 11 and 12 occupants, and
`layOutBlock` (draw.go) lays those from the decoded half-templates
(`bigBlockHalfRoles`: halves of floor/ceil(q/2), smaller half on top; leaf-leaf riser
pairs at the block's outer edges, named byes inboard; pinned bout-for-bout by
`draw_ekc_2025_individual_test.go`). Its scope is 9-16 occupants ALL home 1sts, laid
consecutively in pool order (a seeded pool's winner on a long path then trades places
with the nearest unseeded one on a short path; NO criterion-2 load priority - the 2026 Men court B block
lays pool 22's winner into a fighting slot, see the operator ruling pinned by
`TestUniformBigBlockLaysConsecutivelyNotByLoad`). A block
with a crossed 2nd inside it (Men Individual 2026's 13-occupant court A) is
`layOutCrossedBlock`'s (draw_perpool.go), on the same half-templates. Every other size
and rank mix is **D4**'s.

**What the fix touched besides the layout (2026-08-18):**

- The named-bye/phantom AMBIGUITY is real and permanent: a vacancy block's two byed
  occupants collapse into a shallow leaf-leaf match that no flat leaf array can tell
  from a phantom-risen round-1 pair (Junior Male's P4 v P5). Every consumer that counts
  byes had to pick a view. `regionRound1` stays flat (correct for the 6-block template); the 2025 test asserts through `regionRounds`, the
  `BuildEliminationMatchRounds` walk production itself uses, which also pins the round
  each bout is PLAYED in.
- `TestByeGoesToTheHighestPrecedenceOccupantSweep` previously asserted "THE bye = the
  top occupant", which is wrong under the template (several byes by design, and the
  weakest-crossed rule inverts it for crossed byes). It now asserts R6-1's protection
  property across both modes: when a block grants a named bye (a leaf paired with a
  winner slot in a later round), the occupant R6 ranks first never plays round 1.
- One count holds for every block, and `TestBlockWinsMatchTheLayout` asserts it.
- Goldens regenerated and REVIEWED: 20 of 132 draw-shape cases changed, exactly the
  template-scoped shapes, every new bye a home 1st (P12-W2-C4 -- the Men Team shape --
  went from NO byes to the sheet's 8, two per court in the h1/h2, h1/h3 pattern);
  `bracket_match_numbers.json` regenerated, the SPA's JS mirror suite passing.

**Superseded (2026-09-25): the second pass below misread the sheet and has been
reversed.** The 2026 Junior Male sheet (PDF page 4) prints P2 v P3 alone in court A's
first column and P4 v P5 in the second, level with P1 v Winner F1; court B prints P7 v
P8 and P9 v P10 the same way, and the 2025 Men Team five-team courts (page 14) agree.
Root-distance classification was right all along. `TraverseRounds` and
`BuildEliminationMatchRounds` again place every bout by its distance from the final,
the `Node.risen*` marks are slot geometry only (`SlotArray` and the tree pages' leaf
offsets), `applySlotDisplayRounds` and `helper.SlotRoundMatches` are deleted, and a
match's DisplayRound comes from its stored feeders (`state.Bracket.
StampRoundsFromFeeders`), both when the draw is generated and when a stored bracket
is loaded, so a bracket drawn while the second pass was in force (v2.0.0, v2.1.0) is
corrected on load. The parity suites (`match_numbering_parity_test.go`,
`excel_draw_parity_test.go`) pin the app's rounds and numbers to the printed workbook.
The paragraph and bullets below are kept as the record of what was tried; do not
restore them.

**The phantom-column divergence is FIXED (2026-08-18, second pass).** The 2026 Junior
Male sheet prints its phantom-risen pair (F2, P4 v P5) in the ROUND-1 column; our
root-distance classification scheduled it a round late, on every surface. The collapse
now RECORDS what it erased: `BuildSlotTree` marks a survivor with the slot levels it
was lifted past and the side the empty sibling sat on (`Node.risen*`), so:

- `TraverseRounds` classifies a risen bout at the slot level it was built at -- round 1
  for the phantom pair, while a vacancy block's bye pair (built AT its own level, never
  risen) keeps its round-2 column. Pinned by `regionRounds` assertions in both Men Team
  tests and the Junior Male case.
- `SlotArray` is `BuildSlotTree`'s exact inverse, empties included, and the engine
  builds its pow2 bracket from it, so the app's rounds, match numbers and columns equal
  the printed sheet by construction (`applySlotDisplayRounds` stamps DisplayRound from
  the risen walk -- neither the pow2 row nor the old feeder-graph walk can distinguish
  the phantom and assembly-late shapes on their own).
- The tree pages draw a risen bout in its slot column with the winner line crossing the
  skipped round, exactly as the sheets draw it; byed names keep printing beside the
  bout they first fight, which was already the sheets' convention.
- `NewKnockoutDraw` normalizes every knockout tree through the slot codec so the CLI
  workbook, the app export and the stored bracket describe one geometry.

A consequence worth knowing: with slot-true rounds, KNOCKOUT brackets no longer contain
any shape where numbering by leaf slot and numbering by round-position disagree (swept
3-32 entrants); the pool-fed mixed draw on 2 shiaijo remains the discriminating fixture
guarding the numbering tie-break.

### R7 Degradation ladder

When a block's structure needs more byes than it has home 1st places, the excess MUST
flow down the R6 list: crossed-in 2nds, then crossed-in 3rds. Bye arithmetic is **PER
BLOCK** under the court-first construction, not global: a block of `q` occupants
carries `NextPow2(q) - q` empty slots.

*Note:* `NextPow2(q) - q` is also the number of occupants who need one win fewer than the
rest of the block (**D4**), which is what R6 allocates over. It is not the number of
named byes: two of those occupants can meet each other in round 2 instead of meeting a
round-1 winner.

### R8 Tree pages

The Excel tree page count MUST be a multiple of the shiaijo count: a **power of two of
pages per shiaijo** (1, 2 or 4), the smallest that fits `MaxPlayersPerTree` (16) per
page. A 2-page court prints its region's two child subtrees; a 4-page court prints its
four grandchildren. Oversized regions get **more pages, never an error** (operator
decision, 2026-08-09). The explicit `--single-tree` override still wins and forces one
page.

*Rationale:* a page must be a genuine subtree to print as a bracket, and an operator
running shiaijo C must be able to pick up the pages for shiaijo C. Today neither
`TreePageLayout` nor `SubdivideTree` can express this (see Problem), so Phase 4
replaces `SubdivideTree`'s count-based split with a court-block splitter and makes
`TreePageLayout` return `numCourts x {1,2,4}`.

### R9 Shiaijo count

A competition MUST be allocated a **POWER OF TWO** of shiaijo: 1, 2, 4, 8 or 16.
Anything else (3, 5, 6, 7, 9, 10, ...) MUST be rejected. A single-shiaijo competition is
explicitly allowed and gets the R4(e) half-block draw. 16 is the practical ceiling
because `MaxCourts` is 16, so 32 is unreachable. The two now coincide: `MaxCourts` is chosen AS the largest legal allocation.

The constraint is on the **COMPETITION's** allocation, not the venue total, and it is
NOT a rule that a venue's shiaijo must divide evenly among its competitions. **A
3-shiaijo venue does not entitle any competition to use all three** (operator ruling,
2026-08-10): it runs its competitions on 1 or 2. A 5-shiaijo tournament MAY run one
competition on 4 and another on 1, but it MAY NOT run one on 5, and a competition MUST
NOT reach an invalid allocation by INHERITING the venue's court list. Wherever an
allocation is derived rather than chosen, the DERIVED value is what R9 validates.

*Rationale:* the draw is built court-first, one region per shiaijo, and those regions are
then combined by repeated halving. Only a power of two lets every region sit at the same
depth and every half and quarter be exact. R4's partner pairing and R5's
opposite-halves guarantee both follow from that; an even-but-not-power-of-two count
satisfies the pairing while still merging asymmetrically, which is why "1 or even" was
not strict enough.

*Consequence, and the reason this rule earns its strictness:* it deletes one of the two
asymmetries this document had to legislate around, and it is important to be exact about
which.

- **Gone: region-COUNT asymmetry.** At 6, 10, 12 or 14 shiaijo a half holds 3, 5, 6 or 7
  regions, which cannot merge pairwise, so one court's region reaches the half-final a
  round earlier purely because of how many regions there are. That also broke R2, since
  a quarter spanned more than one region and "one seeded pool per quarter" stopped being
  well defined (the old Open item on 6+ courts). Under R9 none of those counts is legal:
  regions always merge two into one, all the way up, so every half and quarter is exact
  and R2 needs no special case.
- **NOT gone: region-SIZE asymmetry.** Two regions merging into the same parent can
  still hold different numbers of occupants, because `AssignPoolsToCourts` spreads pools
  as evenly as it can but they need not divide (7 pools on 4 shiaijo gives 2, 2, 2, 1).
  The shallower slot is then still a real advantage and still has to be allocated by
  rule. **D2 therefore remains live**, and the Female reference draw, which runs on 4
  shiaijo with 2/1/2/2 pools, is exactly this case.

So R9 narrows D2's job to a single well-posed question, comparing two sibling regions,
rather than an arbitrary merge of three or more.

Enforcement MUST land at every entry point together, so no path can produce an invalid
allocation: the HTTP API (including creation paths that resolve an omitted court list to
the tournament's), the engine, the operator UI, and the CLI `--courts` flag (which
before this rule enforced only the court cap). Any clamp that LOWERS a
court count, such as clamping to the pool count, MUST land on a power of two rather than
merely on an even number.

Existing data is validated **on write only**: a competition already saved with an
invalid allocation keeps running and shows a persistent warning on its settings screen,
because blocking the settings PUT would lock the operator out of unrelated edits. That
state is reachable in the ordinary course of events, since the rule postdates the
on-disk format and `tournament-data/` survives a binary upgrade, so the warning path
MUST be verified rather than assumed dead.

## Pinned defaults

D1-D3 are the three the bead required to be decided here. D4-D7 close the four items
that a first draft of this spec left open; they were ruled on by the operator on
2026-08-10. D8 is not a rule but a MEASUREMENT: it records where R4(e)'s "identical
shape whatever the shiaijo count" invariant holds and where it does not. The other
seven are rules, not open questions. Where a default goes beyond what the EKC sheets
show it is labelled an extrapolation and listed again at the end of this document.

### D1. R6 criterion 2: the pool load metric

**Rule.** A pool is **oversized** when its qualifier plays MORE pool matches than the
qualifier of the competition's lightest pool. The load metric is the **number of
matches generated for that pool**, read from the drawn pool (`len(pool.Matches)`),
falling back to its **participant count** when the pool has no matches yet.

Criterion 2 ranks by that metric **descending**, ties by pool order. Only pools whose
metric strictly exceeds the competition minimum qualify; when every pool has the same
metric, criterion 2 contributes nothing and precedence falls through to R6-3.

**Verified against the code.** A pool is drawn one of two ways, chosen by `roundRobin`
(`createPoolMatches`, `internal/engine/pools.go`): everyone fights everyone
(n(n-1)/2 matches) or the ring, each fighting the two beside them (n matches from a
pool of 3 up, 1 for a pool of 2). Both counts strictly increase with n, so the
generated-count ordering is **identical** to the participant-count ordering
(`poolLoad`, `internal/helper/draw.go`). There is no third shape: every competitor in a
pool fights the same number of times (operator ruling 2026-11-22).

**Why still read the generated count rather than derive it.** The count is the thing
the rule is actually about. Reading `len(pool.Matches)` stays correct if a pairing
shape ever changes, whereas a size-derived shortcut would silently keep ranking by a
proxy that no longer tracks match load.

### D2. Region depth

**Scope narrowed by R9 (2026-08-10).** This default was written when an allocation only
had to be even, so it had to cope with a half holding 3, 5, 6 or 7 regions and merging
them in some order. R9 now requires a power of two, so regions always merge two into
one and that case is gone. What remains, and what this default is now solely about, is
that two SIBLING regions can hold different numbers of occupants, because pools do not
have to divide evenly across shiaijo: 7 pools on 4 shiaijo gives 2, 2, 2, 1. The
Female reference draw is exactly this, on 4 shiaijo with 2/1/2/2 pools. So the rule is
live, but it now answers one well-posed question about a pair rather than an arbitrary
merge.

**Rule.** Whenever two or more regions that merge into the same parent node have
different depths, the **shallower** slot is allocated to the court with:

1. the **fewest pools**; then
2. the **fewest entrants** across those pools; then
3. the **earliest court order** (A before B before C ...).

This is deterministic and computed at draw time. It is NOT an operator decision per
event and MUST NOT be exposed as one, and it is not chusen (a random draw).

*Rationale:* the shallower region is a region-level bye, so it is a real competitive
advantage. Giving it to the court with the fewest pools makes it a compensation rather
than a windfall: that court's occupants had the smallest field to qualify from but also
the fewest structural bye slots inside their own region, and the shallow slot evens the
total match count on the path to the final. The entrant-count tiebreak refines the same
argument when two courts hold the same number of pools; court order is a last resort so
the result is reproducible.

*Corroboration:* the Female draw. Court B holds 1 pool, the fewest of any court, and it
is court B that got the shallow region: P3 byes straight into the half-final F4 while
court A's occupants play F1 first. The same draw also shows the bye landing on that
court's seeded pool, which is R6-1 doing its job inside the shallow region.

This default is layer 1 of the pair described in **R6(a)**: it decides WHICH region is
shallow, on match load alone, and never on who is seeded there. R6 then decides who
inside that region takes the resulting bye.

### D3. Third-place quarter assignment (R4c)

**EKC never shows 3 qualifiers per pool. This is our extrapolation, not a decoded
reference.** It is stated here as a rule so an implementer can code from it and so
Phase 1's golden file (which sweeps 1-4 qualifiers) has something to be checked
against.

The construction places 1st places (R4a) and 2nd places (R4b) first, then 3rd places by
the rule below, then any further qualifiers (see Open).

**Rule at 4 or more courts.** Courts are paired as `i` with `i + k`, where `2k` is the
court count; pairs are indexed by their lower court. Half 1 is courts `0..k-1`, half 2
is courts `k..2k-1`. For a pool on court `c`, processed in pool order:

1. **Candidate pairs** are all pairs other than `c`'s own pair. At exactly 4 courts
   (`k = 2`) there is exactly one, so the pair is forced.
2. **Prefer the half that does NOT contain the pool's 1st place.** The 1st is on `c`;
   the 2nd is on `c`'s partner, in the other half. Preferring the non-1st half keeps
   the pool's strongest qualifier as the only one of its pool-mates in its own half for
   as long as the structure allows.
3. Among the candidate regions in the preferred half, take the one with the **fewest
   current occupants**; tie broken by **lower court order**.
4. **Structure beats preference (R4f):** if no candidate region in the preferred half
   has capacity, fall back to the candidate regions in the 1st place's half by the same
   fewest-occupants-then-court-order rule.

At exactly 4 courts this reduces to a fixed involution: **A -> D, B -> C, C -> B,
D -> A**. A court-A pool's 1st is in region A, its 2nd in region C (partner), its 3rd
in region D: three distinct quarters, so R5's no-two-in-a-quarter holds, and each
region receives 3rd places from exactly one other court, so region sizes stay balanced.

**Rule at 2 courts.** There is a single pair {A, B}. Each court's region IS a half of
the draw, and that region's two child subtrees are the quarters: A1, A2, B1, B2 in draw
order. For a pool on court A, its 1st is in A1 or A2 and its 2nd is in B1 or B2. Its
3rd goes to **the other quarter of the partner half**, that is, the quarter of B
holding neither its 1st (which is not in B at all) nor its 2nd. Symmetrically for a
court-B pool: 3rd goes to the quarter of A that does not hold its 2nd. If that quarter
is full while a quarter of the pool's own half still has capacity, the 3rd falls back
there, by fewest occupants then quarter order (R4f again).

This is the same rule as the 4+ court case with "quarter of the partner half" standing
in for "region of the other pair": the 1st place is alone in its half, and the 2nd and
3rd share the other half in different quarters, meeting no earlier than that half's
decider. Both candidate quarters give the same earliest-reunion round, so R5 does not
discriminate between them and region-size balance is the operative criterion, exactly
as R4c says.

**At 1 court**, R4e's half-blocks stand in for partner courts and the 2-court rule
applies unchanged: the 3rd goes to the other half-block's other quarter.

**Where only some pools send a 3rd** (*Oversized send +1* and *Fit the knockout* at two
winners per pool; operator ruling 2026-12-16, approved from drawn trees that
`testdata/two_per_pool_trees.json` pins). The 1sts and 2nds stand exactly where R4a and R4b
put them. Each 3rd, in pool order, goes to the least full block of the two quarters its
pool's 1st and 2nd are not in, so it meets neither before a semifinal; between equally full
blocks the half without its own 1st is preferred (rule 2 above), and two 3rds that each got
their own 1st's half trade places. In round 1 a 3rd faces a 1st where there is one to face,
else a 2nd. In a rare large draw no 1st or 2nd is left to face, and two 3rds meet in round 1.
A draw too small for four quarters has two blocks, and between equally full ones the
3rd stands in its own 1st's, who has the bye. The owner is `draw_thirds.go`.

### D4. Block internal shape: split evenly

**Rule** (operator ruling, 2026-12-16: the knockout is laid out the way the EKC and WKC
sheets do it). A **block** of `q` occupants is split into two halves as even as possible,
and each half again, down to the shapes the sheets show. So:

> **Nobody in a block needs more than one win more than anyone else in it.** With
> `2^k = NextPow2(q)`, exactly `2^k - q` occupants need `k - 1` wins to leave the block and
> the rest need `k`.

**Derivation.** Every block decoded from the EKC sheets, 2025 and 2026, splits this way,
and six of the eight WKC events decoded are full powers of two (D6a):

| `q` | halves | sheet |
|---|---|---|
| 5 | 3 + 2 | 2026 Junior Individual Male, courts A and B |
| 6 | 3 + 3 | 2025 Junior Individual Male; Men Team, both years |
| 9, 10, 11, 12 | 4 + 5, 5 + 5, 5 + 6, 6 + 6 | 2025 Ladies and Men Individual |
| 13 | 6 + 7, the 7 being 3 + 4 | 2026 Men Individual, court A |

The smaller half is on top at every size but 5, where the sheet prints 3 above 2.
`evenBlockRoles` (draw.go) is that table as a rule, so a size no sheet shows (14, 15, 17
and above, and mixed ranks outside the template in **R6(c)**) is an extrapolation of the
same split and not a second construction.

**The unit is the BLOCK, not the printable region.** Where the pool set is not subdivided
the two are the same thing; where **R4(e)** does subdivide, a region spans two or four
blocks and each is split on its own, exactly as the shiaijo regions of the same
competition drawn on four courts would be.

**Who sits where.** Home 1sts stand in pool order down the block, with the lower ranks
interleaved so that round 1 mixes ranks. **R6** then decides who holds the short paths:
while an occupant on a long path outranks one on a short path, the best of them trades
places with the nearest it outranks (`grantShorterPaths`). Pool order alone never moves
anyone, and neither does load in a uniform block of 9 to 16, which the sheets lay
consecutively (**R6(c)**). In *Oversized send +1* load never counts: the extra qualifier is
what the larger pool gets (operator ruling, 2026-08-19). With one winner per pool the extras
take the round-1 places first. With two per pool load does not count in *Fit the knockout*
either, since both settings share one layout (`buildThirdsDraw`).
Last, the seeds **D6** places are moved apart without changing anybody's path length
(`separateSeeds`).

**Oversized send +1 draws every size** (operator ruling 2026-12-16: "All sizes need to
result in a draw"). An even block of `q` in `w` slots has `2q - w` places in round 1. The
extra 2nds take them first, and any left over start in round 2 alongside the pool winners:
`max(0, extras - places)` of them, so no extra needs fewer wins than a pool winner of its
block. On one shiaijo an extra sits in the half its own pool's winner does not, and the
winners are shared out so that the two halves together leave no more over than the whole
block would. The left-over ones are the 2nds of the best-seeded pools, then pool order.
It first happens at 27 entrants at minimum 4 on one shiaijo, at 35 at minimum 6 on two.
`TestPerPoolDrawsEverySize` holds it at every size.

**Everyone who qualifies is in the draw.** This outranks every other rule here (operator
ruling 2026-12-16). `helper.CheckEveryoneSeated` compares the places the pools are owed,
worked out from the pools alone, with the bracket about to be saved or printed, and
refuses one that misses, doubles or invents a qualifier, naming them. It repairs nothing.

**The whole tree.** The rule is per block, so two blocks of different sizes can still
differ by a round: the whole-tree gap is
`ceil(log2(largest block)) - floor(log2(smallest block))`. It is 0 or 1 except where the
crossing (**R4**) makes the blocks themselves uneven, and then it is 2:

- *Standard*, 2 to 70 pools, 1 to 4 qualifiers: only at 3 qualifiers, with 11, 21 or 43
  pools on 8 shiaijo and 21, 22, 23, 41, 42 or 43 pools on 16. At 11 pools on 8 shiaijo
  the blocks hold 3 to 5.
- *Oversized send +1* on 4 or more shiaijo, where an oversized pool's 2nd crosses into the
  neighbour's block. The shape is the 2025 Junior Individual Female's: 5 pools on 4
  shiaijo, one 2nd crossed, so blocks of 3, 1, 1 and 1. The operator's ruling that the
  crossing is uniform at every size is what forces it.

Both lists are pinned exactly in `draw_even_layout_test.go`, so a new exception fails.

**History.** Until 2026-12-16 a block outside the decoded templates was built
**greedily**: occupants were paired from the top, all empty slots fell to the bottom, and
`q mod 2` byes were named. It was extrapolated from one five-occupant block whose columns
had been misread (corrected 2026-09-25: P2 v P3 is that court's only first-column bout,
and P4 v P5 stands level with P1 v its winner), a block on which the two constructions
agree. On 17 occupants it left two of them two wins from the title while the others
needed four or five, and 271 of the 732 combinations of 2 to 64 pools, 1 to 3 qualifiers
and 1, 2, 4 or 8 shiaijo had a whole-tree gap of 2 or more. Do not restore it. Brackets
already drawn keep the shape they were stored with.

**Implementation warning: `CreateBalancedTree` is not this rule.** It also halves, but it
knows nothing of precedence, and where it puts the larger half does not match the sheets:
at `q = 5` its bye lands on occupant 3, not on occupant 1. `ApplyPoolAdjustments` cannot
repair that. `treeAdjustment` (`internal/helper/tree.go`) swaps only on the **rank
ordinal** parsed off the placeholder, and in a 1-qualifier competition every occupant is
a "-1st". A block's slots are laid explicitly (`layOutBlock`) and folded by
`BuildSlotTree`.

### D5. Qualifiers beyond 3rd place

**This is an extrapolation on the same footing as D3. EKC never shows more than 2
qualifiers per pool.**

**Rule.** R4's crossing generalises as a **rotation over regions**, so that a pool's
qualifiers occupy distinct quarters for as long as distinct quarters exist.

At **4 courts**, a pool on court A places: **1st -> A** (own), **2nd -> C** (partner),
**3rd -> D**, **4th -> B**. Four qualifiers, four distinct quarters. The full rotation
is symmetric:

| Pool's court | 1st | 2nd | 3rd | 4th |
|---|---|---|---|---|
| A | A | C | D | B |
| B | B | D | C | A |
| C | C | A | B | D |
| D | D | B | A | C |

Each region therefore receives crossed-in qualifiers from **exactly one source court per
rank**, so region sizes stay balanced. The 3rd-place column is exactly the A->D, B->C,
C->B, D->A involution D3 derives independently, so the two defaults agree.

At **1 and 2 courts** this is the SAME table, not a second rule. **R4(e)** subdivides the
pool set into four blocks whatever the shiaijo count, so the four quarters A, B, C, D of
the rotation above are those four blocks: at 2 courts each court owns two of them, at 1
court all four. A pool whose winner is in block A therefore places **1st -> A, 2nd -> C,
3rd -> D, 4th -> B** exactly as it would on four shiaijo. Where a rank still has a
choice of two blocks, take the one whose quarter this pool has used least, then the
block it has used least, then the block with fewest occupants, ties by block order --
D3's tiebreak chain reused unchanged.

The rotation now reaches every shape in the swept range. It used to miss **3 pools at 4
qualifiers**, where the subdivision was capped by the pool count and four blocks did not
exist to rotate over; capping by the occupant count instead gives those 12 qualifiers
four blocks of three. See **R5**.

**Beyond 4 qualifiers per pool** the same rotation continues over regions in D3's
candidate order. R5's no-two-in-a-quarter guarantee is pigeonhole-impossible from the
5th qualifier onward (a draw has four quarters), so from there R5 degrades to "as late a
reunion as the structure allows" and there is **no additional guarantee**.
`EffectivePoolWinners` (`internal/state/models.go:601`) is unbounded above, so this is
reachable configuration, not a hypothetical.

**Consequence for Phase 1.** The golden file sweeps 1-4 qualifiers, so its 4-qualifier
cases are **RECORDED, not normative**, until Phase 4 implements D5. A Phase 3 diff
against them still proves behaviour preservation; a Phase 4 diff against them proves
nothing until they are regenerated.

### D6. R2 seed placement, generalised

**Rule, covering every court count, and the normative form of R2:**

> Seeds **1 and 3** fall in one half of the draw and seeds **2 and 4** in the other,
> each of the four in a **distinct quarter**; within each half the TOP seed of the
> pair takes the **INNER quarter** (adjacent to the draw's centre) and the lower seed
> the outer; and, subject to that, seeds sit on **distinct courts** and in **distinct
> pools**.

**Inside a block.** The pool draw decides which shiaijo a seeded pool is on; where a block
holds two of the four seeds, or is the whole draw, the layout finishes the job
(`separateSeeds`, 2026-12-16). Taking the seeds in rank order, one standing in the wrong
quarter trades places with the nearest pool winner in a right one that needs as many wins.
Without this trade, 32 pools on two shiaijo under *Fit the knockout* would put seed 1 against seed 3
in round 1. *Fit the knockout* on one shiaijo deals its pools to the two halves seeds first
(`singleShiaijoHalves`), as *Oversized send +1* deals its winners.

### D6a. *Fit the knockout*: how many pools, and which shiaijo runs which

Operator ruling, 2026-12-16: nobody who qualified is ever left out of the knockout, and
every size should draw. A drafted 2nd crosses to the other half, so each half needs as many
pools with a 2nd to give (seeded, or over the minimum) as the other half has empty places.
The draw takes the first of these steps that is enough (`fill_bracket_shares.go`):

1. The usual shares and pool sizes, when they serve.
2. The same shares, with a spare competitor's pool moved into the half that is short.
3. The leftover pools dealt evenly between the halves, as the 2026 Ladies sheet does
   (9/8/8/9): 12 pools on eight shiaijo are 2 1 2 1 / 1 2 1 2. Where one pool is left
   over, the half whose seeds need it takes it.
4. The next pool count the rule allows, where the seeds stand too many in one half.
5. One pool fewer than pools of the minimum and one over can make, with the leftover spread
   evenly so that as few pools as possible are **two** over: 33 at minimum 3 without seeds
   are seven pools of 4 and one of 5, and their eight winners fill a knockout of 8.
6. Where step 5 would put a pool three over, the fewest byes, placed as any other (R6).
   Without seeds, up to 250 entrants and minimum 8: one bye for 15 at minimum 5, 18 at 6,
   21 and 37 at 7, 24 and 42 at 8, and two for 41 at 8.

Steps 5 and 6 are the operator's ruling of the same day: make one pool bigger, nobody gets a
bye, and every size draws. **A pool two over the minimum is our own extension: no sheet has
one.** Six of the eight WKC events decoded fill the knockout exactly; the 17WKC individuals
(171 entrants in 58 pools, 205 in 70) carry byes. Both are pinned in `draw_wkc_test.go`.

**At two winners per pool** the drafts are 3rds and the shiaijo take the usual shares. The
operator's ruling on the pool sizes, 2026-12-16, is "whichever one allows us to keep the WKC
way":

1. Pools of the minimum and one over come first.
2. A pool two over is cut only where that avoids byes.
3. After that, the fewest byes. The pools never grow further to avoid one.

*Evidence from the sheets:* no pool in the eight WKC draws on file is bigger than 4, and the
2018 individual events kept pools of 2 and 3 and gave byes. *Our own extension:* the pool two
over, kept from one winner per pool. None of the eight WKC draws sends two from every pool,
so no sheet shows this layout.

Between two counts that leave the same byes, the one whose largest pool is smaller is taken
(one over counts as none), then the one with more pools. Two over can also leave fewer byes
without removing them all: 26 at minimum 4 get one bye instead of two. A pool gives its 3rd
when it is seeded or over the minimum, and only where a quarter the 3rd may stand in has a
place. `fillBracketTwoPerPoolCount` is the owner, and `fillBracketMostOver` is the limit for
one and two winners alike. Without seeds, at minimum 3 and up to 160 entrants, byes are left
at 21, 41, 42 and 81 to 85. A field that makes too few pools for the limit is shared evenly
over them: 23 at minimum 8 are pools of 12 and 11.

`FillBracketPoolCourts` is the one owner of the result at one winner per pool. Where no pool count fits at the
minimum or one over, the pools are the ones *Standard* makes (11 at minimum 4 are 6 and 5).
Only a field that makes a single pool is refused: it has no knockout to fill.

`TestTopFourSeedsMeetNoEarlierThanTheyShould` sweeps all three modes over the real pool
phase: seeds 1 and 2 meet only in the final and no two of the four before a semifinal.
The exceptions are the two in **D7**. Ranks 5 and beyond have no half or quarter, so
nothing is promised about where they meet the first four or each other.

This preserves the operator's 2026-08-09 decision (semifinals **1 v 3** and **2 v 4**
when the seeds hold) and generalises it. At 4 courts it yields **seed 1 -> court B,
seed 3 -> court A, seed 2 -> court C, seed 4 -> court D**, from which "one seeded pool
per court, each in a different quarter" follows as a **consequence** rather than as a
separate rule.

**The inner-quarter order is DECODED, not chosen (2026-08-18).** The sheets mark which
pools are seeded but not their ranks; rank-matching the seeded pools against the
previous edition's results pins the mapping, across four team draws and two years:

| Draw | 1st | 2nd | 3rds (joint) |
| --- | --- | --- | --- |
| 33rd EKC 2025 Men Team | FRA -> B | BEL -> C | POL -> A, ESP -> D |
| 34th EKC 2026 Men Team | FRA -> B | SUI -> C | ITA -> A, ESP -> D |
| 34th EKC 2026 Ladies Team | FRA -> B | ITA -> C | POL -> A, NED -> D |
| 34th EKC 2026 Junior Team | GBR -> B | ESP -> C | FRA -> A, NED -> D |

(2025 prior results from the 32nd EKC 2023 Beauvais: FRA/BEL/POL+ESP, per the EKF's
championship history document; 2026 priors are the 33rd EKC results.) The champion's
pool sits on court B and the runner-up's on C in every case; the joint 3rds take the
outer courts. Which 3rd goes to A versus D is not decodable (they are unranked), so
seed 3 -> A, seed 4 -> D stays our convention. An earlier revision placed seed 1 on
court A; both mappings give identical halves, quarters, pairings and byes, so the
sheets are the only authority there is, and they say inner. State the PATTERN as fact
and no more: no source gives a reason, and none is needed (operator ruling,
2026-08-18: the WKC and EKC draws decide).

**The WKC does the same at the tree level, with the opposite within-half geometry.**
Rank-matching the 17WKC and 19WKC men's and women's team draws against their prior
editions shows previous medallists at blocks **1 / 16 / 8 / 9** of the 16-block linear
bracket -- champion and runner-up at the OUTER edges, 3rds folded inward -- the same
meeting graph (final 1 v 2, each semifinal a top seed against a 3rd, one seed per
quarter), seeded implicitly with no marking. That geometry belongs to a bracket without
court regions and is recorded here for the future WKC-style draw, not implemented.

Composed with the middle-court rule for the closing bouts (CourtForSpan: semifinals on
B and C, final on B), the inner-quarter order means the top two seeds fight their whole
campaign on the courts that host the semifinals and final; at 1 and 2 courts the order
is arithmetically invisible and nothing changes. At 8 and 16 courts a quarter spans
several regions, so the half/quarter constraint is the operative one and "distinct courts" becomes the tiebreak that spreads
seeds within a quarter. R9 removes the case that used to make this awkward: at a
non-power-of-two count like 6 the quarters did not line up with region boundaries at
all, so "a different quarter" and "one per court" were different constraints that could
not both be honoured. Under R9 they can.

**This deliberately differs from the conventional seeding convention.** Under both
conventions seeds 1 and 2 are in opposite halves and can only meet in the final, and
seeds 3 and 4 are placed to meet them in the semifinals. What differs is the **pairing**:
the conventional bracket groups 4 with 1 and 3 with 2, giving semifinals 1 v 4 and
2 v 3; the operator chose to group **3 with 1 and 4 with 2**, giving semifinals 1 v 3
and 2 v 4. Anyone comparing our output against a standard seeding table will see this
difference immediately and it is intended, not a defect.

**Fewer than four seeds.** Apply the rule to the ranks that exist, in rank order: seed 1
takes half X quarter 1, seed 2 takes half Y quarter 1, seed 3 takes half X quarter 2,
seed 4 takes half Y quarter 2. With three seeds, quarter (Y, 2) is simply unoccupied by
a seed; with two, seeds 1 and 2 sit in opposite halves; with one, the rule fixes only
its quarter; with **none** it is vacuous and R4 plus R6 place everything. Zero seeds
MUST be a normal, warning-free configuration.

*Reference:* the Female draw, three seeds on three distinct courts (A, B, C), one of
them taking the half's only bye, corroborating the distinctness constraints; and the
four team draws in the evidence table above, which pin the rank-to-court mapping by
rank-matching (the sheets alone could not, recording seeded pools but not ranks).

### D7. R2 when the constraints cannot all be satisfied

**Rule.** D6's constraints are a preference ordered exactly like R6's. In order:

1. **Distinct halves** for the 1+3 / 2+4 grouping.
2. **Distinct quarters.**
3. **Distinct courts.**
4. **Distinct pools.**

Drop **only the deepest unsatisfiable constraint**, and only for the seed that cannot be
placed under it, keeping every constraint that is still satisfiable for the other seeds.
When more than one seed cannot be placed, the **numerically largest seed rank gives way
first**: seed 4 before seed 3, seed 3 before seed 2, and seed 1 never gives way while
any lower-priority seed still can. Seeding exists to protect the top seed most.

**Constraint 4 is not droppable.** Two seeds MUST never share a pool. A configuration
that cannot give all four seeds distinct pools instead **caps the effective seed count
at the pool count and ignores the surplus ranks with a warning** (R2, last bullet). That
is the failure mode for constraint 4, and it is why the ladder in practice degrades
across 1-3 only.

**It MUST NEVER be an error.** Every configuration produces a draw. The worked example
is 4 seeds and 5 pools on **ONE** shiaijo: `PoolSeeding` spreads seeded pools over
SHIAIJO, so with only one to spread over it puts seeds 1 and 4 in adjacent pools, both
land in the draw's first block, and neither the half nor the quarter constraint can be
honoured for that pair. The deepest failing constraint gives way and the operator sees a
warning describing what was relaxed.

*This example used to be stated at TWO shiaijo, and no longer holds there.* Since
**R4(e)** subdivides the pool set towards four blocks whenever there are enough
qualifiers to fill them, four distinct quarters exist to place four seeds in at any
court count, and 4 seeds over 5 pools on 2 shiaijo now satisfies constraints 1 to 4
outright and warns about nothing. The 1-shiaijo case survives at **2 or more** qualifiers,
where seeds 1 and 4 share a quarter at every odd pool count from 5: the pool draw still
keys on the shiaijo count rather than on the block count. Spreading seeded pools over
BLOCKS would close it; the warning correctly reports the gap until it is. At 1 qualifier
the one block is the whole draw and its layout gives each seed a quarter (**D6**). Only
at 3 and 5 pools does seed 3 share a half with seed 2 instead of seed 1, because **R6**
gives the late starts to the better seeds.

*The second case is Oversized send +1 on one shiaijo* with `2^k - 1` pools of which only
the pools of seeds 1 and 2 send an extra (11, 23, 47, 95 and 191 entrants at minimum 3).
Those `2^k + 1` competitors have a single bout in round 1. Both extras must fight it, so
both are in one half and both their winners in the other. Seeds 1 and 2 share that half,
seeds 3 and 4 take the other, and the operator is warned.

*The third is Oversized send +1 on one shiaijo* with 7 pools, 6 of them oversized, and
exactly 3 seeds (55, 62, 69, 76 entrants and so on, seven more each time, at a minimum
pool size of 7 or more). Seed 3 holds the one pool that sends no extra, so its half is
the one with 7 qualifiers and a single late start, which is seed 1's. **R6** gives way
for seed 3 alone: its winner fights round 1 while an unseeded winner in the other half
starts later.

*Rationale:* a seeding rule that can refuse to draw is worse than a seeding rule that
degrades predictably. The operator can always inspect the result and move a seed by
hand; they cannot proceed at all against a hard error, and a live event has no time for
one.

### D8. Where R4(e)'s "identical shape" invariant still fails

**R4(e)** claims the draw's shape is identical whether an event runs on 1 court or
several. It is a claim about EMULATING partner courts, so it only ever applied where
there is crossing to emulate. Measured over pool counts 2-16 at 1-4 qualifiers per pool,
comparing the whole bracket's leaf array at 1 shiaijo against the same pools at 2 and 4:
**85 of 112 comparisons hold** (67 before the pool set was subdivided). The 27 that do
not fall into two groups, for two unrelated reasons.

**Group 1: every 1-qualifier draw.** At one qualifier per pool nothing crosses
(**R4(d)**), so there is no partner structure to emulate and the subdivision is switched
off: each shiaijo's region is one block. That is deliberate and it is what the EKC
individual draws print. It also protects **R6**: with 5 pools and one qualifier, a
subdivided single shiaijo strands three pool winners in blocks of their own and byes one
of them for being alone, ahead of the pool holding seed 1. The invariant is the thing
that gives way, because it was never the point.

**Group 2: pool counts congruent to 2 mod 4** -- 6, 10 and 14 -- at **four** shiaijo.
`AssignPoolsToCourts` front-loads its remainder, so 10 pools go **5/5** on two shiaijo
but **3/3/2/2** on four: six pools in the first half instead of five. The two allocations
put a different set of pools in the draw's first half, and **R3** pins each region to the
pools its shiaijo actually ran, so the draw has to follow the allocation rather than
override it. This is a property of the POOL-TO-COURT allocation, not of the draw: closing
it means changing which shiaijo runs which pool (allocating by repeated halving there
too), which moves the Pool Matches sheet and the pool schedule as well and is a decision
about the venue, not the bracket.

Recorded here rather than fixed, because the invariant it breaks is worth less than the
allocation's own contiguity guarantee and an operator's expectation that shiaijo A runs
the first `ceil(P/n)` pools.

## What changes in the code

Verified at commit `be378413` (main, PR #382). Every line below was opened and matched
to its expected content.

### The draw itself (R2-R7)

| Carries | Location | Phase 4 change |
|---|---|---|
| Flat pool-finisher list, adjacent-pool pairing | `internal/helper/tree.go:173` `GenerateFinals` | Rewritten: emit per-region occupant lists (home 1sts + crossed-in 2nds/3rds) instead of one flat list |
| Recursive midpoint halving | `internal/helper/tree.go:39` `CreateBalancedTree` | Kept for building a single region; the whole-tree build becomes court-first (region subtrees combined) |
| Two-node local placement swap | `internal/helper/tree.go:96` `treeAdjustment` | Replaced by the region-local R6/R7 bye allocation |
| Whole-tree placement pass (engine path) | `internal/helper/tree.go:347` `ApplyPoolAdjustments` | Becomes the single placement pass both paths call (Phase 3 hoists it) |
| Per-page placement (Excel path) | `internal/helper/tree.go:58` `PrintLeafNodes`, inline `treeAdjustment` call at `:65` | Phase 3 makes this a **pure renderer** that no longer mutates the tree |
| Tree to pow2 leaf array | `internal/helper/tree.go:325` `TreeToLeafArray` | Unchanged contract; its input shape changes |
| Contiguous pool-to-court blocks | `internal/helper/helper.go:230` `AssignPoolsToCourts` | Unchanged; it is already the R3 allocation |
| Pool deinterleave for court balance | `internal/helper/helper.go:277` `ReorderPoolsForCourts` | Unchanged; Phase 2a makes the **engine** call it (the CLI already does) |
| Court-aware seed spreading | `internal/helper/seed.go:236` `PoolSeeding` (doc note at `:235`) | Unchanged signature; Phase 2a fixes the engine's argument (see below) |
| Engine passes `PoolSize` where the pool COUNT is expected | `internal/engine/pools.go:29` | Phase 2a. The CLI passes them separately: `cmd/create-pools.go:183` (`numPools`) and `:185` (`activePoolSize`) |
| Engine draw entry point | `internal/engine/pools.go:13` `generatePools` (courts at `:104`) | Phase 2a adds the missing `ReorderPoolsForCourts` |
| Preview/live knockout construction | `internal/engine/bracket.go:84` `generatePoolPreviewBracket` (`GenerateFinals` at `:95`, `ApplyPoolAdjustments` at `:105`) | Consumes the new court-first build |
| Leaf array to persisted bracket | `internal/engine/bracket.go:124` `buildBracketFromLeaves` (court derivation at `:178`) | Court derivation becomes exact under R3/R8 |
| Stale comment: "1st-place finishers get byes" (false today at 3+ qualifiers) | `internal/engine/tiebreaker.go:125` | Boy Scout: correct it when R6 lands |

### Pagination (R8)

| Carries | Location | Phase 4 change |
|---|---|---|
| Page count, power of two only | `internal/helper/tree.go:394` `TreePageLayout` | Return `numCourts x {1,2,4}` |
| Count-based subtree split | `internal/helper/tree.go:301` `SubdivideTree` | Replace with a court-block splitter |
| Page-to-court label | `internal/helper/helper.go:257` `SubtreeCourtIndex` | Remove the then-dead overflow clamp at `:267-269` |
| Page roster overlay slice | `internal/helper/pool_bounds.go:13` `PoolBoundsForSubtree` | Remove the then-dead "last court absorbs the remainder" branch at `:32-36` |
| Render orchestration | `internal/helper/excel_tree.go:118` `RenderKnockoutPages` (`TreePageLayout` at `:119`, `SubdivideTree` at `:123`) | Its documented ordering constraint is **void** once placement moves upstream in Phase 3; update the comment and any test relying on it |
| CLI page entry points | `cmd/create-pools.go:244`, `cmd/create-knockout.go:175`; `--single-tree` flags at `cmd/create-pools.go:56` and `cmd/create-knockout.go:48` | `--single-tree` still wins |

### Shiaijo count (R9, Phase 2b)

| Enforcement point | Location |
|---|---|
| API, competition create | `internal/mobileapp/handlers_competition.go:426` |
| API, competition PUT | `internal/mobileapp/handlers_competition.go:757` |
| The validator both call | `internal/mobileapp/handlers_tournament.go:117` `validateCompetitionCourts` (today it only delegates to `validateCourtLabels`) |
| Engine | `internal/engine/court_validation.go:21` `ValidateCourtCount` (today only the idle-court cap) |
| CLI `--courts` | `internal/helper/helper.go:93` `ValidateCourts` (today only the court-range cap, `MaxCourts` at `internal/helper/constants.go`). **Verified: both commands do route through it**, `cmd/create-pools.go:86` and `cmd/create-knockout.go:75`, so one change covers both. **But `create-pools` re-clamps AFTER validating**: `:225-226` sets `o.courts = numPools` when courts exceed the pool count, so a legal `--courts 4` with 3 pools silently becomes an illegal **3**. R9 must be re-checked on the clamped value there. `create-knockout`'s clamp (now `:195-199`) is safe: it clamps to the page count rounded up by `helper.NextPow2`, always a power of two |
| UI blocker + legacy warning | `web-mobile/js/admin_competition_settings.jsx:632-659`, the "Assigned shiaijo (courts)" field: label at `:633`, court pills at `:640-644`, the existing hard-cap and suggested-court hints at `:645-658`. Requires a rebuild (`//go:embed`) and a browser screenshot of the blocked state |

### Pool composition inputs (context for R6-2)

| Carries | Location |
|---|---|
| Pool sizing; max mode gives the extra player to the FIRST `rem` pools | `internal/helper/tournament.go:241` `CreatePools`, balancing at `:264-273` |
| Pool match generation (everyone or the ring, by `roundRobin`) | `internal/engine/pools.go` `createPoolMatches`; `cmd/create-pools.go` |
| Qualifiers per pool | `internal/state/models.go:601` `EffectivePoolWinners` (defaults to 2) |

### Characterization (Phase 1)

Existing coverage is placeholder-only and balanced-only:
`TestBracketCrossPoolMatching` (`internal/helper/tree_test.go:1442`) is restricted to
power-of-2 pool counts, and `TestTreeAdjustmentByeAllocation`
(`internal/helper/tree_test.go:1484`) sweeps only 2 qualifiers per pool.
`TestBracketIdentity_MixedComp` (`internal/engine/bracket_identity_test.go:406`)
compares the engine against a MODEL of Excel written inside the test rather than the
real `RenderKnockoutPages -> SubdivideTree -> PrintLeafNodes` path (Phase 5 replaces
it).

## Migration hazard: `ResolveQualifiedPools`

**This is the one item in bc-draw that can corrupt a live event. Phase 4 MUST NOT ship
without one of the two fixes below.**

**STATUS: CLOSED, ahead of Phase 4.** Option (b) shipped, with the preferred legacy
handling: `state.BracketMatch` now persists `placeholderA/B/Winner`, written by
`buildBracketFromLeaves` for pool-fed draws; `ResolveQualifiedPools` reads them and no
longer recomputes anything; a bracket without them is reconstructed once by the frozen
`internal/engine/legacy_template_v1.go` and backfilled. The rest of this section is kept
as the reasoning of record. Phase 4's only remaining obligation here is to delete the
frozen file (and its test) one release after it ships.

Four corrections to the design sketch below, found once the code was in front of us and
recorded here because they change what a reimplementation would have to do:

1. **"Record a placeholder when the leaves are pool-origin" must be read per BRACKET,
   not per match.** A round-2 match's sides are propagated labels or `"Winner of rX-mY"`,
   neither of which is a pool-origin label, so a per-match rule leaves those fields empty
   and makes a fully-recorded bracket indistinguishable from a legacy one. The draw
   records every match once it is pool-fed, and legacy detection asks whether ANY match
   carries a placeholder.
2. **`Winner` is load-bearing, not defensive.** A bye match carries a propagated
   placeholder in `Winner`, and the sides downstream of it are propagated placeholders
   too rather than `"Winner of ..."` strings. Freezing only the round-1 leaf array would
   therefore have been wrong: the frozen builder has to reproduce the winner propagation
   as well.
3. **The frozen copy is smaller than this section claims.** It does NOT need
   `buildBracketFromLeaves`' ID assignment, court derivation, scheduling, display
   metadata or match numbering: none of those affect which label owned a slot. Only the
   side/winner derivation is in scope, which is why the frozen file is a few hundred
   lines rather than a fork of the builder. That makes option (b) cheaper than argued
   below, not more expensive.
4. **A backfill that resolves nothing must still persist, and must NOT clear
   `Preview`.** Reconstructing and saving the placeholders is not the same event as a
   pool resolving, and conflating them would flip a preview bracket to live on a
   competition where no pool has finished.

The hazard is also slightly wider than stated below: the recompute was equally wrong if
the POOLS changed after the draw, not only if the algorithm did. Reading a persisted
label fixes both.

### The hazard

For a mixed competition the preview bracket **is** the live in-place knockout: it is
written at draw time with pool-origin placeholder sides
(`internal/engine/bracket.go:84`), and `bracket.Preview` flips to false the first time
a pool resolves (`internal/engine/knockout.go:316`). Resolution replaces those
placeholder strings **in place**, so once a pool completes, the bracket no longer
records which placeholder each slot originally held.

`ResolveQualifiedPools` (`internal/engine/knockout.go:173`) therefore reconstructs that
information on **every call**, at `internal/engine/knockout.go:230-233`:

```go
finals := helper.GenerateFinals(pools, poolWinners)
tree := helper.CreateBalancedTree(finals)
helper.ApplyPoolAdjustments(tree)
template, terr := e.buildBracketFromLeaves(comp, helper.TreeToLeafArray(tree))
```

and then resolves the live bracket **by position** against that template
(`bracket.Rounds[ri][mi]` against `template.Rounds[ri][mi]`). The doc comment's
justification is that pools and `PoolWinners` are fixed after the draw, so the
template's shape is identical to the running bracket's. That justification silently
assumes **the algorithm is also fixed**. If the placement algorithm changes between a
competition's draw and its pool completion, the recomputed template no longer matches
the persisted bracket, and qualifiers are written into the **wrong slots** of a live
knockout. Nothing detects this: the structural-mismatch guards at `:246` and `:250`
only break on differing round/match COUNTS, which a placement change does not alter.

The trigger is not "operator upgraded mid-match". It is "operator upgraded between the
draw and the end of the pool phase", which for a two-day event is an ordinary thing to
do.

### Requirement

Phase 4 MUST ship with either (a) an algorithm version stamped into `bracket.json` at
draw time, or (b) the placeholder template persisted alongside the bracket.

### Recommendation: (b), persist the template, as per-match fields

`state.Bracket` (`internal/state/models.go:1054`) carries only `Rounds`, `Preview` and
`ThirdPlaceMatch`; `state.BracketMatch` (`:978`) has no record of its original
placeholder. Add additive, `omitempty` per-match fields, written by
`buildBracketFromLeaves` when the leaves are pool-origin placeholders:

```go
PlaceholderA      string `json:"placeholderA,omitempty"`
PlaceholderB      string `json:"placeholderB,omitempty"`
PlaceholderWinner string `json:"placeholderWinner,omitempty"`
```

`ResolveQualifiedPools` then **deletes** the recompute at `:230-233` and reads
`m.PlaceholderA/B/Winner` in place of `tpl.SideA/SideB/Winner`.

**Why per-match rather than one sibling template object.** `ThirdPlaceMatch` is the
precedent for a sibling field, but a sibling positional array would re-introduce
exactly the positional-alignment assumption this fix exists to remove: it would still
be correct only as long as nothing renumbers or reorders matches. A placeholder that
rides ON its match cannot drift out of alignment with it.

**Why (b) over (a).** A version stamp keeps the hazard alive and pays for it forever:
it requires a **frozen, still-callable, still-tested copy** of the entire v1 draw
(`GenerateFinals` + `CreateBalancedTree` + `treeAdjustment`/`ApplyPoolAdjustments` +
`buildBracketFromLeaves`'s ID and court assignment), plus a new frozen copy for every
future placement change, plus a dispatch branch that someone must remember to add. It
also protects only the changes someone thought to version. Persisting the template
removes the dependency entirely: the resolver stops being a function of the draw
algorithm at all, for this transition and every future one. It also removes a full
bracket rebuild from a path that runs on **every pool-match completion**.

**Legacy brackets.** The absence of the persisted placeholders IS the version marker,
so no separate version field is needed: a bracket that still holds pool placeholders in
its live sides and carries no `placeholderA/B` was drawn pre-Phase-4. Handle it one of
two ways, decided when Phase 4 is designed:

- **Preferred:** keep ONE frozen `generateFinalsV1` template builder for a single
  release, used only when the persisted placeholders are absent, and backfill-and-save
  the fields on first load. Bounded, and the frozen copy is deleted the release after.
- **Acceptable fallback:** refuse to resolve such a bracket with an actionable error
  telling the operator to discard the draw (`DELETE /api/competitions/:id/draw`) and
  regenerate. Acceptable only because bc-draw already requires Phase 4 to land
  **between events**; it is a bad outcome for anyone who upgrades mid-event.

Note that Phase 3 is behaviour-preserving (zero golden-file diff), so this hazard does
**not** apply to it. It applies to Phase 4 alone, which is why bc-draw groups every
shape-affecting rule into that single phase: the migration is paid exactly once.

## Extrapolations the operator should confirm

Nothing here is open: every rule in this document is decided and implementable. These
five defaults are the ones that go **beyond** what the three EKC sheets show, so they
are the ones where a later operator ruling is most likely. Each line states what would
change if the operator rules differently.

- **D3, 3rd-place placement.** EKC never shows 3 qualifiers; if the operator prefers a
  different quarter for the 3rd, the 4-court involution (A->D, B->C, C->B, D->A) and the
  2-court partner-half rule change, and D5's rotation table changes with them.
- **D4, the even split beyond the sheets.** The sheets show blocks up to 13 occupants. From
  14 up, and for rank mixes no sheet prints, the same split is carried on with the smaller
  half on top. A different choice of the larger half moves who starts later, never how
  many wins anyone needs beyond the one-win difference.
- **D5, 4th and later qualifiers.** EKC never shows more than 2 qualifiers; a different
  rotation changes only draws with `poolWinners >= 3`, and would require the Phase 1
  golden file's 3- and 4-qualifier cases to be regenerated rather than merely rerecorded.
- **D6, 1+3 / 2+4 seed grouping.** Reverting to the conventional 1+4 / 2+3 grouping
  changes the semifinal pairings from 1 v 3 and 2 v 4 to 1 v 4 and 2 v 3, and swaps
  which court seeds 3 and 4 land on; nothing else in the draw moves.
- **D7, constraint-drop order.** If the operator would rather relax "distinct halves"
  before "distinct quarters", or protect the lowest seed instead of the highest, only
  under-constrained configurations change; every configuration that can satisfy D6 in
  full is unaffected.

## Out of scope

- **Deriving seeds from previous-edition results.** The operator supplies the 4 seeds
  and their order (R1).
- **Tied seed ranks (joint 3rd).** `domain.ValidateSeedAssignments`
  (`internal/domain/seed.go:41`) and `helper.ApplySeeds` (`internal/helper/seed.go:420`,
  rejection at `:444`) both reject duplicate ranks; with the operator choosing the
  order this stays as it is.
- **Knockout-only (non-pool) brackets**, which use `StandardSeeding` and are unaffected
  by R2-R7. R8 and R9 **do** apply to them and must be checked, since `TreePageLayout`,
  `SubdivideTree` and the court allocation are shared.
- **Keeping dojo-mates apart.** The rules here place pool finishers (Pool A's 1st, Pool
  B's 2nd) and never look at a competitor's dojo. Dojo-mates are kept apart when the
  pools are filled (`internal/helper/pool_distribution_tree_aware.go`). Seeds are placed
  first (R2), and no later step trades them to another pool; only a seed beyond the number
  of pools looks at dojo. Everyone else is placed one at a time, towards the part of the
  knockout that holds the fewest of their dojo (`assignUnseededByDojoTree`). A last pass
  then exchanges unseeded competitors between pools where that spreads a dojo more evenly
  or has dojo-mates meet later (`improveDojoMeetings`). Different pools come first: a swap
  that leaves fewer pairs of dojo-mates sharing a pool is taken even when dojo-mates then
  meet earlier in the knockout. Any other swap may not make a dojo's first meeting between
  pool winners earlier. Both steps read the knockout from a
  draw of unfilled pools, made by the builders that make the real one
  (`draw_qualifier_paths.go`), so a change to the layout here reaches them.
  - That draw holds the seeds, as the real one does: the byes go to the best-seeded pools,
    so without the seeds a pool would be given a place it does not get.
  - It is not a guarantee. A dojo with more members than there are pools
    has to share one, and a meeting through a crossed 2nd (R4) is best effort. Seeds stay
    in their pools and pools keep their size, so in rare draws, mostly with few dojos or more
    seeds than pools, at least one more pair has to share. No other way to fill the pools around the seeds has fewer pairs sharing:
    where no swap of two helps, three or more competitors move round a ring (`sharingRing`).
  - The user guide describes it in `docs/user-guide/organisers/pool-draw.md`.
- **Pool Draw and Pool Matches sheet layout.** Pool composition logic is unchanged;
  Phase 2a realigns the engine to the CLI's existing convention rather than inventing a
  new one.
