# create-pools

Generates a **Pools & Knockout** bracket: pools, drawn as a ring unless you pass `--round-robin`, followed by a knockout elimination tree. It is meant for scripts and automation; to prepare a tournament, use the [tournament app](../start-here/first-tournament.md).

```
bracket-creator create-pools [flags]
```

## Flags

| Flag | Short | Default | Description |
|------|-------|---------|-------------|
| `--file` | `-f` | (none) | CSV file with participants **(required)** |
| `--output` | `-o` | (none) | Output `.xlsx` path **(required)** |
| `--courts` | `-c` | `2` | Number of shiai-jo (courts) to distribute pools across. Must be 1, 2, 4, 8 or 16; refer to [Shiai-jo count](#shiai-jo-count) |
| `--players` | `-p` | `3` | Minimum players per pool. Mutually exclusive with `--max-players`. |
| `--max-players` | `-m` | (none) | Maximum players per pool. Mutually exclusive with `--players`. |
| `--pool-winners` | `-w` | `2` | Players that qualify from each pool; refer to [Qualifiers per pool](#qualifiers-per-pool) |
| `--extra-qualifiers` | (none) | `""` | Send extra qualifiers from oversized pools, or cut pool sizes to fill the bracket with as few byes as possible; refer to [Extra qualifiers](#extra-qualifiers) |
| `--round-robin` | `-r` | `false` | Everyone fights everyone in every pool. Without it, each competitor fights the two beside them in a ring (in a pool of 2 or 3, that is everyone) |
| `--team-matches` | `-t` | `0` | Players per team (0 = individual tournament) |
| `--with-zekken-name` | `-z` | `false` | Use second CSV column as zekken display name |
| `--seeds` | (none) | (none) | CSV file with seed rankings |
| `--determined` | `-d` | `false` | Do not shuffle input order |
| `--single-tree` | (none) | `false` | Produce one tree sheet instead of one per court |
| `--number-prefix` | `-n` | (none) | Letter prefix for competitor numbers (for example, `K` produces K1, K2, …). When omitted, one is derived from `--title-prefix`; if `--title-prefix` is also omitted, the prefix is `K`. The CLI derives this from `--title-prefix` alone, with no knowledge of any other competition, so running this command more than once for the same tournament without a distinct `-n` each time produces the same K1, K2, … tags for every one of them; pass a distinct `-n` per competition (the tournament mobile app, unlike this command, checks prefixes already in use and avoids them automatically) |
| `--title-prefix` | (none) | `""` | Prefix added to sheet titles. Also printed as the competition name on three tags that open each "Names to Print" sheet, without a trailing dash, colon, comma, `|` or `/`; leave it out and those tags are not printed |
| `--third-place-match` | (none) | `false` | Play a 3rd-place (bronze) match after the semifinals, deciding a single 3rd place. Kendo's default is two joint 3rd places with no bronze match |

## Examples

Minimal: two courts, random draw:

```bash
bracket-creator create-pools -f participants.csv -o tournament.xlsx
```

Four courts, pools of up to 5, top 2 qualify, full round-robin:

```bash
bracket-creator create-pools \
  -f participants.csv -o tournament.xlsx \
  -c 4 -m 5 -w 2 -r
```

Team tournament (3 players per team, 2 courts):

```bash
bracket-creator create-pools \
  -f participants.csv -o tournament.xlsx \
  -t 3 -c 2
```

With zekken names and seeding:

```bash
bracket-creator create-pools \
  -f participants.csv -o tournament.xlsx \
  -z --seeds seeds.csv
```

## Shiai-jo count

`--courts` takes **1, 2, 4, 8 or 16**. The elimination tree gives each shiai-jo its own block of the bracket. The blocks then merge in pairs, so the count has to halve cleanly all the way down. Any other value stops the command with an error naming the counts to use instead, and the error always offers 1.

Being even is not enough on its own. With `-c 6` the six blocks pair off into three, but three cannot pair off again. One of them would then reach the final having fought a round fewer than the other two. `-c 6` and `-c 10` are therefore refused, just as `-c 3`, `-c 5` and `-c 7` are.

A single shiai-jo is always allowed. What `-c 1` does depends on the qualifiers per pool:

- With two or more qualifiers per pool (`-w 2` and above), `-c 1` splits its block into two halves that act as partner shiai-jo. The result is the same bracket shape as a `-c 2` run.
- With `-w 1`, nothing crosses between shiai-jo: the block stays whole, and each bye is chosen from every pool winner on it.

16 is the highest. It is also the most shiai-jo a tournament can have, so 32 is out of reach.

The draw also never uses more shiai-jo than there are pools, because a shiai-jo with no pools of its own would own an empty block. When you ask for more, the count steps down to the largest allowed value that fits. The file is generated without an error: with 7 pools, `-c 8` produces a draw on 4 shiai-jo.

This is a per-tournament-file rule, not a rule about your venue. A hall with three shiai-jo generates one file for two shiai-jo and another for one, and runs both at the same time. Refer to [How many shiai-jo a competition can use](../organisers/knockout-draw.md#how-many-shiai-jo-a-competition-can-use) for the full explanation.

## Qualifiers per pool

`--pool-winners` sets how many players advance from each pool into the elimination tree. It also changes the shape of the draw. Each shiai-jo gets its own block of the bracket, and shiai-jo are paired up into opposite halves:

| `-w` | What happens in the draw |
|------|--------------------------|
| `1` | Nothing crosses. Every qualifier is its own shiai-jo's pool winner and stays in that shiai-jo's block, so first-round matches are between pools of the same shiai-jo. |
| `2` | Pool winners stay in their own shiai-jo's block; runners-up cross to the partner shiai-jo's block. Partners are in opposite halves, so a pool's two qualifiers can only meet in the final. |
| `3` | As for `2`, plus the third qualifier crosses to the other pair of shiai-jo, in the half that does not hold the pool winner. All three land in different quarters of the draw. |

Higher values continue the same rotation, but a bracket has only four quarters. From the fifth qualifier per pool onward, two of a pool's qualifiers must share one.

Byes follow from the size of each block, not the total field:

- A block whose size is a power of two (2, 4, 8, 16, 32 and so on) gets none.
- Any other block is split as evenly as its number allows. Some competitors then start one round later than the others, seeded pools' winners first. Nobody starts two rounds later.

Refer to [The knockout draw](../organisers/knockout-draw.md) for the full rules and worked examples.

## Extra qualifiers

`--extra-qualifiers` changes how many finishers each pool sends up, instead of every pool sending the same number:

| Value | Behaviour |
|-------|-----------|
| `""` (default) | Standard: every pool sends `--pool-winners` qualifiers; unfilled bracket slots become byes. |
| `larger-pools` | A pool larger than the minimum pool size sends one extra qualifier, crossed to a neighbouring shiai-jo or, on one shiai-jo, placed in the opposite half from its own pool's winner, on top of the usual number. It fights in the first round; when its block has fewer first-round places than extra qualifiers, the rest start in the second. |
| `fill-bracket` | Pools are cut so that pool winners, plus a handful of drafted second places, fill the bracket, with no byes except at a few small sizes. The drafts come from seeded pools in seed order (`--seeds`), with pools larger than the minimum as the fallback when there are not enough seeds. |

Both `larger-pools` and `fill-bracket` require `-p` (minimum pool size, not `-m`) and `-w 1` or `-w 2`; the command refuses any other combination. The table describes `-w 1`. With `-w 2`, every pool sends its first and second places and the extra qualifiers are third places; refer to [With two winners per pool](../organisers/knockout-draw.md#with-two-winners-per-pool). Refer to [How many qualify from each pool](../organisers/knockout-draw.md#how-many-qualify-from-each-pool) for the full explanation and worked examples. It also lists the few sizes that carry a bye under `fill-bracket`.

Minimum pool size 3, one qualifier per pool, with the Oversized send +1 behaviour:

```bash
bracket-creator create-pools \
  -f participants.csv -o tournament.xlsx \
  -p 3 -w 1 -c 4 --extra-qualifiers larger-pools
```

Minimum pool size 3, two qualifiers per pool, with pool sizes that fill the bracket:

```bash
bracket-creator create-pools \
  -f participants.csv -o tournament.xlsx \
  -p 3 -w 2 -c 2 --extra-qualifiers fill-bracket
```

## Seeding

Seeding distributes top competitors so they land in separate pools **and** on opposite sides of each court's elimination bracket.

Create a seeds CSV:

```
Rank,Name
1,Cersei Lannister
2,Daenerys Targaryen
3,Eddard Stark
```

Pass it with `--seeds seeds.csv`. Names must match the participant name exactly, including accents. Both lists are title-cased on read, so only differences beyond each word's first letter matter. Unseeded participants are placed randomly around the seeds.

The rank order matters in the elimination tree as well as in the pool draw. Seeds 1 and 3 land in one half, and seeds 2 and 4 in the other, each in its own quarter. Refer to [Seeding in the knockout draw](../organisers/knockout-draw.md#seeding).

## Output sheets

The generated Excel file contains:

| Sheet | Contents |
|-------|----------|
| Data | Raw participant list |
| Time Estimator | Expected duration per phase |
| Pool Draw | Pool assignments grouped by court |
| Pool Matches | Individual match schedule |
| Elimination Matches | Knockout bracket match schedule |
| Names to Print | A3-ready name labels, opened by a page of three competition tags when a title prefix is set |
| Tree (one per court) | Visual bracket tree for display |
