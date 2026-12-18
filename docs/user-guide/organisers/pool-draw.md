# The pool draw

In a competition with a pool phase, generating the draw decides which pool every competitor fights in. This page explains how those places are worked out. With it you can check a pool sheet before you publish it and answer questions about it at the desk.

The same rules apply to team competitions, with each team placed as one entrant. For what happens after the pools, which pool feeds which knockout slot, refer to [The knockout draw](knockout-draw.md).

## What the draw starts from

The draw itself is deterministic: the same entrants, in the same order, with the same settings, always produce the same pools. Any randomness happens before the draw, and you control it:

- The **tournament app** draws from the participant list as it stands. Use **Shuffle unseeded** in the participants panel to randomise unranked positions first if you want a random order. Refer to [Adding participants](run-tournament.md#adding-participants). Until the list has been shuffled, the competition's **Export & print** tab warns that the draw follows the order the names were entered in. When at least one participant is checked in, only checked-in participants join the draw. Refer to [Check-in workflow](run-tournament.md#check-in-workflow).
- The **command line** shuffles the entry list before drawing, so two runs over the same file produce different pools. Pass `--determined` to skip the shuffle and draw in file order. Refer to [create-pools](../commands/create-pools.md).

## How many pools, and their sizes

**Pool size** in competition setup is either a maximum or a minimum, and the two modes divide differently:

- **Maximum players per pool**: the entrant count is divided up, rounding the pool count upwards. The entrants are then spread as evenly as possible. With 22 entrants and a maximum of 4 you get six pools: four of 4 and two of 3.
- **Minimum players per pool**: the entrant count is divided down, so every pool reaches the minimum and no extra pool opens for the remainder. The players left over join existing pools, one each. With 22 entrants and a minimum of 4 you get five pools: three of 4 and two of 5.

Where the differently sized pools end up on the sheet is decided by the shiai-jo arrangement in [Pools onto shiai-jo](#pools-onto-shiai-jo), not by size. Do not expect the larger pools to be listed first.

Two settings are refused rather than drawn:

- A minimum pool size larger than the entrant count cannot form a single pool.
- A **Pools + Knockout** competition whose entrants would form only one pool is refused when you start it. One pool with a two-competitor final is a league in all but name.

Both refusals name the entrant count and the pool size. Both are resolved the same way: reduce the pool size, add entrants, or change the format to League.

The **Fit the knockout** qualifier option chooses its own pool count so that the qualifiers fill the bracket. Refer to [How many qualify from each pool](knockout-draw.md#how-many-qualify-from-each-pool). Which pool each competitor lands in still follows the rules in [Who lands in which pool](#who-lands-in-which-pool).

## Who lands in which pool

**Seeded competitors** are placed first, in rank order, each in a different pool while there are enough pools. As far as the shape allows, they also sit on different shiai-jo and at opposite ends of each shiai-jo's set of pools. Where a configuration cannot satisfy every constraint, the deepest one gives way. The draw tells you which: a banner on the competition page, or a `Warning:` line from the command line. [Seeding](knockout-draw.md#seeding) describes how far apart the draw keeps them. Their dojos are recorded before anyone else is placed.

With more seeded ranks than pools, the extra seed first looks for a pool with no other seed in it. There is one when check-in has dropped a seeded competitor from the middle of the sequence. Otherwise, as with five seeds over four pools, the extra seed has to share. It takes the next pool with room whose seeds come from other dojos, or any pool with room when there is none. The draw then ignores its rank and warns you. Once placed there, it stays: nothing later in the draw moves a seeded competitor.

**Everyone else** is then placed one at a time, in the order the list arrives (shuffled upstream, as described at the top of this page). The draw does not reorder it. Once the seeds are in their pools, the draw works out which branch of the knockout tree each pool's qualifiers will feed. The seeds come first because they decide which pools get a bye. Every placement is recorded per pool and per branch. The first member of a dojo goes to the pool with the fewest competitors so far. Each one after that descends the tree. At every fork, the branch holding fewer of their dojo wins, then the one with more room. The same rule picks the pool at the bottom. That descent is what keeps a dojo apart. Its second member lands in the opposite half, its third and fourth in untouched quarters, without the draw ever needing to look ahead.

The dojo is the only thing the draw keeps apart. Sharing a name is not a conflict. Two competitors can share a name only when their dojos differ. A second entry with both the same name and the same dojo is refused as a duplicate of the same person. Namesakes are two different people, and they may fight in the same pool. The sheet tells them apart by dojo and by competitor number.

Once every competitor has a pool, the draw examines the finished result and exchanges competitors between pools where that keeps dojo-mates apart better, and only then. Every exchange keeps to these rules:

- An exchange is taken only when it helps.
- Most exchanges trade two competitors. Where no such trade separates dojo-mates, three or more move round in a ring: the first takes the second's place, the second takes the third's, and the last takes the first's.
- Different pools come first. An exchange that leaves fewer pairs of dojo-mates sharing a pool is taken even when dojo-mates could then meet earlier in the knockout. A pool match between them is certain, and a knockout one is not.
- Any other exchange may never make a dojo's first meeting between pool winners earlier.
- Pool sizes never change.
- A seeded competitor is never moved.

Where a second qualifier's crossing is involved, described below, keeping that meeting apart is a best effort rather than a guarantee. An exchange may occasionally let one such meeting move earlier, as long as it keeps to the rules above. On a roster where no dojo can be kept apart any better, the pools come out exactly as placed.

### Watch a draw being made

The following walk-through applies the rules on this page to two example rosters. Step through it one competitor at a time, or press Play and watch the pools fill. At each fork it shows how many of that competitor's dojo already sit on either side of the bracket, and which way that sends them.

<div data-pool-draw-animation>
  <p>This walk-through needs JavaScript. Everything it demonstrates is described in the rest of this page.</p>
</div>

The pools shown are the ones the application draws from these two rosters.

## When a dojo has more members than pools

Once a dojo has one member in every pool, some of its members must share. The draw spreads them as evenly as the pool count allows. With 24 entrants, 10 of them from one dojo, in six pools of 4, that dojo's members land 2, 2, 2, 2, 1 and 1 to a pool. Not one pool is all one dojo, and none holds more than one pairing from that dojo. No other spread has fewer matches between dojo-mates.

Two of its members meeting in a pool is arithmetic, not a shortcoming. A dojo with more members than pools cannot avoid it. The draw's job is to make it as rare as the numbers allow.

Setting seeds costs you almost none of this. Seeds take their places first, exactly where the seeding rules put them. Their dojos are counted from the start, so the rest of their dojo is spread around them. A seeded roster almost always spreads its dojos as evenly as an unseeded one. The rare exceptions are mostly draws with only a few dojos, or with more seeds than pools. A seed can then hold the place that a member of another dojo needed, and at least one more pair of dojo-mates has to share a pool. No other way of filling the pools around the seeds has fewer pairs sharing. In the app, the **Draw review** card lists that pair as sharing a pool. A swap that separates them only makes another pair share instead.

## Dojo-mates and the knockout

Keeping dojo-mates out of one pool is only half the job. Two members of one dojo in different pools can still be drawn to meet in the very first knockout match, if their pools feed neighbouring slots. Because every placement is made against the knockout tree, the draw pushes that first dojo-mate meeting as late as it can. Different pools still come first: the draw never puts two dojo-mates in one pool just to stop them meeting early in the knockout.

With two qualifiers per pool the second place crosses to a partner region. A crossed second meeting a dojo-mate there is chance the draw cannot rule out. It still makes a best effort. Where two pools serve a competitor equally well, the draw prefers the one whose crossing lands its qualifiers furthest from the rest of the dojo. Beyond that, the limits are the sheet's own arithmetic, and they are worth knowing at the desk:

- When a dojo's members qualify from pools that must feed neighbouring slots, because the pool counts leave no alternative, the early meeting stands.
- When several dojos compete for the same few well-separated pool pairs, not every dojo can have one. The draw then settles the contest in favour of as few early meetings as possible overall.

## Review the draw

Once the draw of a **Pools + Knockout** competition is ready, the competition's **Overview** shows a **Draw review** card. Its **Dojo separation** table has one row for every pair of competitors from the same dojo, earliest meeting first:

- **Share Pool C** when the two are in the same pool. With more members than pools these rows cannot all be avoided, and in rare draws the fixed seeds force one too. Refer to [When a dojo has more members than pools](#when-a-dojo-has-more-members-than-pools).
- Otherwise, the earliest knockout round where they can meet. It counts every place the two pools send up, so with two qualifiers per pool a runner-up's crossing counts too. When the two pool winners would meet later than that, a second line says so, for example **Final if both win their pools**.

If a pairing is wrong, take one of the swaps the card suggests, or pick the two yourself: click **Swap competitors on Pools** on the card, or turn on **Swap competitors** on **Pools (preview)**, then tap the two names. Either way, the app shows what the swap does before it makes it.

A swap trades the two competitors between their places in the pools. Everything that belongs to the person goes with them: name, dojo, check-in and, for a team, the lineups saved for its matches, unless its new place has no matching match. The place keeps its number, as described in [Competitor numbers](#competitor-numbers): the competitor who moves into the third place of Pool B takes that place's number, and the check panel tells you which two tags to exchange. The pools keep their sizes, their shiai-jo and their match times.

A seeded competitor is never swapped, by the draw or by you: seeds keep their places in the pools, and the swap mode shows them grey. Because the knockout places each pool by the seed it holds, a swap leaves the bracket as it is. A swap inside one pool only changes the order of its bouts.

Swaps are possible only until the first result is recorded. Refer to [Review the draw](run-tournament.md#review-the-draw) for the whole workflow, the suggestions the app makes and the question it asks before the first result.

## Pools onto shiai-jo

Pools are assigned to shiai-jo in contiguous blocks. With six pools on two shiai-jo, pools A, B and C fight on the first and pools D, E and F on the second. When the counts do not divide evenly, the earlier shiai-jo take one pool more. Under [Fit the knockout](knockout-draw.md#fit-the-knockout), a later shiai-jo can take it instead, so that the bracket can be filled. A shiai-jo with no pool to run would stand idle. The draw therefore steps the competition's shiai-jo count down when there are fewer pools than shiai-jo. Refer to [How many shiai-jo a competition can use](knockout-draw.md#how-many-shiai-jo-a-competition-can-use).

Because the seeds are spread before the pools fill, the top seeds' pools sit on different shiai-jo wherever the counts allow. Their pool matches then run in parallel rather than one after another on the same shiai-jo.

## Competitor numbers

Every competition has a number prefix. You can set your own in competition setup, or leave it blank. The app then derives one from the competition's name. For example, "Kendo Open" becomes K, or KO if K is already used by another competition. Prefixes are unique across the whole tournament. A prefix already in use by an earlier competition is not offered again for a later one, even on a different day. The setup page always shows you the derived prefix as you type the name, before you save. Competitions saved by an earlier version of the app without a prefix are given one when the app starts. Their competitors are numbered at the same time. Every competition therefore has a prefix from the moment it is loaded. The settings page shows the stored value.

This section covers pooled formats (mixed and league), where numbers follow the drawn pools. For a knockout-only competition, refer to [Competitor numbers](knockout-draw.md#competitor-numbers) instead: the same rule applies, but numbers follow the bracket rather than the pools. A Swiss competition's competitors carry no number at all.

Generating the draw gives every competitor a number built from that prefix. That number identifies them on the pool sheet, on the printed tags and at the desk. A number belongs to a position in the draw, not to a person. Once the number of entrants is known, the pools and the tree are fixed and their positions are numbered. The draw then places the seeds and everyone else into those positions. Numbers therefore run in draw order straight through the pools. With the prefix K and pools of four, K1 to K4 are the first pool, K5 to K8 the second, and so on.

When a competition's number prefix is more than one character, the printed tags and the Names to Print cards show the prefix above the rest of the number, for example KO above 20. A one-character prefix stays on one line, for example K20.

Because the numbers follow the finished draw, they exist only once you generate it. Until then the participants panel and the check-in list show no number: a number is never shown before it is the competitor's number.

You can change the number prefix at any time, including after the draw is generated or the competition has started. Saving the new prefix renumbers every competitor immediately. It does not change who is in which pool or who plays whom. If you have already printed tags, reprint them after changing the prefix, because the numbers on the old tags no longer match.
