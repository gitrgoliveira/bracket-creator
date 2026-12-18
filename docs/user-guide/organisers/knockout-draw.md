# The knockout draw

In a competition with a pool phase, the knockout bracket is not redrawn once the pools finish. It is built when you generate the draw. Every qualifier has a place in the knockout before a single pool match is played, and the app does not save a draw where one is missing. The preview shows you which pool feeds which slot.

This page explains how those slots are worked out, so you can verify a bracket before publishing it. For the phase before this one, how the pools themselves are drawn, refer to [The pool draw](pool-draw.md).

It describes the **Pools + Knockout** format, pools followed by a knockout. A **Knockout only** competition has no pool finishers to place, so it seeds competitors into the bracket directly. The shiai-jo pages and the [shiai-jo count rule](#how-many-shiai-jo-a-competition-can-use) still apply to it.

## How many qualify from each pool

The rest of this page assumes you already know how many competitors each pool sends up. This section is about where that number comes from.

By default, every pool sends the same number of qualifiers, set by **Winners per pool** in competition setup. **Pool size is a** can be set to **maximum** or **minimum**. With a minimum, pools can come out different sizes, one or more players over it.

**Winners per pool** can be at most **Players per pool**, or one more than that when the pool size is a minimum, because a pool can then hold one extra player. In that mode, two further options let some pools send an extra qualifier instead of leaving the difference as byes. Choose between the three under **Knockout qualifiers** in a **Pools + Knockout** competition. The app shows what each one gives for your number of people, and the knockout it makes. Refer to [Knockout qualifiers](run-tournament.md#knockout-qualifiers).

### Standard

Every pool sends the same top-N; the bracket is padded with byes.

![Standard: every pool sends its winner and the bracket is padded with byes](../../screenshots/qualifiers-standard.svg)

Every pool sends the same number of qualifiers. If those qualifiers don't fill every bracket slot, the rest are byes, allocated as described in [Byes](#byes). This is the default, and the only option available when pool size is set to a maximum.

### Oversized send +1

Same pools; 4-person pools send their top 2 (at the default minimum of 3; in general, any pool larger than the minimum sends one extra).

![Oversized send +1: the 4-person pool also sends its second place, which fights in the first round](../../screenshots/qualifiers-oversized.svg)

A pool with more members than the minimum pool size sends one additional qualifier, on top of the usual number. The extra qualifier is placed in a different part of the bracket from its own pool's other qualifier. It fights in the first round wherever there is a place for it. This offsets the extra pool matches that pool's members had to play to qualify.

The [oversized-pool bye priority](#byes) does not apply under this option. Being oversized earns a pool's winner no priority for an ordinary bye; the extra qualifier is the pool's compensation instead.

It takes **Winners per pool** of 1 or 2. The rest of this section is about 1; refer to [With two winners per pool](#with-two-winners-per-pool) for 2. It works on a single shiai-jo as well as on several:

- Where there is more than one shiai-jo, the extra qualifier is drawn onto a neighbouring one.
- Where there is only one, it stays in that shiai-jo's bracket but in the opposite half from its own pool's winner.

On one or two shiai-jo, the two qualifiers from the same pool can only meet in the final. On four or more, neighbouring shiai-jo share a half of the bracket, so the two can meet earlier: from the semi-finals on four, from the quarter-finals on eight, and from the round before that on sixteen.

The extra qualifiers take the first-round places of the block they are in. When that block has fewer such places than extras, those left over start in the second round, alongside the pool winners. None of them needs fewer wins than a pool winner in the same block.

Versions 2.0.0 to 2.8.0 could leave pool winners out of a knockout drawn with this option. Refer to [When a knockout leaves people out](run-tournament.md#when-a-knockout-leaves-people-out).

### Fit the knockout

Pools sized to fill the bracket: no byes, except at a few small sizes.

![Fit the knockout: the same entrants cut as fewer, fatter pools so the bracket fills exactly](../../screenshots/qualifiers-fit.svg)

Pool sizes are chosen so that pool winners, plus a handful of drafted second places, exactly fill the bracket. Nobody gets a bye, and every qualifier fights in the first round, except at the [few sizes with a bye](#sizes-that-carry-a-bye). Most draws studied from the sport's largest international championships fill their bracket this way.

The drafted second places come from your **seeded pools, in seed order**. A pool larger than the minimum can also supply one when there are not enough seeds. Seeding therefore does more under this option than place your favourites. It decides which pools send a second qualifier, and it can change how the pools are cut. A drafted second place is always placed in the opposite half of the bracket from its own pool's winner. The two can only meet again in the final.

To make that possible, the draw can move the larger pools to other places on the sheet. It can also give a later shiai-jo one pool more than an earlier one, so that both halves of the bracket have enough second places to send.

At some sizes, pools of the minimum size and one more cannot supply enough second places. The draw then makes one pool fewer and the pools bigger, so that the bracket still fills. As few pools as possible go two over the minimum. For example, 33 entrants at a minimum of 3, with no seeds, make seven pools of 4 and one of 5. The eight winners fill a bracket of eight. A pool two over the minimum is this app's own rule, not one taken from a championship draw.

Small fields that do not divide into pools of the minimum size or one more also go further over it. For example, 11 entrants at a minimum of 4 make a pool of 6 and a pool of 5.

It takes **Winners per pool** of 1 or 2, and needs enough entrants for two pools. One pool has no knockout to fill, so the app refuses that draw and says what to change. This section is about one winner per pool; refer to [With two winners per pool](#with-two-winners-per-pool) for 2.

#### Sizes that carry a bye

A few small sizes cannot fill the bracket without a pool three over the minimum. They get a bye instead, given out as described in [Byes](#byes). With no seeds, a minimum pool size of up to 8, and up to 250 entrants, they are:

| Minimum pool size | Entrants | Byes |
|---|---|---|
| 5 | 15 | 1 |
| 6 | 18 | 1 |
| 7 | 21 and 37 | 1 |
| 8 | 24 and 42 | 1 |
| 8 | 41 | 2 |

Larger minimums have more such sizes. Seeds can remove them, because a seeded pool can send its second place. Minimum pool sizes of 2, 3 and 4 have no such size.

### With two winners per pool

**Oversized send +1** and **Fit the knockout** also work with **Winners per pool** set to 2. Every pool then sends its winner and its runner-up, and the extra qualifiers are **third places**:

- **Oversized send +1**: each pool larger than the minimum also sends its third place.
- **Fit the knockout**: the pool sizes are chosen so that winners, runners-up and some third places fill the bracket. The third places come from seeded pools first, then from pools larger than the minimum.

Winners and runners-up stay in the half of the bracket Standard gives them. Who they meet first, and who has a bye, can differ. A third place goes into a quarter of the bracket that holds neither of its own pool's other qualifiers. Where the bracket has four quarters, two competitors from one pool can therefore meet no earlier than the semi-finals. In the first round, a third place faces a pool winner where there is one to face, and otherwise a runner-up. In a few larger draws, no winner or runner-up is left to face, and two third places meet in the first round.

Under **Oversized send +1**, the extra third places can make the bracket one round longer. For example, 26 entrants at a minimum of 3 make eight pools. Their 16 winners and runners-up would fill a bracket of 16, but two third places make it a bracket of 32.

Under **Fit the knockout**, no pool is made more than two over the minimum to save a bye. Where that cannot fill the bracket, it gets the fewest byes it can. A minimum of 2 never needs one. At a minimum of 3, with no seeds and up to 160 entrants, only 21, 41, 42 and 81 to 85 entrants do. Larger minimums have more such sizes.

Three or more winners per pool work with Standard only.

### Worked examples: how many qualify

These figures are taken directly from the generator, at a minimum pool size of 3.

#### 11 entrants, 2 shiai-jo

| Mode | Pools | Qualifiers | Bracket size | Byes | Rounds |
|---|---|---|---|---|---|
| Standard | 3 | 3 | 4 | 1 | 2 |
| Oversized send +1 | 3 | 5 | 8 | 3 | 3 |
| Fit the knockout | 3 | 4 | 4 | 0 | 2 |

Two of these three pools hold four competitors, so under Oversized send +1 both send a second qualifier. Five qualifiers need an eight-slot bracket, which costs three byes and an extra round. Fit the knockout reaches the same three pools but drafts only one second place. That is what keeps the bracket at four slots with no byes. Standard sends only the three pool winners.

#### 104 entrants, 4 shiai-jo

| Mode | Pools | Qualifiers | Bracket size | Byes | Rounds |
|---|---|---|---|---|---|
| Standard | 34 | 34 | 64 | 30 | 6 |
| Oversized send +1 | 34 | 36 | 64 | 28 | 6 |
| Fit the knockout | 32 | 32 | 32 | 0 | 5 |

At this size, two of the 34 pools are oversized. Oversized send +1 keeps all 34 pools and adds their two extra qualifiers. That shrinks the bye count from 30 to 28 without changing the bracket size. Fit the knockout instead forms 32 pools rather than 34. That happens to be a power of two on its own, so no second places need drafting. Byes drop to zero, with a smaller, one-round-shorter bracket.

## Shiai-jo blocks

Each shiai-jo gets its own block of the bracket, and it gets exactly one. Pools are allocated to shiai-jo in order: the first pools to shiai-jo A, the next to B, and so on. Refer to [Pools onto shiai-jo](pool-draw.md#pools-onto-shiai-jo) for how many each one runs. The qualifiers from those pools fill that shiai-jo's block. On fewer than four shiai-jo, and with two or more qualifiers per pool, that block is subdivided further so the draw keeps the shape a larger competition would have. Refer to [One or two shiai-jo](#one-or-two-shiai-jo).

A block is a real branch of the bracket, not just a run of names printed next to each other. Everything inside a block plays itself out and produces one survivor, and that survivor then meets the survivor of another block. This is what makes a shiai-jo's pages self-contained. An official running shiai-jo C can pick up the pages for shiai-jo C, and every match printed on them belongs to shiai-jo C.

## Partner shiai-jo, and which qualifiers cross

Shiai-jo pair up, and partners sit in **opposite halves** of the draw. On four shiai-jo the pairs are **A with C** and **B with D**. That puts A and B in one half and C and D in the other.

Within each pool:

- The **pool winner stays** in its own shiai-jo's block.
- The **runner-up crosses** to the partner shiai-jo's block, which is in the other half of the draw.
- A **third qualifier crosses further**, to a block belonging to the other pair of shiai-jo, in the half that does not hold the pool winner.

Crossing is what keeps two competitors from the same pool apart. They have already met once in the pool, so the draw pushes their rematch as late as the shape allows.

### One qualifier per pool

Nothing crosses. Every qualifier is its own shiai-jo's pool winner and stays in that shiai-jo's block. The first-round matches are therefore between pools of the **same** shiai-jo. That is the correct result, not an oversight: with one qualifier per pool there is no second competitor from the same pool to keep away.

### Two qualifiers per pool

Winners stay, runners-up cross to the partner shiai-jo. Because partners are in opposite halves, a pool's winner and its runner-up land in different halves and **can only meet in the final**.

### Three qualifiers per pool

Winners stay, runners-up cross to the partner, and the third qualifier crosses to the other pair of shiai-jo. All three land in different quarters of the draw. The winner is alone in its half, so it can still only meet either of the others in the final. The runner-up and the third qualifier share the other half. They can meet no earlier than that half's semi-final.

Beyond three qualifiers per pool the same rotation continues. A draw only has four quarters, though, so from the fifth qualifier onward two of a pool's qualifiers must share one. The draw still separates them as far as it can.


### One or two shiai-jo

From two qualifiers per pool upwards, a competition on fewer than four shiai-jo does not get a simpler draw. Its pools are split in two. Each of those splits in two again where there are enough qualifiers, until the bracket is divided into **blocks that act as partner shiai-jo**. Within each block, winners stay and runners-up cross to its partner, exactly as they would on four real shiai-jo. A third or fourth qualifier crosses to one of the other two, as it would there too. On two shiai-jo each shiai-jo owns its share of those blocks. On one shiai-jo the single shiai-jo owns all of them.

A one-shiai-jo competition and a two-shiai-jo one with the same pools and the same number of qualifiers therefore get the same draw. They have the same first-round matches and the same byes. Against four shiai-jo the match is close but not exact. Pools are allocated to shiai-jo before the draw is built, and that allocation does not always divide the same way. Six, ten or fourteen pools split five and five across two shiai-jo but three, three, two and two across four. That puts a different pool in the first half.

Two things limit the splitting:

- A block is only split again while every block would still hold two competitors on average. A block left holding a single competitor gets a bye whatever the order in [Byes](#byes) says. A bye handed out by the shape of the split, rather than chosen, is not one the draw should be creating.
- The splitting is done by repeated halving rather than by cutting the pool list into four in one go. That way the two halves of the draw stay the ones a two-shiai-jo competition would have.

At **one qualifier per pool** nothing is split at all. Nothing crosses between shiai-jo when each pool sends up a single competitor. There is no partner structure to imitate, so each shiai-jo's block is left whole. That also lets the byes be chosen from every pool winner on that shiai-jo rather than half by half.

Partnering is also part of why the number of shiai-jo a competition uses is restricted. That restriction has its own section: [How many shiai-jo a competition can use](#how-many-shiai-jo-a-competition-can-use).

### When a block runs short

Structure comes first. A shiai-jo with fewer pools than the ones crossing into it ends up with a block short of home pool winners, filled out by crossed-in qualifiers. Two of those can come from the same shiai-jo and meet each other in the first round. The draw accepts that rather than breaking a block apart to avoid it. The third [worked example](#seven-pools-two-qualifiers-per-pool-four-shiai-jo) shows it happening.

The same applies to the depth of a block. When blocks that merge into the same match have different depths, the shallower slot goes to the shiai-jo with the fewest pools, then the fewest entrants, then the earliest shiai-jo letter. That shiai-jo's occupants had the smallest field to qualify from. The shallower path evens out the number of matches on the way to the final. It is worked out automatically and is not a random draw.

## How many shiai-jo a competition can use

A competition must be assigned **1, 2, 4, 8 or 16 shiai-jo**, which is to say a power of two. Every other count is refused, including even counts such as 6 and 10.

The reason is the block structure described in [Shiai-jo blocks](#shiai-jo-blocks). The draw gives each shiai-jo its own block of the bracket, and the blocks merge in pairs. Two blocks produce one survivor between them, those survivors pair off again, and so on until one is left. The count therefore has to halve cleanly all the way down, and only 1, 2, 4, 8 and 16 do.

Six shiai-jo shows why being even is not enough on its own. Six blocks pair off into three survivors, and three cannot pair off again. One of them would reach the final having fought a round fewer than the other two, purely because of how many blocks there were. Four blocks become two, and two become one, with no such gap.

16 is the highest count. It is also the most shiai-jo a tournament can have, so 32 is out of reach.

The rule applies to the formats that build a knockout bracket, which are mixed and knockout. League and Swiss competitions produce no bracket to merge, so they can use any number of shiai-jo the tournament has.

It is a rule about one competition's allocation, never about your venue. A hall with three shiai-jo is perfectly normal and runs its competitions on 1 or 2 of them. Refer to [Assigning shiai-jo](run-tournament.md#assigning-shiai-jo) for how that works in practice. It also covers what happens to a competition that was saved with a count the rule does not allow.

The count you assign is also not always the count the draw uses. A competition is never drawn onto more shiai-jo than it has pools. A larger allocation steps down to the largest allowed count that fits, without an error and without a warning. For example, seven pools assigned eight shiai-jo run on four. Refer to [If you assign more shiai-jo than the competition has pools](run-tournament.md#if-you-assign-more-shiai-jo-than-the-competition-has-pools).

## Dojo-mates in the first round

In a **Knockout only** competition, the draw avoids opening with two competitors from the same dojo. After the places are worked out, it checks each first-round match. Where the pairing is between two members of one dojo, it exchanges one of them with a competitor elsewhere in the draw. It chooses a partner as far away as the shape allows, so the two meet as late as possible rather than merely not first.

There is no pool phase to separate dojo-mates beforehand, and the draw follows the order your roster is in. Rosters are usually entered a dojo at a time, and without this the first round can be almost entirely dojo against dojo.

Two things it never does:

- It does not move a **seeded** competitor. Seed places are worked out from the ranks you set, and a shared dojo is not a reason to override them.
- It does not force an exchange that would create the same problem somewhere else. Where the draw is too tight to fix a pairing, the pairing stands.

A **Pools + Knockout** bracket gets no such check. Dojo-mates are kept apart only when the pools are filled, and that is not a guarantee: two can still meet in the first round. Refer to [The pool draw](pool-draw.md) for how that works.

## Review the draw

Once a knockout draw is ready, the competition's **Overview** shows a **Draw review** card. Its **Dojo separation** table has one row for every pair of competitors from the same dojo, with the earliest round where they can meet:

- In a **Knockout only** competition, that is the match where the two competitors' first-round places join, so **Quarterfinals** means they cannot meet before the quarterfinals, whoever wins.
- In a **Pools + Knockout** competition, it is the earliest meeting over every place their two pools send up, or **Share Pool C** when they are in the same pool. Refer to [Review the draw](pool-draw.md#review-the-draw) in the pool draw.

If a pairing is wrong, take one of the swaps the card suggests. In a **Knockout only** competition you can also click **Swap competitors on the Bracket** on the card (or turn on **Swap competitors** on **Bracket (preview)**) and tap the two names. A **Pools + Knockout** bracket has no swap mode, because before the pools are fought its places are pool places, such as Pool A-1st, not competitors: swap on **Pools (preview)** instead.

A knockout swap trades the competitors of two first-round places. The competitor goes, with their check-in and, for a team, its saved lineups; the place stays, with its number, its match, its shiai-jo and its time, as described in [Competitor numbers](#competitor-numbers). A [bye](#byes) belongs to the place too, so a competitor swapped into a place with a bye gets the bye, and the check panel names who gains or loses one. A seeded competitor is never swapped: seeds keep the places the seeding gave them, and the swap mode shows them grey.

The app shows what every swap does before it makes it, and swaps are possible only until the first result is recorded. Refer to [Review the draw](run-tournament.md#review-the-draw) for the whole workflow.

## Competitor numbers

A **Knockout only** competition numbers its competitors the same way a pooled one does, down the bracket instead of pool by pool. Refer to [Competitor numbers](pool-draw.md#competitor-numbers) for the pooled-format rule (mixed and league).

Numbers are assigned when the draw is generated, not before: nothing is shown while the competition is still in setup, whatever prefix you have set. Once the draw runs, each competitor's number follows their position in the bracket. The bracket is read from the top of the tree to the bottom, one shiai-jo's block at a time, starting with the first. A bye takes no number, so numbering stays sequential rather than skipping a slot for it. A competitor excluded from the draw (for example, not checked in) carries no number either.

Discarding the draw removes the numbers along with it, exactly as it does for a pooled competition. Generating a fresh draw assigns them again from the new bracket. Changing the number prefix relabels every competitor immediately, with no need to regenerate the draw.

Everything else about the prefix works the same as the pooled-format rule. You can set your own or leave it blank to derive one, and you can change it at any time. The printed tags carry these numbers the same way, with a reprint needed after a prefix change. When the prefix is more than one character, the printed tags and the Names to Print cards show the prefix above the rest of the number, for example KO above 20. A one-character prefix stays on one line, for example K20.

## Byes

Byes are decided **inside each block**, never across the draw as a whole.

- A block whose size is a power of two (2, 4, 8, 16, 32 and so on) fills its slots exactly and gets **no bye at all**, whatever seeds you have set. There is nothing to award.
- Any other block is **split as evenly as its number allows**, and each half is split again, as the European Championship sheets do it. Some competitors then start one round later than the others, and nobody starts two rounds later.
- The number who start later is the number of empty slots. A block of six sits in eight slots, so two start in the second round and four fight in the first.

Inside a block, then, **nobody needs more than one win more than anyone else** to come out of it. With 17 pools on one shiai-jo and one qualifier each, 15 pool winners need four wins for the title. The two who meet in the first round need five. The blocks themselves can hold different numbers, so two shiai-jo can still differ, as the [first worked example](#18-pools-one-qualifier-per-pool-four-shiai-jo) shows.

The later starts go to pool winners, in this order:

1. The winner of a **seeded pool**, taking the seeds in the order you set them (seed 1 first).
2. The winner of an **oversized pool**, meaning any pool larger than the smallest pool in the competition, largest first, then in pool order.
3. The winner of **any remaining pool**. Pools stand in order down the block, and the even split decides which of their places start later. If one of those places would go to a runner-up, the first pool winner in this list who would otherwise fight in the first round takes it. That winner can then stand out of pool order on the bracket.

The second criterion is fatigue compensation. In a round-robin pool of four, a competitor fights three matches to qualify, where a pool of three fights two. A knockout bye evens out both the total match count and the rest between matches. It ranks below seeding because seeding protects the competitive shape of the draw, which matters more. Two cases leave it out. A block of 9 to 16 pool winners stands in pool order, as it does on the championship sheets. Under **Oversized send +1**, and under **Fit the knockout** with two winners per pool, the extra qualifiers take its place. A third case follows the order above only in part. With two winners per pool, a block of five or six in the lower part of its half of the bracket follows the championship team sheets, unless it holds a third qualifier. If such a block has three pool winners, the byes go to the first and third of them in the order above. If the second won a seeded pool, it takes the third's bye.

With one exception, the first criterion holds everywhere: the winner of a seeded pool never needs more wins than the winner of an unseeded pool in the same block. The exception is **Oversized send +1** on one shiai-jo with three seeds, in a draw of 55, 62, 69, 76, 83 entrants and so on, every size seven players higher than the last. Those draws have 7 pools, 6 of them one player larger than the smallest, and the smallest pool holds 7 players or more. There, the third seed's pool sends no extra qualifier, and the third seed may need one more win than an unseeded winner.

A block does not have to hold a pool winner. From two qualifiers per pool upwards there are more qualifiers than there are pools. A block can then be filled entirely by qualifiers that crossed in from other shiai-jo. Its byes then go to the best of those instead: runners-up first, ranked by their own pool's place in the bye order, then third qualifiers. The same thing happens where a bye lands in a part of a block that holds no pool winner. It can also happen because keeping a pool's own qualifiers apart outranks this order.

Every match is placed in the round its distance from the final gives it, as the European Championship sheets print them. So in a block of five only two competitors fight in the first round. One of the other three has the bye and meets that winner. The remaining two meet each other in the same round, both one step from the block's final. None of the three appears in the first column. The Bracket page shows each of them first in the match they fight. There is nothing for you to choose.

![The Bracket page for a knockout of five competitors on one shiai-jo. The Quarterfinals column holds only the one first-round bout, M1. In the Semifinals, M2 is between two competitors who start there, and M3 puts the third against the winner of M1, whose line joins the row the winner will fill. The Final is M4.](../../screenshots/knockout-bracket-five.png)

!!! note "Empty slots are not the same as byes"
    A bracket is drawn on a power of two, so a block of five competitors sits in eight slots. One of those competitors is awarded the bye. The remaining empty slots pair off with each other and are never printed; the two competitors beside them simply start a round later.

## Seeding

You choose the seeds and their order. The tool never derives them from previous results, and it never accepts two competitors on the same rank. Set them in the seeding panel described in [Adding participants](run-tournament.md#adding-participants), or pass a seeds file to the command line.

The ranks you set must run from 1 with no number missing. You can type them in any order, so setting seed 4 before seed 1 is fine, and the panel saves it as you go. However, a seeding left with a hole in it does not draw. While one is incomplete the panel shows which ranks are still unset. The **Generate draw** and **Start competition** buttons stay disabled until you either fill them in or clear the seeds. If you start the draw from another screen, or through the API, it is refused with the same list of missing ranks.

Seeds are placed so the top of the draw is spread as widely as the shape allows:

- Seeds **1 and 3** land in one half of the draw, seeds **2 and 4** in the other.
- Each of the four sits in its **own quarter**.
- Subject to that, they sit on different shiai-jo, and always in different pools.

So if the seeds hold, the semi-finals are **seed 1 against seed 3** and **seed 2 against seed 4**.

!!! note "This differs from the common seeding convention"
    Many published seeding tables pair 1 with 4 and 2 with 3, giving semi-finals of 1 v 4 and 2 v 3. This tool pairs 1 with 3 and 2 with 4. Under both conventions seeds 1 and 2 are in opposite halves and can only meet in the final. If you compare an output against a standard seeding table, expect this difference; it is intended.

Fewer than four seeds is a normal configuration, and so is none at all. The rule applies to whichever ranks you have set, in rank order. With three seeds one quarter has no seed in it. With no seeds the draw is built from crossing and block shape alone. A competition without seeds produces no warning.

Some configurations cannot satisfy every constraint at once. One example is four seeds on a single shiai-jo with five pools and two qualifiers each, where seeds 1 and 4 share a quarter. The draw always happens: the deepest constraint that cannot be met gives way, for the lowest-priority seed first. You are told what was relaxed. The competition page shows a banner, **Seeding: the draw could not honour every rule**, and the command line prints the same as a `Warning:` line. If you set more seeds than there are pools, the surplus ranks are ignored with a warning rather than refused. Those competitors share a pool with a better seed.

Seeding also decides who receives a bye, as described in [Byes](#byes).

## Tree pages, one set per shiai-jo

The Excel tree sheets are split so that each shiai-jo's pages stand on their own. The page count is always the number of shiai-jo multiplied by **1, 2 or 4**. A shiai-jo gets one page when a block fits on a page, and two or four pages when it does not. A page holds up to 16 places. Because the shiai-jo count is itself 1, 2, 4, 8 or 16, the page count always doubles cleanly too: 1, 2, 4, 8 and so on.

Every shiai-jo therefore gets the same number of pages, and every page is a genuine branch of the bracket. An official can take the pages for their own shiai-jo and have a complete, printable bracket in hand. A block larger than the rest never causes an error; it just means every shiai-jo gets more pages.

The `--single-tree` option on the command line overrides all of this and prints the whole bracket on one page. Refer to [create-pools](../commands/create-pools.md).

## Worked examples

These three examples show the shapes the rules produce. In each of them the qualifiers are written as pool numbers, so "pool 2" means the competitor who qualified from pool 2.

### 18 pools, one qualifier per pool, four shiai-jo

Pools are allocated in order: 1 to 5 on shiai-jo A, 6 to 10 on B, 11 to 14 on C, 15 to 18 on D.

| Shiai-jo | Pools | First match of each competitor |
|---|---|---|
| A | 1 to 5 | Pool 1 byes; 2 v 3 (first round); 4 v 5 (second round) |
| B | 6 to 10 | Pool 6 byes; 7 v 8 (first round); 9 v 10 (second round) |
| C | 11 to 14 | 11 v 12; 13 v 14 (both second round) |
| D | 15 to 18 | 15 v 16; 17 v 18 (both second round) |

What this shows:

- **Nothing crosses at one qualifier per pool.** Every one of these matches is between two pools of the same shiai-jo.
- **Only two matches are in the first round.** Rounds count back from the final, so the A and B half is one round deeper. The competitors in 4 v 5, 9 v 10 and everything on C and D start one round later, as in [the block of five above](#byes).
- **Byes are a property of the block, not of the seeding.** Shiai-jo A and B hold five pools each, which do not fill eight slots, so each grants a bye. Shiai-jo C and D hold four each, which fill four slots. On C and D nobody receives a bye, however the seeds are set.
- **Blocks can differ in depth even on four shiai-jo.** A five-pool block needs three rounds to produce its survivor where a four-pool block needs two. The A and B half of the draw is therefore one round deeper than the C and D half.

### Seven pools, one qualifier per pool, four shiai-jo

Pools split 2 / 2 / 2 / 1. Shiai-jo A holds pools 1 and 2, B holds pools 3 and 4, C holds pools 5 and 6, D holds pool 7. No pool is seeded.

- Pool 1 v pool 2 on shiai-jo A, and pool 3 v pool 4 on shiai-jo B. Those two winners meet in the first semi-final.
- Pool 5 v pool 6 on shiai-jo C. The winner goes through to the second semi-final.
- Pool 7, the only pool on shiai-jo D, byes straight into that second semi-final.

What this shows:

- **Unequal pools per shiai-jo are normal.** The A and B half of the draw holds four competitors, the C and D half holds three.
- **The bye belongs to the block.** Shiai-jo D's block holds one competitor, who has nobody to fight there, so it carries the draw's only bye. Seeds do not move it.
- **The last shiai-jo has the fewest pools.** The earlier shiai-jo take one pool more when the pools do not divide evenly, so seven pools on four shiai-jo split 2 / 2 / 2 / 1. The occupant of shiai-jo D reaches the semi-final without playing, while every other pool winner plays a match first.

### Seven pools, two qualifiers per pool, four shiai-jo

Pools split 2 / 2 / 2 / 1. Shiai-jo A holds pools 1 and 2, B holds pools 3 and 4, C holds pools 5 and 6, D holds pool 7. Pools 3 and 7 are seeded.

| Block | First round | Competitors in the block |
|---|---|---|
| A | 1st of pool 1 v 2nd of pool 5; 1st of pool 2 v 2nd of pool 6 | 4 |
| B | 1st of pool 3 byes; 1st of pool 4 v 2nd of pool 7 | 3 |
| C | 1st of pool 5 v 2nd of pool 1; 1st of pool 6 v 2nd of pool 2 | 4 |
| D | 1st of pool 7 byes; 2nd of pool 3 v 2nd of pool 4 | 3 |

Partners are A with C and B with D, so the halves of the draw are A plus B, and C plus D.

What this shows:

- **Winners stay, runners-up cross to the partner.** Shiai-jo A's pools send their runners-up to block C, and shiai-jo C's pools send theirs to block A. Shiai-jo B's pools send theirs to block D, and shiai-jo D's single pool sends its runner-up to block B.
- **A pool's two qualifiers can only meet in the final.** The winner of pool 1 is in block A, in the first half. The runner-up of pool 1 is in block C, in the second half.
- **Byes follow block size, then seeding.** Blocks A and C hold four competitors, so neither has a bye. Blocks B and D hold three, so each has exactly one, and both go to a seeded pool's winner.
- **Structure comes before preference.** Shiai-jo D has a single pool, so block D is short of home pool winners and is filled by crossing. Two runners-up from shiai-jo B's pools therefore meet each other in the first round. The draw accepts this rather than moving one of them out of the block.

## What you control, and what the draw decides

| You decide | The draw decides |
|---|---|
| Which shiai-jo the competition runs on, and how many | Which block belongs to each shiai-jo, and which shiai-jo are partners |
| Pool sizes and how many qualify from each pool | Which qualifiers cross, and into which block |
| The seeds and the order you rank them in | Which quarter each seed lands in, and which competitor receives a bye |

Everything the draw decides is worked out the same way every time. Regenerating a draw with the same roster, the same shiai-jo and the same seeds produces the same bracket. Check it in the [draw preview](run-tournament.md#draw-preview) before you start the competition. To move two competitors, swap them as described in [Review the draw](#review-the-draw). For anything else, discard the draw, change the inputs, and generate it again.
