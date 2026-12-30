# Data model

The tournament app keeps all tournament state in plain files under a single data folder. There is
no database. This page describes the entities, how they relate, and how they are laid out on
disk.

> Related: [Software architecture](software-architecture.md) · [Network architecture](network-architecture.md) · [Infrastructure architecture](infrastructure-architecture.md)

## 1. Why files

The format is chosen for the room the software runs in, not for query power. A tournament
runs for a day in a sports hall, often on a laptop behind a flaky network. The person
responsible for the results is a volunteer with a spreadsheet, not a database administrator.

Inspectability, repairability and diffability matter more here than normalisation:

* **Inspectable.** An organiser can open the results in Excel or a text editor mid event.
* **Repairable.** An organiser can correct a wrong cell by hand, and the app picks it up on reload.
* **Diffable.** The whole tournament state can be committed to version control or copied to
  a USB stick as a backup. Two copies can then be compared line by line. The app's own
  backup archive (refer to [Backup archives and the backups/ folder](#backup-archives-and-the-backups-folder))
  is the consistent way to take one while the server runs, and it leaves the password out.
  A plain copy of the folder is the exception: its `tournament.md` holds the admin password
  in plain text, so strip or change it before sharing that copy. A `tournament.md` that carries an `admin_password` field
  may hold another password in plain text there. The app ignores that field and drops it the
  next time it writes the file; remove it by hand before sharing a copy that still has it.
  Refer to
  [Upgrading from an earlier release](../user-guide/organisers/operating-modes.md#upgrading-from-an-earlier-release).

The trade this makes is described honestly in [section 6](#6-how-the-model-maps-onto-rows).

## 2. Tournament and competition structure

A tournament owns competitions; a competition owns everything else. The competition is the
consistency boundary: every write is serialised per competition, and no write spans two.

One rule does span them, and it comes from the venue rather than from the data. Competitions
run at the same time on a shared set of courts, so a court may hold only one running match in
the whole tournament. Starting a match therefore checks every other competition first. That
check and the write it guards run under one tournament-wide lock, so two operators in
different competitions cannot both claim the same court.

```mermaid
classDiagram
    direction TB

    class Tournament {
        +string ID
        +string Name
        +string Date
        +string Venue
        +string[] Courts
        +string Password
        +string Mode
        +string DefaultPublicNames
        +int DurationDays
        +Pause[] Pauses
        +float ClockToElapsedMultiplier
        +int SlowestCourtBufferPct
        +Sponsor[] Sponsors
        +Theme Theme
        +Posters Posters
        +TournamentContact[] Contacts
    }

    class Pause {
        +string Name
        +string Start
        +string Length
        +int Day
        +bool MatchesGoOn
        +string[] Courts
    }

    class Theme {
        +string PrimaryColor
        +string AccentSoftColor
        +string WindowTitle
        +string LogoPath
        +bool LogoOnLobby
    }

    class Posters {
        +PosterChoices Viewer
        +map~string, PosterChoices~ Courts
    }

    class PosterChoices {
        +string Heading
        +string CallToAction
        +string Logo
        +string Size
        +bool HideSponsors
    }

    class Competition {
        +string ID
        +string Name
        +string Kind
        +string Format
        +CompetitionStatus Status
        +int TeamSize
        +int PoolSize
        +int PoolWinners
        +TeamMatchType TeamMatchType
        +string NumberPrefix
        +string[] Courts
        +bool Naginata
        +bool Engi
        +bool EngiSolo
        +bool WithZekkenName
        +int ExpectedParticipants
        +string PublicNames
        +string RevealUntil
        +string RevealSecret
    }

    Tournament "1" o-- "0..*" Competition
    Tournament "1" o-- "0..*" Pause
    Tournament "1" *-- "0..1" Theme
    Tournament "1" *-- "0..1" Posters
    Posters "1" *-- "0..*" PosterChoices
```

Inside a competition, the entrants, the pools and the records kept beside them hang off the
competition. A class drawn with no fields is shown in full in an earlier diagram.

```mermaid
classDiagram
    direction TB

    class Competition

    class CompetitorStatus {
        +string PlayerID
        +bool Eligible
        +bool Reinstateable
        +string Reason
        +string MatchID
        +time RecordedAt
    }

    class Overrides {
        +Map PoolRanks
    }

    class Pool {
        +string PoolName
        +Player[] Players
    }

    class Player {
        <<entrant: a competitor or a team>>
        +string ID
        +string Name
        +string DisplayName
        +string Dojo
        +string[] Metadata
        +string Number
        +int Seed
        +int64 PoolPosition
        +bool CheckedIn
        +int64 CheckInAt
        +string Source
    }

    Competition "1" o-- "0..*" CompetitorStatus
    Competition "1" o-- "0..1" Overrides
    Competition "1" o-- "0..*" Pool
    Competition "1" o-- "0..*" Player
    Pool "1" o-- "1..*" Player : draws from
```

Team competitions add two more: the lineups and the team members they name.

```mermaid
classDiagram
    direction TB

    class Competition
    class Player

    class TeamLineup {
        <<team competitions only>>
        +string TeamID
        +string CompetitionID
        +int Round
        +string MatchID
        +Map~Position, string~ Positions
        +Map~Position, string~ MemberIDs
        +Map~Position, int64~ Stamps
        +Map~Position, PositionChange[]~ History
        +int64 CopiedAt
        +string CopiedFrom
        +Position[] Own
        +int64 RemovedAt
        +int64 StartedAt
        +string StartedFrom
    }

    class TeamMember {
        <<team competitions only>>
        +string ID
        +int Index
        +string Name
        +int64 ModifiedAt
    }

    Competition "1" o-- "0..*" TeamLineup
    Player "1" o-- "0..*" TeamMember : members of a team
    TeamLineup "1" ..> "0..*" TeamMember : positions reference
```

The competition class lists the settings that shape the model, not every field it holds. Scheduling, display and format-specific settings are left out because nothing else on this
page depends on them.

Four fields in these diagrams need a word:

* `Tournament.ID` names the tournament for as long as it exists: a lowercase UUID v4, the
  `id` key in `tournament.md`. The server makes it when the tournament is created, and
  nothing changes it afterwards: saving the settings, creating the tournament again over the
  stored one (which keeps its competitions) and resetting the password all keep it. A
  whole-tournament backup carries it and its restore takes it, so a copied or restored folder
  is the same tournament. That also holds for a folder copied to start a new event: it keeps
  the id, so the other-tournament check below cannot tell the two events apart, and a new event
  starts from a new, empty folder. A device ties each change it saves offline to this id and
  sends it as `X-Tournament-Id`. A request naming another tournament is refused with
  `other_tournament`, so a change saved for one tournament is never recorded in another that
  holds a competition of the same name. A `tournament.md` with no `id` key is given one when
  a server opens its folder (the CLI `backup` and `restore` too), and a restore of a backup with no
  id gives the restored tournament one. That id is made from the tournament's settings,
  leaving out the password, so copies of one tournament get the same id while their settings
  match: a folder copied while it had no id, the folder and its backup, one backup restored
  twice. A settings change after the backup was taken gives a restore of that backup
  another id, and devices then see it as another tournament. Two such
  tournaments with exactly the same settings get the same id. A `tournament.md` whose front
  matter cannot be read is left as it is, with no id: a settings save rewrites it, and the
  next start gives it its id.
* `Tournament.Password` is the admin password. In file mode it is stored in `tournament.md`
  in plain text. Every backup archive leaves it out: a tournament snapshot clears the field
  and drops the `password` key before the file goes into the archive.
* `Player.PoolPosition` is a competitor's place in their pool. It is never part of a
  participant row or of the app's JSON: it is read from the `Position` column of `pools.csv`
  and used to order the pool and the workbook. A swap of two competitors made before the
  competition starts changes who holds a place, never the place: the two rows trade the
  competitor (id, name, display name, dojo and the rest of the participant record) and
  each keeps its `Position` and its `Number`, because a competitor number belongs to the
  place. A seeded competitor is never swapped.
* `Overrides.PoolRanks` maps each pool to the ranks set by hand, keyed by the competitor's
  participant id.

`Kind` separates individual from team competitions; `Format` selects knockout, pools plus
knockout, league or Swiss. `TeamMatchType` selects fixed order or kachinuki for team
competitions. A competition in the `team` kind treats each `Player` entry as a team. The people on that team are its members, stored in `team-members.yaml` under the team's participant
id.

That one setting decides which records exist at all. An individual competition has no
`team-members.yaml` and no `lineups.yaml`: its entrants are people, and a match pairs two of them
directly. A team competition has both, and its entrants are teams, so the person who fights
a given bout is named one level further down. The positions a round has are the five FIK
names, senpo, jiho, chuken, fukusho and taisho, when the team size is five, and numbers for
any other size. Everything else, the pools, the eligibility records and
the ranking overrides, is the same for either kind, and reads a `Player` row without caring
which of the two it is.

Each team member carries a stable id, minted once when the member is added and never
reused, and a display index. The id is what a lineup position and a bout row record, so a
member can be renamed without any record losing track of who fought. A team's member list is
seeded with one member per position the competition's team size defines, plus two reserve
positions, so a
team has its shape before anyone is named. A member is never removed, so an index is never freed and nothing
is ever renumbered. Instead, an organiser can clear a name, which empties that position but keeps its id and index. That is possible only until the competition starts. After that, a name can still be corrected, which is what renaming is for: a bout row holds the member's
id, so a bout already fought names the same person whatever the name is changed to. Adding a
member stays available at any time, including after the start, because a team fields
replacements mid tournament.

Each member also records when it was last added, named, renamed or cleared (`ModifiedAt`,
server time, 0 until the first such write). One member's stamps only grow. So a page that
holds two copies of a member, one from a list it read and one from a write it made, keeps the
newer one whatever order they arrived in. A list read before a rename can never put the
old name back.

The label an organiser reads is the team's competitor number followed by the member index,
for example `T10.1`. That label is composed when it is shown and never stored, because a
competitor number can change and the identity underneath it cannot. It is derived the same
way on both sides: the public surfaces receive a team's members on the viewer payload and
compose the label themselves, rather than reading a stored string.

Two rules govern member names:

- Within one team the names must be unique: a name is how an organiser picks a member, and the
    winner-stays-on format has to tell two teammates apart.
- Members of different teams may share a name freely.

The member list is not a starting line-up, so
it may hold more members than the competition's team size. The extra entries are the
replacements an organiser can field. The team size only fixes how many positions a
round has.

A lineup is stored for a match or as a team's starting lineup (its round-0 entry). The
lineup a team fields in a match is not stored. It is worked out when read, because a team
carries the lineup of its previous match unless one is entered for the match. The lineup in
force at a match is the match's own, else the latest one the team had before it. That is one saved for
an earlier match of the team, or its starting lineup, which comes before every match.
Matches are ordered by pool-match number first, then by knockout round and position, with the
3rd-place match last. A lineup saved for a match counts as an earlier lineup only while that
match is in the current draw and the team is seated in it by participant id. A team is its
participant id and nothing else. A lineup is the team's only when it is stored under that id.
A lineup stored under a team name is not the team's, and a side with no id has none.
Discarding a draw removes the lineups saved for its matches, because a draw generated again
reuses the match ids. Discarding a draw keeps the starting lineups. One rule in the engine owns this. The
kachinuki roster, the Kachinuki Detail export and the public `lineup-in-force` read all
ask it.

Swapping two teams before the competition starts moves their lineups with them. Each lineup
saved for one of a swapped team's matches moves to the match the team plays in the same
order at its new place: the k-th team match of its old pool (or its first-round match) to the
k-th of the new one. A match the team plays both before and after the swap, which happens
when the two teams share a pool or meet in the first round, keeps its lineup where it is. A
lineup whose order has no match at the new place, after a move to a smaller pool, is removed,
and the swap's answer counts it. The matches listed under the team in `round_lineups_given`
(the list kept for legacy teams) move the same way, and the team's carried lineups are worked out again over
its new matches. The opponents' lineups and the starting lineups stay where they are.

A lineup save for a team that a match does not hold is refused for every caller, the organiser
included, when both of the match's sides are known competitors. Without that refusal, a device
that loaded the match before the swap would store a lineup for a team that no longer plays
there.

A lineup save names the positions it changed. The server writes only those, under the
competition's lock, onto the lineup stored for that match or that starting lineup. A save also
says when each position it changes was changed on the device (`changedAt`, in the server's
clock). The lineup keeps that time per position (`stamps`). A save from an older release
sends none. Its changes are given the server's time as they land, so they are ordered by
their arrival. Such a release may also save a whole lineup without naming its changes. That is
taken as a change of every position at its arrival, with the positions it leaves out emptied.
So it reaches no match lineup made before it arrived. Every lineup comes out the same whatever order
its saves and removals arrive in:

- A position holds its latest change by that time. A change made earlier that arrives later
  does not replace it. It is kept in the position's `history` (the values a position held, each
  with its time). The history keeps every change, however many. So a lineup that carries a
  position never loses the value it carries. For the same reason, a first save of a match lineup
  that arrives after many later changes still reads the position as it stood at its own time. A
  position the lineup carried from never held at that time is empty there.
- The first save of a match's own lineup takes the positions it does not name from what the
  match carried when that change was made. That is the lineup in force there at that time, each
  position as it stood then. An earlier match's own lineup counts only once it was made. The
  record keeps that time (`copiedAt`, moved back if an earlier change of the match arrives
  later). It also keeps the lineup it carried from (`copiedFrom`: an earlier match's id, or
  empty for the starting lineup) and the positions its own saves changed (`own`). After every
  lineup save, the carried positions of the team's match lineups are worked out again, in match
  order. So a change made before that time reaches them whenever it arrives, and one made after
  it never does.

Two devices that change different positions of one lineup both keep their change, a save sent
later from a device that was offline included.

Taking a lineup away ("Use the previous match's lineup", or removing a starting lineup) is a
change like any other. It is ordered by when it was made (`removedAt`, sent by the device). A
removal from an older release carries none and is ordered as it lands. The lineup stops being
in force at that time. What it held before then is still kept as a record, marked with that
time, beside any lineup saved for the match afterwards. So a match lineup that carried positions
from it while it was in force keeps them, whatever arrives before or after the removal. Each
change is kept in one record only:

- A change made before the removal belongs to the lineup it took away, even one that arrives
    after it.
- A change made after it is the match's own lineup again, even one that arrived before it.

A removal that found nothing to take away is still kept, as its time alone. So a change made
before it that arrives later is taken away by it. Discarding a draw removes these records with
the draw's lineups.

When a kachinuki match starts, the lineup in force there for each team is kept as that match's
own lineup record. The record is marked with the time of the write that started it (`startedAt`)
and the lineup it was taken from (`startedFrom`: an earlier match's id, or empty for the
starting lineup). It is taken only by the write that moves the match out of the queue, inside
that write's transaction. So a write refused, or any write after the start, never takes one.
When the team had no lineup, the record is empty. It is the lineup in force at the start's
time, read the same way as a first save's carried positions:

- A change made before the start reaches it whenever the save arrives.
- A change made after the start never does, even one that arrived before it.
- A change to an earlier match's own lineup, made before the start, that the match would have
    carried at its start reaches it too.

That record is the match's alone. A later match never carries it, so it goes on carrying the starting lineup or an earlier match's own
lineup exactly as before. A match sent back to the queue still holding the bouts it was fought
on has started, so starting it again takes no record. An organiser's save of the match's own
lineup makes the record the organiser's own lineup, its other positions still carried from the
start. Taking it away ("Use the previous match's lineup") on a match that has started keeps the
lineup in force at that moment as the match's own in its place. That is a snapshot that later
edits of the starting lineup do not change. If the store cannot keep the record, the write that
started the match fails. The first bout of the match is fought by the first fighter of that
record, or of the organiser's lineup that replaced it. That fighter is read once that lineup's
empty places are filled by member number, as described next.

A kachinuki team fights in member number order wherever its lineup names nobody. The lineup a
match fields for a team is the first of these that applies:

1. Its own lineup record.
2. While the match has not started, the lineup in force there.
3. An empty lineup.

Each empty place of it, in fighting order, takes
the team member with the lowest index from 1 to the team size that the lineup does not already
hold at another place. A member with no name fills a place like any other. A reserve, a member
whose index is above the team size, fills no place, though a reserve placed in the lineup
fights where it is placed. So a team with no lineup at all fields its members 1 to the team
size in that order, and a lineup that names only some places keeps them and has the rest filled.
The filling is worked out every time it is read and never stored, because carrying a lineup
rebuilds every position of the record and would wipe a stored filling. Each of these reads the
same filling:

- The first bout's fighters.
- The next fighter Record bout pairs against the winner.
- The kachinuki roster.
- The Kachinuki Detail export.
- The lineup panel.

When `team-members.yaml`
cannot be read, no place is filled; when `lineups.yaml` cannot be read, no team fields anyone.
Each is logged as an error naming the file, and the kachinuki roster read answers with a
warning sentence saying so, so that the operator adds each bout's pairing by hand.

The lineup panel shows, in each empty place of a kachinuki match, the member the server fields
there. It asks with the form as it stands, saved or not, in a request that stores nothing, so a
place shows who would fight there if the form were saved as it is.

Releases up to v2.1.1 also saved a lineup for a round. They read the lineup a team fielded at
a match as the match's own, else the round lineup with the highest round at or below the
match's round, else the highest round. So a lineup saved for one match applied to that match
alone. Such lineups are converted into this form rather than read under that rule. A lineup
stored under a team's name is stored under the team's id when exactly one team has that name.
A legacy team is one of two kinds:

- A team with a lineup for round 1 or later.
- A team that, when the app first settles the competition, holds a lineup saved for a match of
    the current draw that seats it by participant id.

`config.md` records that list at the first settlement
(`round_lineups_legacy`), so a lineup saved for a match afterwards never makes a team legacy.
At every match a legacy team is seated in by participant id, it is given a lineup of its own
equal to the one v2.1.1 showed there. Where v2.1.1 showed none (no round lineup and no lineup
for that match), it is given an empty one, since carrying would show an earlier match's instead. A
match it is seated in later is given its lineup by the write that seats it: inside that
write's transaction when it runs in one, otherwise straight after it. `config.md` lists, under
each team's id, the matches already given one (`round_lineups_given`), so a lineup removed
from one of them is not given again. Discarding the draw, or generating a new one, clears that
list, since the next draw reuses the match ids. Discarding or regenerating the draw also drops from the legacy list every team
with no round lineup, whose converted match lineups went with the draw. A legacy team with round
lineups and no starting lineup gets the one v2.1.1 showed before its first saved round, its
highest round's. The round lineups stay, never read, until the competition is completed. Then
the next write of the draw, or the next start of the app, removes them and `config.md` records
`round_lineups_converted`. That flag is set as soon as no legacy team waits. A new competition
starts with it set.

### Tournament timing and pauses

A tournament records shared timing parameters and pauses that apply across its competitions.

The timing fields tune the schedule duration estimator:

* `clock_to_elapsed_multiplier`: Scales on-clock match minutes to wall-clock elapsed minutes, accounting for scoring transitions, salutes, crossings and bout preparation. Defaults to 1.5 when unset.
* `slowest_court_buffer_pct`: A percentage buffer added when distributing elapsed minutes across parallel courts, because the slowest court typically runs longer than the average. Defaults to 10 when unset.

A tournament holds a list of scheduled stops in `pauses` (at most 20 pauses). Each pause record defines:

* `name`: The label for the pause (such as Lunch, Opening ceremony, or Grading).
* `start`: The scheduled clock time in "HH:MM" format (for example 12:00).
* `length`: The duration text string (such as "1h", "45m", or "1h30m").
* `day`: The 1-based tournament day index (1 for Day 1, 2 for Day 2). A day index of 0 means the pause applies on every day of the tournament.
* `matches_go_on`: A bool, written only when true (absent reads false). True when the calendar's **Matches stop for this pause** box is unticked. A pause saved before this field existed carries no key and stops matches, and a save writes no key for it, so an older `tournament.md` needs no rewrite.
* `courts`: A YAML list of shiai-jo letters, written sorted and omitted when empty. Absent means every shiai-jo, so an older `tournament.md` needs no rewrite and keeps its version. A full list stays full, so a shiai-jo added later is not held by it. The pause form never sends a full list: with every box ticked it sends none, so a pause saved that way holds a shiai-jo added later too. A pause naming only shiai-jo that were removed is kept stored and holds nothing there. The tournament save refuses with 400 more than 16 shiai-jo, an empty letter, or a shiai-jo listed twice. It also refuses with 400 a new or changed pause naming a shiai-jo the tournament does not have, while a pause equal in every field to a stored one is accepted.

The schedule evaluates pauses under six rules:

* **Incomplete rows are ignored.** A row with no start time or no length is saved and preserved on disk, but the schedule ignores it. The pause form on the calendar refuses a start that is not a clock time and a length it cannot read. So a row with one only reaches disk through a hand edit or an earlier version. It is kept, and the schedule ignores it too. A start is read as a 24-hour clock time ("HH:MM", or "H:MM" such as "9:00"), and a length that rounds to zero minutes or less counts as missing.
* **A pause holds its own shiai-jo.** `Tournament.PauseHolds(pause, court)` is the one rule: a pause with no `courts` holds every shiai-jo, and one with a list holds the listed shiai-jo that the tournament has. A match skips a pause only on a shiai-jo the pause holds, and a pause naming only missing shiai-jo holds none and is never read as a pause for all. The calendar's `courts` on a break and the `shiaijo_not_in_tournament` reason of an unused pause come from the same rule.
* **Overlapping pauses count as one, per shiai-jo.** When two pauses overlap in time on a shiai-jo both hold, the schedule treats them as one longer pause there: a match that would start inside either of them starts when the later one ends. On a shiai-jo only one of them holds, only that one counts.
* **Pauses on missing days are ignored.** A pause whose day index falls outside the tournament duration is ignored by the schedule. A tournament save refuses a new or changed pause on such a day (judged against the save's own `durationDays`). A pause equal in every field to a stored one is unchanged and is kept, so shortening the tournament never makes a later save fail. The schedule also ignores a pause for Day 2 or later of a tournament with no date, whose schedule runs as Day 1 only. A pause on a day with no competition stays in force for that day and is drawn on the calendar.
* **A pause with `matches_go_on` moves no match.** The calendar draws it on its day, flagged `matchesGoOn` on the day's break, but match slots, every estimate and a calendar move or retime treat it as absent.
* **Drawn competitions keep their times.** Once a competition is drawn, its stored match times stay as they are when pauses are edited later. A draw made after the edit uses the new pauses. Changing a drawn competition's date or start time is the one settings edit that re-times its matches, in the same save as the settings. A move on the calendar does the same.

Times are planned by one clock per day (`dayClock`) that holds the start, each shiai-jo's pauses and the match lengths, and every slot assigner asks it when a shiai-jo is next open. Four rules follow from it, and none of them is stored:

* **A league is dealt around the pauses.** Dealing the matches and timing them are one step: for each slot, the league takes the first time one of its shiai-jo is open and fills the open ones, with nobody in two matches at once or in two in a row. With no pause, or a pause for every shiai-jo, the league keeps the order and the shiai-jo it gets with no pause, and only its times move past the pause. A drawn league that is moved is replayed in its stored order, so its order and shiai-jo never change. The first match waiting for a paused shiai-jo then holds back every later match, on the open shiai-jo too, so its times can differ from a new draw's. A league move has one refusal of its own: a match with a side that has no participant id (`retime_unavailable`). The past-midnight refusals (`retime_past_midnight`, `court_past_midnight`) apply to it as to any drawn competition.
* **A pool's rounds are a barrier.** When one pool is fought on several shiai-jo, no round starts before every earlier round of that pool has ended on any of them, with or without a pause.
* **A knockout match waits for what feeds it.** In match-number order, a bracket match starts at the latest of: its shiai-jo being free, the end of the real matches in its `Feeders`, and the end of the pools its two `PlaceholderA` and `PlaceholderB` labels name. A shiai-jo with no pool bout counts as free once the last pool on any shiai-jo has ended. It then skips its own shiai-jo's pauses. A bye takes no time. The match for third place takes the final's time, and when the two share a shiai-jo the final follows it. Otherwise the match for third place skips its own shiai-jo's pauses from the final's time and the final keeps its time. Setting a time by hand is not checked against this rule. A move of a drawn competition gives its matches a time by it again. A knockout match that pool bouts now run into is pushed later, which happens when a tie-break or representative bout is added or a pool bout moves to another shiai-jo. It moves only as far as it must and past its own shiai-jo's pauses, keeping its order and any later time set by hand. A shiai-jo whose knockout has already started is left alone, and a push never goes past 23:59. Rebuild the knockout times the new matches by the same rules, starting no earlier than the old knockout did on each shiai-jo.
* **An estimate is the draw laid out empty.** Before a draw, every estimate comes from laying out an empty draw of the same size with the competition's seed ranks, and timing it with these same rules. It equals the draw's finish, before the slowest-shiai-jo allowance is added to each shiai-jo's match minutes, when no other competition holds those shiai-jo. A kachinuki estimate uses the average number of bouts while the draw plans the fewest, so the drawn finish is earlier. It does not read the other competitions' floors, so on a shared shiai-jo the draw can start, and finish, later. Nothing of it is stored. Swiss, a league of more than 32 entrants and settings the draw refuses are the three kinds estimated by sharing the matches evenly, each shiai-jo skipping its own pauses. The open calculator (`GET /api/schedule/estimate`) is asked for a number of matches and keeps that method. A drawn competition keeps its stored times whatever rules planned them, so a move can tell the organiser that some matches no longer have a fresh draw's times.

`pauses` holds those stops. The legacy `lunch_block`, `opening_block` and `closing_block` keys are read only so they can be upgraded. A tournament settings save carries `opening_block` and `closing_block` forward unchanged, and `lunch_block` too when the save sends no `pauses` (a load already lists it as the Lunch pause); the upgrade's own write removes them. Refer to [Upgrading legacy ceremony blocks](#upgrading-legacy-ceremony-blocks) for a file that still carries them.

### Upgrading legacy ceremony blocks

Releases up to and including v2.3.0 stored ceremonies and lunch as duration strings without clock times (`lunch_block`, `opening_block` and `closing_block`). An upgrade migrates these legacy keys into `pauses` whenever the store is opened (server start, or a command-line backup or restore) and after every restore:

* `lunch_block`: Converted to a "Lunch" pause starting at 12:00 on every day (Day 0) when the tournament has no existing pauses.
* `opening_block`: Converted into one "Opening ceremony" pause per tournament day that has a competition, starting at that day's earliest competition start time (an empty start time defaults to 09:00). On a single-day tournament the pause uses Day 0; on a multi-day tournament it uses the specific day index. If no competition has a day within the tournament, a single start-less "Opening ceremony" row is created so the organiser can provide a time.
* `closing_block`: Converted into one "Closing ceremony" pause with no start time on Day 0.

A value `time.ParseDuration` cannot read (such as `45 min`, which v2.3.0 accepted and scheduled as nothing) gives the same pause with no length and the typed text in its name. Examples are `Opening ceremony (45 min)` and `Lunch (1h 30m)`. The calendar lists it (Change it) to be given a length, and the schedule skips it until then. An empty, zero or negative value makes no pause.

The upgrade rewrites `tournament.md` itself, with the new pauses and without the legacy keys (every value is carried or was scheduled as nothing), so it has nothing left to do on a later start. Until then, a load already shows `lunch_block` as the Lunch pause, readable or not, but nothing reads `opening_block` or `closing_block`. The upgrade reads every competition's `config.md` to find each day's earliest start, so one that cannot be read stops it, as does a failure to read or write `tournament.md`. A failure is logged as a warning, leaves `tournament.md` as it was, and never stops the server starting or fails the restore; the upgrade runs again at the next startup or restore.

## 3. The match and result model

This is the detailed part of the model, because the rules it encodes are detailed. A match
carries its pairing, its score, how it was decided, when and where it is played, and an
audit trail for corrections. Every match belongs to exactly one competition: pool, league and
Swiss matches are rows in that competition's results file, and knockout matches are nodes in
its bracket, so nothing in this section exists outside a competition.

```mermaid
classDiagram
    direction TB

    class MatchResult {
        +string ID
        +MatchStatus Status
        +string Court
        +int Round
        +string ScheduledAt
        +int QueuePosition, derived
        +string Decision
        +string DecisionBy
        +string DecisionReason
        +bool? DecidedByHantei, legacy
        +string ResultSource
        +string CorrectionReason
        +bool ReopenPending
        +int64 ModifiedAt
        +map GroupStamps
        +MarkIDs MarkIDs
        +int ScoreVersion
        +map EventSeqs
        +map TurnedAway
        +ReplacedResult ReplacedResult
        +CourtCall Call
    }

    class CompetitorSide {
        <<value pair>>
        +string Name
        +string ParticipantID
        +string[] Ippons
        +int Hansoku
        +int Flags
        +string RepPlayer
    }

    class Outcome {
        <<value object>>
        +string Winner
        +string WinnerID
    }

    class SubMatchResult {
        +int Position
        +string SideA
        +string SideB
        +string SideAMemberID
        +string SideBMemberID
        +string[] IpponsA
        +string[] IpponsB
        +int HansokuA
        +int HansokuB
        +string Winner
        +string WinnerMemberID
        +string Decision
        +bool? DecidedByHantei, legacy
        +bool Recorded
        +MarkIDs MarkIDs
    }

    class EnchoMetadata {
        +int PeriodCount
    }

    MatchResult "1" *-- "2" CompetitorSide : aka and shiro
    MatchResult "1" *-- "1" Outcome
    MatchResult "1" *-- "0..*" SubMatchResult : team bouts
    MatchResult "1" *-- "0..1" EnchoMetadata
    SubMatchResult "1" *-- "0..1" EnchoMetadata
```

A knockout match is a node in the competition's bracket. It carries the same bouts and
overtime as a pool match.

```mermaid
classDiagram
    direction TB

    class Bracket {
        +bool Preview
        +BracketMatch[][] Rounds
        +BracketMatch ThirdPlaceMatch
        +string[] DrawOrder
        +bool TimesSettled
    }

    class BracketMatch {
        +string ID
        +MatchStatus Status
        +string Court
        +string ScheduledAt
        +string SideA
        +string SideB
        +string SideAID
        +string SideBID
        +string Winner
        +string WinnerID
        +string[] IpponsA
        +string[] IpponsB
        +int HansokuA
        +int HansokuB
        +int FlagsA
        +int FlagsB
        +string ScoreA, legacy
        +string ScoreB, legacy
        +int MatchNumber
        +int DisplayRound
        +string[] Feeders
        +string PlaceholderA
        +string PlaceholderB
        +string PlaceholderWinner
        +bool IsOverridden
        +bool Hidden
        +string Decision
        +string DecisionBy
        +string DecisionReason
        +string ResultSource
        +string CorrectionReason
        +bool ReopenPending
        +bool DecidedByHantei, legacy
        +int64 ModifiedAt
        +map GroupStamps
        +MarkIDs MarkIDs
        +int ScoreVersion
        +map EventSeqs
        +map TurnedAway
        +ReplacedResult ReplacedResult
        +CourtCall Call
    }

    class SubMatchResult
    class EnchoMetadata

    Bracket "1" *-- "1..*" BracketMatch
    BracketMatch "1" *-- "0..*" SubMatchResult
    BracketMatch "1" *-- "0..1" EnchoMetadata
```

These fields need explaining:

* A field marked `legacy` is a read-only channel kept so that an older file loads; nothing
  writes it. Refer to [Match status and decision](#match-status-and-decision).
* `QueuePosition`, marked `derived`, is the match's place in its court's queue. It is worked
  out from the schedule each time the matches are served, and is never stored.
* `MarkIDs` names each mark in the ippon lists by the score event that struck it, so a removal
  can name the mark it takes away.
* `ScoreVersion` is the number of lines in the match's score event log that the stored match
  was derived from. It only grows, so a device orders two copies of a running match by it.
* `EventSeqs` holds, for each device session, the highest sequence number of that session's
  taps the log holds, so a device does not apply one of its own taps a second time.
* `TurnedAway` lists, by event id, the device taps the log holds that the server does not
  apply, with the reason, so the device that made a tap learns that it was turned away.
* `ReplacedResult` names the newest result that the court's result replaced: a finish or a
  decision another device recorded, which a later result from the court console of the tablet
  running the match's shiai-jo displaced without having seen it. It holds that result's write
  id and stamp, and no name, so the device that recorded it recognises its own write on the
  next copy of the match it receives and tells its operator once.
* `Recorded` is set on a kachinuki bout when the operator closes it with Record bout.
* `Call` is the match's call to its shiai-jo. Refer to [The call to court](#the-call-to-court).

`MarkIDs`, `ScoreVersion`, `EventSeqs`, `TurnedAway` and `ReplacedResult` are derived by
replaying the match's score event log, and are stored beside the match so that a reader need
not replay it. A score write's body can set none of them, nor `Call`: the server drops them
as it reads the body.

**`CompetitorSide` is a value object that the storage flattens.** The name is this page's
own, chosen for clarity: no such type exists in the code, and nor does `Outcome`, which
groups the winner's name and participant id. A score write may also carry the winning side
while it is handled, but that hint is never stored, so the diagram leaves it out. Everything a competitor brings
to a match (name, participant id, struck points, outstanding fouls, flags, and the
representative player for a team tie breaker) exists twice, once per side. In the object
model those are `SideA`/`SideB`, `IpponsA`/`IpponsB`, `HansokuA`/`HansokuB` and so on. They
are one concept with two instances, not twelve independent attributes. Side A is aka and
side B is shiro. The draw fixes that pairing, and it is not a display order: every surface
draws shiro on the left.

**A pool bout's id carries its number in the playing order.** A pool or league bout is
`<pool name>-<n>`. The draw gives `n` after it has put the pool's bouts in the order they
are played (a league is reordered so nobody fights twice in a row). So `Pool A-0` is the
first bout played. Every surface names a bout by this number:

- The court console's "Match 1 of 6".
- The server's messages.
- The scores list.
- The printed workbook.

Moving a bout in a
court's queue changes when it is played, not its number. A draw made by an earlier release
may hold a league whose ids were given before the reorder. Its bouts keep their numbers, and
every surface shows the same one.

**A team match is an aggregate.** `SubMatchResult` is a full bout in its own right: its own
pairing, score, decision, overtime and judges' decision. A five person team encounter holds
five of them, plus an optional representative bout at position `-1`. Ranking figures such as
individual victories and points won are DERIVED from these by one function. They are
never entered by hand and never a second source of truth. Every read serves them alongside the bouts, and every
save of an elimination match recomputes them. Every surface that shows them takes what
the server computed rather than re-deriving its own.

**Sides carry both a name and an id, and the id is the one that identifies.** Both are
kept because a rename must not orphan a recorded result. The name is what a person reads
on the sheet, and the id is what the app resolves by. Where a record has an id field, it is
read by id alone. A name is consulted only for a row old enough to predate the field,
which the app repairs when it loads it.

That applies one level further down as well. A team bout carries its two fighters' TEAM
MEMBER ids beside their names, and the winner's id beside the winner's name. Without them,
a bout between two people who happen to share a display name could not be attributed at
all. The name identifies neither of them, and competitors are allowed to share
one. A bout won by a member who has no name yet stores the team's name as the winner's name,
beside that member's id, and every reader attributes the win by the id. The representative
bout is the one row whose sides are the TEAM names. It keeps them and carries the two
representatives' member ids beside them, the members picked for each side. Each side's id is
a change of its own, ordered apart from the other side's and from the bout's score and result.
A point struck on the representative bout never alters who was picked. A pick never alters
the score, and a pick for one side never alters the other side's
pick. So two captains picking at the same moment both land, and so do two boards doing one
each. The winner's member id
stays with the bout. After a merge it always names one of the two picked members (or is
empty). When a pick changes under it, it is worked out again from the side that won. A pick
is a member of the team seated on its side. A knockout match can be given another team on
a side, for example in these ways:

- A winner corrected upstream.
- A slot taken back to its placeholder.
- A qualifier repainted.

When it is, that side's pick is therefore cleared and dated at that moment, later
than the pick had been. The write that made the old pick, replayed from a queue, is then kept in the match's
history instead of seating the old team's member on the new team. A side whose team does not
change (the same winner stored again, or the team only renamed) keeps its pick. A side taken
back to its placeholder loses its pick, even when the match that feeds it is finished again
with the same winner: the pick is picked again.

Those are two different namespaces, and the field names keep them apart on purpose. A
match side carries a PARTICIPANT id, which names a competitor or a whole team. A bout side
carries a TEAM MEMBER id, which names one person inside a team. They sit one level apart
and are never interchangeable.

The cost of the pattern is this model's sharpest edge. A name
and its id are stored as two fields, or in a lineup's case as two maps keyed by the same
position, so nothing in the storage forces a writer to set both. A record with a name and
no id is therefore representable, and does occur. It occurs in two kinds of row:

- Rows written before the id existed.
- Rows whose name could not be resolved to exactly one person.

The app treats
such a row as unrepaired rather than as a fault. It repairs what it can when it loads the file,
and falls back to the name for that row alone. Making the pair a single value instead of two
fields would remove the state entirely. The cost would be rewriting every stored file, which is
why it has not been done.

**A knockout slot remembers the draw.** A bracket match repeats the scheduling and audit
fields a pool match carries, so a knockout match is scheduled, corrected and reopened the same
way. Two things are its own:

- For a knockout fed by pools, it keeps what the draw wrote in each slot before any pool
    finished. That is how a qualifier reaches the slot the draw gave it without the draw being
    recomputed.
- For a knockout drawn without pools, the bracket keeps the order the competitors were drawn
    in, which is what their competitor numbers count. A competition with pools numbers its
    entrants at the pool draw instead, so it stores no second order.
    A swap made before the start trades the two competitors' ids in that order, so each
    number stays with its place, as it does in a pools draw.

### Match status and decision

`Status` moves `scheduled` to `running` to `completed`. A completed match is never sent back
to the queue by a score write. Corrections are made through the score editor, which writes a
new completed result with a `CorrectionReason`.

`Decision` records how a match ended when it was not simply fought to a score: a draw, a
withdrawal, a no show, a representative bout, or exhaustion in a kachinuki encounter. A
judges' decision (hantei) is recorded separately, as the `Ht` entry in the winner's ippon
list. The mark occupies a point slot on the score sheet but never counts as a point. The
winner it sits beside is the winner the referees chose from a level scoreline. The
`DecidedByHantei` fields in the diagrams are legacy read-only channels. A file that
carries the old flag loads through a conversion that moves it into the mark, and nothing
writes them. The bracket `ScoreA`/`ScoreB` strings are the same kind of channel. A file
that rendered each side's scoreline as one string loads through a conversion into the
ippon arrays. Every match record holds its score the same way.

A bracket match may carry a stored "overridden" flag, which marks a winner set by hand
without a scoreline. It is read-only: nothing writes it. It is read so that such a bracket
loads, and so that a later correction cannot silently repaint a winner that had no scoreline.

### The call to court

An organiser calls the two competitors of a waiting match to its shiai-jo. The match records
this in `Call`, so every screen can show it and it survives a restart. `Call` holds:

* `on`: whether the call stands.
* `at`: when the match was last called, undone or ended, in unix milliseconds. It only grows.
* `court`: the shiai-jo the match was called to, spelled as the match stores it.
* `sideAId` and `sideBId`: the two competitors it was called for.
* `announcementId`: the announcement made with the call, so that any court console can take it
  down. It is absent after an undo.

It holds no name, so hiding competitors' names has nothing to hide in it. A match counts as
called only while `on` is true, the match is `scheduled`, and its shiai-jo and both side ids
still equal those in `Call`.

The server ends a call as soon as a write makes that untrue: a start, a decision, a result, a
draw swap or a competitor moving up into the match. The save of the pool results and the save
of the bracket both apply this one rule, so no write has to remember to end a call. Three
writes end it even where the match may look the same before and after:

* a send back to the queue;
* a move to another shiai-jo;
* a competitor replaced under another name. A correction of the dojo or display name alone
  keeps the call.

An ended call is kept with `on` false rather than removed, so a call made before the end and
arriving after it is recognised and refused. The server ends it at its own time, or one
millisecond after the stored `at` when a device with a fast clock made the call. A send back,
a move and a replaced name leave such an ended call even on a match never called, since a call
may still be on its way. Rebuilding the knockout carries each match's mark over ended.

A call or an undo is ordered by when it was made, and one older than the stored `Call` or than
the match's result changes nothing. It is not part of the result: it writes no match history,
score event or result stamp, and it never starts a draw-ready competition. `Call` keeps only
the latest state. The only history of calls is the server's log: one line for each call or undo
that was applied, naming the match and the shiai-jo, never a competitor.

In `pool-matches.csv` the value is JSON in the last column, `Call`, and in `bracket.json` it is
the `call` field. A file without that column or field reads as not called, so it needs no
migration. A cell that will not parse also reads as not called.

A call is not part of what a backup fingerprint compares, so calling a match makes no new
scheduled copy. Restoring a backup brings back no standing call: the restore ends each one as
it writes the files. Undoing a restore brings back the calls that stood before it, dated anew so
open pages show them, and ends calls made since.

## 4. On disk layout

Everything lives under one data folder. Each competition is a folder under `competitions/`,
and the root holds the tournament settings, the uploaded images and the folders the app works
in: the write ahead log, the backup archives and the restore staging area.

```mermaid
flowchart TB
    root["data folder"]

    subgraph top ["Tournament files"]
        direction TB
        tournament_md["tournament.md<br/>Markdown with<br/>YAML front matter<br/>Tournament"]
        branding_dir["branding/<br/>tournament logo, on the<br/>lobby when the theme's<br/>logo_on_lobby is true"]
        sponsors_dir["sponsors/<br/>sponsor logos"]
        qr_address["qr-address.json<br/>printouts with QR codes<br/>and the address each<br/>points at"]
        competitions_dir["competitions/<br/>one folder per<br/>competition"]
        tournament_md ~~~ branding_dir ~~~ sponsors_dir ~~~ qr_address ~~~ competitions_dir
    end

    subgraph work ["Working folders"]
        direction TB
        wal[".wal/<br/>committed, not yet applied<br/>transactions, replayed on startup"]
        backups_dir["backups/<br/>zip archives: scheduled<br/>backups, safety copies"]
        restore_dir[".restore/<br/>#lt;token#gt;/journal.json<br/>#lt;token#gt;/new/ staged<br/>#lt;token#gt;/old/ moved out<br/>prefixes-pending.json<br/>requeue-pending.json"]
        court_control["court-control.json<br/>which tablet runs<br/>each shiai-jo"]
        server_lock[".server.lock<br/>held by the server<br/>that has the folder open"]
        address_check["address-check.json<br/>this computer's phone<br/>test and confirmation"]
        wal ~~~ backups_dir ~~~ restore_dir ~~~ court_control ~~~ address_check ~~~ server_lock
    end

    root --> top
    root --> work
```

Each competition folder holds its settings, its entrants and draw, and its matches with their
logs. The dotted arrow is a reference between files, not a folder: a lineup names its fighters
by their team member ids.

```mermaid
flowchart TB
    comp_dir["competitions/#lt;id#gt;/"]

    subgraph roster ["Settings, entrants and draw"]
        direction TB
        config_md["config.md<br/>Markdown with<br/>YAML front matter<br/>Competition"]
        participants_csv["participants.csv<br/>Player rows"]
        seeds_csv["seeds.csv<br/>Rank, Name, Dojo, ID"]
        pools_csv["pools.csv<br/>PoolName, Name, Position,<br/>DisplayName, Dojo, Seed,<br/>Number, ID"]
        status_yaml["competitor-status.yaml<br/>CompetitorStatus list"]
        overrides_json["overrides.json<br/>Overrides"]
        team_members_yaml["team-members.yaml<br/>TeamMember list by team"]
        config_md ~~~ participants_csv ~~~ seeds_csv ~~~ pools_csv ~~~ status_yaml ~~~ overrides_json ~~~ team_members_yaml
    end

    subgraph results ["Matches and logs"]
        direction TB
        pool_matches_csv["pool-matches.csv<br/>one MatchResult row<br/>per match"]
        bracket_json["bracket.json<br/>Bracket"]
        lineups_yaml["lineups.yaml<br/>TeamLineup per match,<br/>or the starting one;<br/>removed lineups kept<br/>with removedAt"]
        history_dir["history/<br/>JSON lines, one file<br/>per match: every write<br/>that reached it,<br/>applied or held"]
        events_dir["events/<br/>JSON lines, one file<br/>per match: score event<br/>and baseline lines, v = 1"]
        pool_matches_csv ~~~ bracket_json ~~~ lineups_yaml ~~~ history_dir ~~~ events_dir
    end

    comp_dir --> roster
    comp_dir --> results
    lineups_yaml -. "member ids" .-> team_members_yaml
```

Markdown, CSV, and JSON or YAML each earn their place:

| Format | Used for | Why |
| --- | --- | --- |
| Markdown with YAML front matter | tournament and competition settings | Human readable and editable, and the body can hold notes |
| CSV | participants, seeds, pools, pool and league matches | Opens in a spreadsheet; one row per record diffs cleanly |
| JSON and YAML | bracket, eligibility, lineups, overrides | Tree shaped data that does not fit a row |
| JSON lines (JSONL) | match history and per-match score event logs | Append-only audit trail and event sourcing stream; one line per write or event |

In `tournament.md`, YAML front matter stores the tournament settings, among them `id` (the tournament's id, see section 2; not part of `tournamentVersion`), `name`, `date`, `venue`, `courts`, `mode`, `default_public_names`, `duration_days`, `pauses`, `clock_to_elapsed_multiplier`, `slowest_court_buffer_pct`, `sponsors`, and `theme`. A file that still carries `lunch_block`, `opening_block` or `closing_block` is converted to `pauses` at startup. The optional `theme` block holds the accent colours, the window title, `logo_path`, and `logo_on_lobby` (a bool; absent reads false). When `logo_on_lobby` is true and a logo is uploaded in `branding/`, the lobby display shows the logo. The `default_public_names` field is the tournament-wide choice of what the public pages show for a competitor, taking the same values as a competition's `public_names` (below). New competitions start with it. Saving it in the settings sets every competition except a Swiss one, after the organiser confirms the list of competitions it will change. Each competition can still be changed on its own afterwards. An absent key means names are shown, and the field is part of `tournamentVersion`.

The `calendar_published` field is an optional boolean (absent means false) recording that the organiser published the calendar. While it is true, the public calendar shows every competition that has a start time and a date on one of the tournament's days, drawn or not. Otherwise it shows only those whose draw the public may see. On a published calendar, a competition whose draw is hidden shows at its draw's planned times, marked as an estimate. No competitor, pool or match of that draw is sent. **Publish calendar** sets the field and **Unpublish** clears it, and nothing else writes it. Creating a tournament never sets it, and a settings save keeps the stored value whatever the request sends. It is left out of `tournamentVersion`, so publishing never makes an open settings form stale. It needs no migration. A whole-tournament backup carries it and its restore takes it.

The optional `posters` block holds what the organiser chose on the Posters page for the printed QR-code posters. `viewer` is the viewer home poster, and `courts` maps a court label (`A`, `B`, and so on) to that court's poster. Each entry holds five keys:

- `heading`, at most 80 characters after trimming. Empty prints the default heading, "Follow the tournament live" or "Follow this court live".
- `call_to_action`, at most 120 characters. Empty prints no line.
- `logo`, which is `centre` for the logo in the middle of the code, or `above` for the logo above it on the viewer home poster and in the top corner beside the letter on a court poster. Empty means the default.
- `size`, for court posters only. `code` makes a larger code with a smaller letter, and empty keeps the default large letter. The viewer home poster has no letter, so any value there is refused.
- `hide_sponsors`, a bool. Absent shows the sponsor strip.

The default logo place is the middle of the code when the address fits the code's strongest error correction, and the `above` place otherwise. Every key is omitted when empty, an entry with nothing in it is dropped, and a block with nothing in it is not written at all. An entry for a court the tournament no longer has is kept, so the poster comes back with the court, and the block holds at most 32 court entries. The limits, the logo and size values and the default headings are in the table `internal/state/testdata/poster_rules.json`, which the server's tests check and the browser's copy of the rules is tested against. A tournament save that sends `posters`, through the settings PUT or the setup form's POST, replaces the whole block (an empty object clears it). One that leaves the key out keeps the stored block, so a client that never read the block cannot wipe it. The block is part of `tournamentVersion` only when it holds a choice, so a tournament that never saved one keeps its version, and it needs no migration: an absent block reads as every default. Backups carry it inside `tournament.md`.

In `competitions/<id>/config.md`, YAML front matter stores competition configuration: `name`, `date`, `start_time`, `courts`, `kind`, `format`, `status`, rules and match durations, `expected_participants`, and format-specific options. The `expected_participants` field is an optional integer (0 to 1024, absent means 0) representing the organiser's expected entry count (expected teams in team competitions) for setup schedule estimation. It needs no migration because no earlier release wrote the key. A competition created or imported with no `start_time` gets `09:00`, and a settings save refuses to empty a `start_time` that is set. A record saved without one keeps none until the organiser gives it one: nothing fills it in on load, so it needs no migration.

The `engi_solo` field is an optional boolean (absent means false) that decides, in an engi (kata) competition, whether each side is one competitor (solo kata, such as iaido) or a pair. False means pairs, entered as `Name 1 - Name 2` in the one name column; true means one name per row. Either way an engi side is a single participant, and its name is stored whole. The forms ask it as Competitors per side, Single competitors or Two competitors (pairs), with neither picked until the organiser chooses. The field is stored only beside `engi: true`. Writes treat the key in three ways:

- Creating an engi competition, or a settings save that turns engi on, must send the request's `engiSolo` key and is refused without it.
- A settings save that leaves the key out on a competition already engi keeps the stored value.
- Creating a competition without engi, or a settings save that turns engi off, writes it as false, which leaves the key out.

It changes which names the roster takes and the standings header, never scoring, the draw or a stored result. Like `engi`, it cannot change once a draw is generated (discard the draw to change it). It is part of the competition's `configVersion`, hashed only when true, so a competition saved before the field existed keeps the version it had. It needs no migration: an absent key reads as pairs, which is what every earlier engi competition was.

Three optional fields in `config.md` control competitor name visibility on the public pages (`public_names`, `reveal_until`, and `reveal_secret`). None of them needs a migration, because no earlier release wrote the keys. The `public_names` field selects what the public pages (viewer, court boards, overlay, and live event stream) show for the competition's competitors:

* Empty or absent: names are shown.
* `person`: shows competitor numbers. Each competitor's own reveal link reveals only that competitor's own name (a team's link reveals that team's members' names).
* `competition`: shows numbers, and one competition link reveals every name in the competition.
* `hidden`: shows numbers with no link, so only the signed-in organiser sees names.

Exactly one kind of link is active at a time (there is no combined option). Team names and dojos always stay visible. Organiser screens, exports, and the stored files never change, only what the public sees. The setting is not available in self-run tournaments (officiated only) or for Swiss competitions: the app refuses a save that sets it there. A self-run tournament can hold a competition, or a default, that hides names (a restore can bring one in). It is restored, edited and saved exactly as any other self-run tournament, with no warning and no change to the stored setting. A value a save leaves alone is never judged there, so it never refuses a change of format. A self-run tournament always shows names on its public pages whatever a competition's setting says, and the competition keeps its setting. `publicNames.hides` is the one rule for this, used by the viewer payloads and the event stream. Because `public_names` is a setting, it is part of the competition's `configVersion`.

The `reveal_until` field sets when the reveal links stop revealing. It is written as a local date and time `YYYY-MM-DDTHH:MM` and read in the server's time zone like every schedule time. When it is absent, links expire at the end of the tournament. That is one hour after the tournament's closing time on its last day, or 01:00 the morning after the last day when no closing time is set. With no `reveal_until` and no readable tournament date, there is no expiry to work out, and the links reveal nothing (the names stay hidden). Expiry is judged on every read, so moving `reveal_until` later makes the same links work again. The field is part of `configVersion`.

The `reveal_secret` field holds 32 random bytes as lowercase hex. The server mints it the first time `public_names` moves to `person` or `competition`, and keeps it for the competition's whole life. So switching links off and on again gives back the same links. Keys are never stored. Each is worked out from the secret:

- A competition key is the hex HMAC-SHA256 of the secret over the label `competition`.
- A competitor key is the hex HMAC-SHA256 of the secret over `competitor:` followed by the participant id.

A malformed secret fails closed and yields no keys. The secret is never sent to a browser (it is not in any JSON), and it is not part of `configVersion`. A settings save cannot set or change it. Anyone holding a copy of `config.md` can derive the links, so treat a backup archive like the tournament password. Restores and copies treat the secret in two ways:

- A plain restore and a `--replace` restore keep the archive's secret, so the same links keep working.
- A `--copy` restore and the in-app competition copy mint a new secret instead.

Minting a secret changes the competition's backup fingerprint, so one extra scheduled backup copy is taken that day.

The `roster_shuffled` field is an optional boolean (absent means false) recording that the competitor list was shuffled at least once with **Shuffle unseeded** on the Participants tab. The Export & print tab reads it to warn that a draw places competitors in list order while the list was never shuffled. The server sets it only when a competition save carries `rosterShuffled: true` and a roster, and only after that roster has been saved. No other write sets it:

- A refused roster records nothing.
- Creating a competition never sets it.
- A settings save neither sets nor clears it.

Once set it stays set, through a discarded draw and later roster edits. It is not a setting, so it is left out of the competition's `configVersion` and a shuffle never makes an open Settings page stale. It needs no migration: an absent key reads as "not recorded as shuffled", which is all that can be said of a file an earlier release wrote, since nothing recorded a shuffle before. A backup or a restore carries `config.md` as it is, and a shuffle counts as a change to it for the scheduled backup's fingerprint.

The `draw_hidden` field is an optional boolean (absent means false) recording that the draw of a competition waiting to start is kept off the public pages until the organiser publishes it. These writes change it:

- Generating a draw sets it, in every tournament mode.
- **Publish draw** clears it and **Unpublish** sets it again, both only while the draw waits to start.
- Discarding the draw clears it in the same write that returns the competition to setup, so the next draw starts hidden.
- Starting the competition clears it in the same write that moves the status.
- **Start** on a competition still in setup clears it too. That start generates its draw hidden like any other and clears the field as it starts, so a start that fails part way never leaves a public draft.

The public may not see the draw exactly when the competition is draw-ready, the field is true and the tournament is officiated (`Competition.DrawHiddenIn`, the one rule). A started competition is public whatever the field holds. A self-run tournament shows its draw as soon as it is made, judged when the draw is read with the stored field left alone. The server alone writes the field. Creating a competition never sets it, and a settings save neither sets nor clears it. It is not a setting, so it is left out of the competition's `configVersion`. It needs no migration: an absent key reads as published, so a competition drawn before the field existed stays public. A backup or a restore carries `config.md` as it is. So a restored draft is hidden or published as it was when the backup was taken, and a publish or unpublish counts as a change to it for the scheduled backup's fingerprint.

The settings versions are not stored. These are content hashes computed when they are served:

- `tournamentVersion`, over the fields a tournament save writes, never the password.
- `awardsVersion`, over a competition's fighting-spirit awards list.

They work like a competition's `configVersion` (the version its settings save sends back), so nothing is added to `tournament.md` or `config.md`. A save sends back the version it was made from, and a stale one is refused with the current copy.

A `participants.csv` row ends with an optional check-in marker, and the marker carries the
stamp of the check-in change that set it, so the later of two taps on one competitor wins
whichever reaches the server first:

* `checked_in@<ms>` is a competitor checked in, and `not_checked_in@<ms>` one whose check-in
  was taken back. `<ms>` is the time of the tap in unix milliseconds, on the server's clock
  as the device estimates it (`Player.CheckInAt`). A taken-back check-in keeps its stamp on
  purpose, so a check-in tapped earlier that arrives late is still beaten by the undo.
* A change stamped at or before the stored stamp is not applied: nothing is written and the
  answer carries the row as stored. Of two changes stamped in the same millisecond, the one
  that reaches the server first stands.
* A row that was never checked in and has never been stamped gets no marker.
* The bare `checked_in` that every earlier release wrote is read as checked in at stamp 0, and
  a row with no marker as not checked in at stamp 0. A roster written by an earlier release
  therefore loads as it was and is not rewritten; any check-in tap, which carries a real
  stamp, beats those rows. Reading the marker is the whole migration.
* The marker is the last column, and a row of two or fewer data columns (not counting a
  leading id) never carries one.
* A stamp is not part of what a backup fingerprint compares: `checked_in@<ms>` counts as
  `checked_in` and `not_checked_in@<ms>` as no marker, so a check-in sent again that changes
  nothing, or one applied and taken back, leaves the fingerprint where it was.

An announcement, the banner the public viewer shows, is held in memory only and is never
written to the data folder. The call to court on a match is stored with the match: refer to
[The call to court](#the-call-to-court).

A competitor list must exist before a seed can be set: a seed ranks a participant, so a rank
with nobody to attach it to is refused, not stored. Clearing a seeding is exempt, since that
is how an operator removes one, and there is nothing to attach either way.

The seed list stores the participant's own id alongside the name and dojo, and once a row
carries that id it is the one thing a seed is matched to its participant by. The name and dojo
are kept for two other jobs:

- They are what an older reader that has never heard of the id column still matches by.
- They are the fallback for a row the id column has not reached yet, matched by name and dojo
    together.

Both are needed because two competitors may share a
name across dojos, and a file that stored only the name could not say which of them the rank
belonged to.
A row without a dojo still matches by name alone when that name is unique in the roster, and
a file without the dojo or the id column is completed from the roster on first load.

### Backup archives and the backups/ folder

The app stores the backup archives it takes itself in `backups/` directly under the data root. A backup the organiser downloads is not kept there. The store recognises two backup kinds:

1. **Scheduled backups (`scheduled`)**: full-tournament copies the server takes on its own. It checks once an hour. It takes one when the newest scheduled copy is at least 24 hours old and the tournament has at least one competition. The fingerprint must also differ from that copy's (and from any copy stamped later than now, as after a clock change). A copy is also taken when the app is closed normally, if something changed since the newest daily copy. A crash or a pulled plug takes none. They use the filename pattern `<stamp>-scheduled.zip` (with an optional collision suffix such as `-2` or `-3`).
2. **Safety copies (`before-restore`)**: copies taken immediately before a restore replaces or removes data. They use the filename pattern `<stamp>-before-restore-<scope>.zip`, where scope is `tournament` or `competition` (also with an optional collision suffix).

The timestamp `<stamp>` is formatted in UTC as `20060102T150405Z`. Valid backup filenames match the regular expression:

```
^\d{8}T\d{6}Z-(scheduled|before-restore-(tournament|competition))(-[2-9]|-[1-9]\d{1,3})?\.zip$
```

When listing backup files, the store sorts by timestamp followed by numeric suffix (unsuffixed counts as 1), newest and highest first. Unknown files in `backups/` are ignored.

### The .restore/ staging folder and recovery journal

The `.restore/` folder under the data root holds temporary staging directories and recovery state during a restore operation:

- **Staging (`.restore/<token>/`)**: each restore operation generates a unique random token and stages files under `.restore/<token>/new/`. If a tournament restore is performed, `new/tournament.md` is staged with the preserved or updated admin password. Any files about to be replaced are moved to `.restore/<token>/old/`. All staged files and directories are synced to disk before renaming begins.
- **Restore journal (`.restore/<token>/journal.json`)**: format version 1. The journal lists every rename step in order. Each step specifies a kind (`out` to move an existing path into `old/`, or `in` to move a staged path from `new/` into the live location) and the relative live path (`competitions/<id>`, `tournament.md`, `qr-address.json`, `branding`, `sponsors`). The journal file is written atomically and its directory is synced to disk before any live path is moved.
- **Pending number prefixes (`.restore/prefixes-pending.json`)**: a restored competition's number prefix can collide with one already in use by a competition left in place, or by another competition in the same restore. The ID of each such competition is written to `prefixes-pending.json` before the journal is written. Once the store releases its locks, the server (or the `mobile-app restore` command, straight after the swap) reassigns non-colliding prefixes and removes this file.
- **Standing calls**: a restore ends every standing call to court as it stages the files. An undo of a restore brings back the calls that stood before it and ends calls made since. Refer to [The call to court](#the-call-to-court).
- **Pending requeues (`.restore/requeue-pending.json`)**: a restore brings no match back running. The ids of the matches the archive holds as running, keyed by the competition id as restored, are written here before the journal. Once the store releases its locks, the server (or the `mobile-app restore` command) sends each one back to the queue with its score, as the operator's send back does, writing the match's history line, and removes the file.
- **Crash recovery**: when the store initializes (`Store.init`), it inspects `.restore/`. If a staging directory contains a complete journal, the store rolls forward all steps in order, skips steps already done, syncs the directories, and removes the journal and token folder. A staging folder left without a journal (meaning the process died before the live rename phase) is deleted. If `prefixes-pending.json` or `requeue-pending.json` remains after a crash, the server reassigns the prefixes and requeues the matches at startup.

### The court-control.json file

`court-control.json` sits at the root of the data folder and records which tablet runs each shiai-jo, and from which of its court console tabs. That lets one console write for a shiai-jo at a time, and lets the server tell which results are the court's (refer to [Write guarantees](#5-write-guarantees)). It is not a tournament record. It is written as a temporary file and a rename like every other file, and a missing, unreadable or unparseable file reads as every shiai-jo free.

The file holds one object, `courts`, keyed by the shiai-jo letter. A shiai-jo with no entry is free and remembers nobody. An entry with an empty `holderKey` is free too, and is kept only while one of its displaced lists names a tab or a tablet. Each entry carries:

- `holderKey`: a one-way key (the first 16 hex characters of the SHA-256) of the holding tab's id. The raw id is never stored, so the file grants nothing.
- `deviceKey`: the same kind of key for the holding tablet's id. A result has the court's standing when it comes from a court console tab of this tablet, so a take between two tabs of one tablet keeps it.
- `device`: the holder's device word (`ipad`, `android-tablet`, `iphone`, `android-phone`, `mac`, `windows` or `device`), which the bar on the other consoles shows. Anything else reads as `device`, which the bar calls "another device".
- `since`: when the holder took the shiai-jo, in unix milliseconds on the server's clock.
- `standingFrom`: the earliest write stamp of the holding tablet that has the court's standing. It is 0 for a free shiai-jo taken at once. When a tablet took the shiai-jo from another tablet, or took back a free shiai-jo it had lost to another tablet, it is the take's own stamp. So results the old tablet recorded before the take never gain the standing. A take between two tabs of one tablet leaves it as it was.
- `pageId`: the holding tab's page load, so a late release from a reloaded page never frees the new page's claim.
- `displaced` and `displacedDevices`: the keys of the tabs and of the tablets that lost the shiai-jo to a take, oldest first, at most 8 of each.

A court console's finish or decision on a shiai-jo nobody holds claims it, with `standingFrom` 0, as opening the console would, unless its tab or tablet is on a displaced list or its tab already holds another shiai-jo. That is how a console opened with no connection comes to run its shiai-jo. A holder's last activity is kept in memory only and is not in the file.

When the holding tab gives the shiai-jo back (its page closes or reloads), the file has it free at once. But the server keeps the hold that was given back in memory for a grace of 10 seconds, so that a reload over a slow venue network gets it back before any other console. During the grace:

- A claim, or a court console's finish or decision, from a tab of that tablet takes it back. Its `since` (for the same tab) and its `standingFrom` stay as they were.
- A claim from another tablet is answered as a shiai-jo that tablet runs, and takes nothing.
- A finish or decision from another tablet is an ordinary one.
- Take control takes it at once, as from a running holder.

When the grace ends with no claim from that tablet, the shiai-jo is announced free. Replacing the whole tournament ends every grace at once. The grace is not in the file, so a server restart during one ends it: the shiai-jo is free after the restart, and the first court console to claim it takes it. The file is not part of any backup archive, so a restore never brings an old holder back. Every whole-tournament replacement clears it, because shiai-jo letters repeat from one tournament to the next: a full restore, live or from the command line, and the creation of a first tournament. An import only adds competitions and leaves the file as it is.

### The .server.lock file

`.server.lock` sits at the root of the data folder. A server that has the folder open holds a lock on it for as long as the folder stays open, whether it was started by opening the app or by the `mobile-app` command. A second server on the same folder, in the same program or another one on this computer, stops with "This folder is already open in another Bracket Creator on this computer" instead of writing beside the first. The file is empty and records nothing: the lock is held by the operating system (a `flock` on Linux and macOS, a file opened with no sharing on Windows, where the file is hidden). The system lets it go when the program ends, so a crash leaves no stale lock behind. The file itself stays in the folder, unlocked, and the next server takes it. The `mobile-app backup` and `mobile-app restore` commands run with the server stopped, and they take the lock for as long as they run, so one pointed at a folder a server has open stops with the same sentence. The file is not part of any backup archive, and a restore never brings one in.

### The qr-address.json and address-check.json files

Two small JSON files at the root of the data folder keep track of the QR codes on printouts, so the organiser can be told when a printed code points at an address the tournament no longer has. One travels with the tournament and the other belongs to the computer.

`qr-address.json` holds the print records: one entry for each printout that carries QR codes. It is a tournament record, and every whole-tournament backup carries it. The file holds one list, `records`, and each record carries:

- `kind`: what was printed. `tags-workbook` is a competition's workbook export, `tags-pdf` its tags in the Export PDFs print, `tags-cli` its tags printed from the command line, and `posters` the Posters page's print.
- `address`: the address the printout's codes point at.
- `at`: when it was printed, in unix milliseconds on the server's clock.
- `competitionId`: the competition the tags belong to. A `posters` record has none.

A record is kept once for each kind, competition and address. Printing the same thing again with the same address moves its `at` and adds no line, so the backup fingerprint moves too: a print day leaves one more scheduled copy. Marking printouts as reprinted removes exactly the records listed, each matched with its stored `at`, so a printout made again between reading the list and clearing it stays listed. A clear that matches nothing writes nothing. Neither does recording a print no later than the one stored. When the last record goes, the file is removed.

A whole-tournament restore writes the merge of two lists. The first is every record the folder holds except those of a competition the restore removes, since a restore does not unprint paper. The second is the archive's posters records and its records for the competitions it creates or replaces under their own id. A record both lists hold keeps the later time. Archive records of a competition that is copied or kept, and the folder's records of a removed one, come from neither list, and the file is removed when the merge is empty. A folder file that cannot be read refuses the restore (`file_unreadable`) before anything moves, since the safety copy cannot carry it. A folder file that can be read but does not parse counts as holding no records: the merge replaces it, the restore deletes the old bytes, and only the safety copy keeps them.

A competition archive carries no `qr-address.json`. A competition restore keeps the records of the competitions it leaves in place and of those it replaces, and drops those of any competition it removes (also on restore crash recovery and a competition-scope undo). Deleting a competition drops its records too. The creation of a first tournament on the data folder removes the file.

`address-check.json` holds the last phone test that passed and the organiser's "This address is right" confirmation. The file holds two optional objects, `pass` and `confirmation`, each left out when it is not recorded. `pass` carries `address` (the base address the test QR code carried), `addresses` (this computer's network addresses when the code was made, sorted) and `at`. `confirmation` carries `publicURL` (the Public URL confirmed), `addresses` and `at`. Both describe this computer's network, not the tournament, so the file is handled like `court-control.json`. No backup archive carries it, so it never moves the backup fingerprint, and a restore never brings one back. Every whole-tournament replacement removes it: a full restore, live or from the command line, and the creation of a first tournament. A competition restore leaves it alone. A pass or a confirmation that repeats the stored address and addresses writes nothing and keeps the stored time.

Both files are written as a temporary file and a rename, under the same lock as `tournament.md`. A missing file holds nothing. A file that cannot be read or parsed is logged as a warning and read as empty, so it never blocks a print, an export or a backup (a backup carries `qr-address.json` as it finds it). The next write of the print records, except a whole-tournament restore's merge (described above), does not throw such a file away: one that does not parse is first renamed to `qr-address.json.corrupt-<YYYYMMDD-HHMMSS UTC>`, with `-2`, `-3` and so on added when that name is taken, and one that cannot be read refuses the write. Neither file is cached: every read goes to the disk, because the `print` command can record a printout into the data folder from another process. Two processes recording at the same moment can lose one of the two records; the next print of that printout records it again.

### Archive format and manifest

Backup archives are standard zip files whose internal layout mirrors the data folder:

```
manifest.json
tournament.md                       (tournament scope only, password stripped)
qr-address.json                     (tournament scope only, when the folder holds one)
branding/<files>                    (tournament scope only)
sponsors/<files>                    (tournament scope only)
competitions/<id>/<files>           (config.md, participants.csv, seeds.csv, pools.csv,
                                     pool-matches.csv, bracket.json, competitor-status.yaml,
                                     lineups.yaml, team-members.yaml, overrides.json,
                                     history/*.jsonl, events/*.jsonl, and *.corrupt-* and
                                     bracket.json.replaced-* files)
```

Working directories (`.wal/`, `backups/`, `.restore/`), `court-control.json`, `address-check.json`, `.server.lock` and temporary and write-check files (`*.tmp`, `*.tmp-*`, `.write-check-*`) are never written into an archive.

The `manifest.json` file contains:

- `format`: integer format version (currently `1`).
- `appVersion`: version string of the application that created the archive.
- `createdAt`: UTC timestamp in ISO 8601 format.
- `scope`: `"tournament"` or `"competition"`.
- `kind`: `"manual"`, `"scheduled"`, or `"before-restore"`.
- `tournament`: object holding `{ "name": string }`.
- `competitions`: array of `{ "id": string, "name": string }` entries.
- `files`: array of `{ "path": string, "size": int64, "sha256": string }`, where `sha256` is a lowercase hexadecimal checksum.
- `fingerprint`: SHA-256 hash over every archived path and its contents, with volatile stamp fields zeroed and the `history/` and `events/` logs left out, used by scheduled backups to detect genuine changes.
- `restoreCreated`: optional array of competition IDs created during a restore. Present only when `kind` is `"before-restore"`.

### Validation caps and integrity checks

The archive reader enforces these limits before extracting or staging any files:

- Maximum 20,000 entries per zip archive (including manifest).
- Maximum 32 MB uncompressed per file entry.
- Maximum 512 MB total uncompressed size across all entries.
- Maximum 200:1 compression ratio per entry to protect against zip decompression bombs.
- Path safety: entry paths must be relative, forward-slash separated, clean, and contain no `..`, backslashes, control characters, or Windows drive prefixes. Symlinks, directory entries, and other non-regular entries are rejected. Two entries with the same path, or paths that differ only in letter case, are rejected.
- Layout validation: paths must fit within the allowed scope structure. A single-competition archive may only contain entries inside `competitions/<id>/` and holds exactly one competition (a `before-restore` competition copy holds at most one). Every competition folder must contain `config.md`.
- Checksums and manifest consistency: every file in the archive must appear in `manifest.json`, every manifest entry must exist in the zip, and its uncompressed size and SHA-256 checksum must match.
- Format version: an archive whose `format` is newer than 1 is refused.

The HTTP restore routes also cap the upload body at 64 MB (`MaxImportBodyBytes`), before the archive reader sees it.

## 5. Write guarantees

**Every file write is atomic.** The bytes go to a temporary file in the same directory, are
flushed to disk, and are then renamed over the target, with the directory entry flushed too.
A power cut never leaves a half written results file: a reader sees either the previous
version or the new one.

**Writes to one competition are serialised.** Each competition has its own lock. A score
write takes it for the whole read, modify and write cycle, and reads from disk rather than
from cache while holding it, so two writes to the same competition cannot interleave.

**Multi file changes are transactional.** Some actions touch several files at once, for
example recording a withdrawal writes the match result, the competitor eligibility record
and the updated bracket. Similarly, match writes, their append-only score event logs in
`events/<matchId>.jsonl`, and their audit trail in `history/<matchId>.jsonl` are staged in the
same transaction as the match result (in `pool-matches.csv` or `bracket.json`). Those run as a
transaction: the intended writes are collected in memory, committed to a write ahead log in
`.wal/`, and only then applied. A transaction that fails before its commit writes nothing,
and one that staged nothing writes no log at all. If the process stops after the commit, the
log is replayed at the next startup, so the group either lands completely or not at all.
A participant edit is one such group. The roster, the seeds and, while the competition is
draw-ready, the pools, pool matches and bracket it renames the competitor in land together or
not at all. So an edit the draw cannot take is refused whole.

A swap of two competitors in a drawn competition that has not started is another such group:
the pools, the pool matches, the bracket and, in a team competition, the two teams' lineups
land together or not at all. A swap is allowed only while the competition is draw-ready and
nothing has been fought; the first recorded result starts the competition and fixes the draw.
Every side, winner and bracket slot naming either competitor takes the other's id and name in
one pass, while courts, times, match ids and the qualifier labels a pools draw writes into
the bracket stay as they were. A seeded competitor is never swapped, so a swap never changes
what the knockout is built from and nothing is rebuilt or scheduled again. A swap
writes no match history, since nothing was fought. The eligibility records and check-ins are
keyed by participant id, so they stay with the competitor. A swap sent again after it landed
finds each competitor at the other's place and changes nothing.

A start or a result sent by a device that loaded a match before the swap names the old
pairing, so it is refused as a side mismatch, writes nothing and does not start the
competition. A decision names a side by its colour only, so it carries the participant ids
its writer saw, and ids that differ from the stored pairing are refused the same way.

The dojo separation summary (each pair of competitors of one dojo and the earliest match
where they can meet), the swap suggestions and the verdicts offered for a competitor picked
to swap are never stored. All three are worked out from the stored draw on every read, so
none can go stale against a draw that was changed.

A staged step can also remove a file, applied in its place among the writes. Moving the team
members of a competition recorded by version 2.0.0 from `squads.yaml` onto `team-members.yaml`
is such a step when it happens inside a transaction. The new file and the removal of the old one
land together, or neither does. An earlier version of the app does not apply a log that holds a
removal. It logs that it could not, and leaves the log in `.wal/` for this version to finish.
The exception is when the earlier version has since rewritten one of its files, as the next
paragraph describes. A
log written by a later version than the one running stops the app at startup; start that later
version to finish it.

Every log this version writes records what each of its files held at the commit. This version
can keep a log in `.wal/` while it goes on (applying or removing it failed). Such a log is
finished before the next read or write of that competition, as described below, so its own later
changes never rewrite the log's files first. A log an earlier version could not apply, or one whose files were
changed outside the app, can still have its files rewritten before it is replayed. Replaying such
a log would put the older content back, so neither the next startup nor a backup applies it. At startup it is renamed to end in
`.stale`, kept in `.wal/`, and an error naming it is logged. The change it holds is not applied
and the app never reads that file again. Check the data the error names, then delete the file. A
log written by an earlier version records nothing about its files, so it is replayed as before.
Its files are still read first, so the checks below apply to it too.

Three faults with a log are handled at startup:

- If a log, or a file a log names, cannot be read at startup (its permissions or the disk refuse
    it), the app does not start, and names the file. Fix access to that file and start again. The
    log then replays as usual, still checked against its files.
- If a file a log names lies outside the data folder, the log was written while the data folder
    had another path (the folder was moved or renamed). The app does not start and says so. Start
    it with the folder the log was written under (the path the error names), or move the log out
    of `.wal/` to leave its change unapplied. A log that names no competition's folder and cannot
    be applied stops startup the same way, for the same cause. This version takes the data
    folder's full path at startup. So for a log it wrote, naming the same folder by a relative or
    an absolute path never causes this. A path that goes through a link to the folder counts as
    another path. A log an earlier version wrote may name its files relative to the folder the app
    was started from. The error then says that, and quotes the relative path as the log records it
    (the log file the error names, as `<id>.json`, lists those paths). The cure is to start the
    app from the folder that path is relative to, the folder that holds its first folder (or to
    move the log out of `.wal/`).
- A log whose content is damaged, so that it is not a log any version can read, holds nothing
    that can be applied. At startup it is renamed to end in `.invalid` and kept in `.wal/`, and
    the other logs replay as usual. One error is logged saying that a change saved just before
    the restart may not have landed. Check the last results entered before the restart and enter
    again any that is missing. The renamed file is never read again, and the next startup does
    not report it. If it cannot be renamed, the app does not start. A backup leaves a damaged log
    alone; only startup renames it.

If committing a log fails, the log is removed, so a change reported as failed never lands later.
If the log cannot be removed, or the log is committed but writing its files then fails, the change
is kept. The request still answers 500, and the server log names the disk fault. The change is
written before the next read or write of that competition, or at the next startup. A 500 on a save
can therefore mean the change will still land, so reload before entering it again. While the disk
still refuses the kept change:

- **Writes.** Every write to that competition is refused with a 500 and writes nothing. The
  server log names the disk fault and says that this write was not saved, and the kept change is
  tried again before the next write.
- **Reads.** Reads go on meanwhile, and may show only part of the kept change until it lands. A
  read tries the kept change again too, but after a try fails, reads wait 5 seconds before the
  next one, so pages and displays are not held up by a disk that keeps refusing. The first failure
  is logged as a warning, once, naming the log file in `.wal/`.
- **Backups.** A backup that includes that competition is refused. A download of the tournament
  or of that competition answers 409 (`pending_write_unsettled`), and so does a restore that
  replaces or removes that competition, before its safety copy is taken. The daily scheduled copy
  is not taken: the server log gives a warning, and it is tried again an hour later. Nor is the
  copy taken when the app is closed normally: the server log gives a warning, and the app closes
  without it. To keep a copy meanwhile, stop the server and copy the data folder.
- **Once the disk accepts it.** The kept change lands first, and the write or read that asked goes
  on top of it. Nothing announces the change to other screens: they show it at their next refresh,
  or with the next change made to that competition.
- **If it can never land.** When a folder the log names was removed outside the app, restore that
  folder, or set the log aside by renaming it so its name no longer ends in `.json` (its change is
  then not applied). The competition's next write then goes ahead, with no restart.
- **At startup.** Once a log of a competition cannot be applied, that competition's later logs
  wait behind it and land after it, in order, with the competition's next write or read.

A log of another competition that cannot be checked (a file it names cannot be read) does not hold
this up: it stops only its own competition's retries, a backup that includes that competition, and
the next startup.

```mermaid
sequenceDiagram
    autonumber
    participant C as Caller
    participant S as Store
    participant L as Log
    participant F as .wal/ and files

    C->>S: begin on a competition
    S->>S: lock the competition
    S->>L: open, in memory
    S->>C: run the work
    C->>L: stage writes, in memory
    C-->>S: work returns
    alt error
        S->>L: drop staged writes
        S->>S: drop touched caches
    else nothing staged
        S->>S: skip the log
    else writes staged
        L->>F: commit the log file
        L->>F: apply each write
        L->>F: remove the log file
    end
    S->>S: unlock
    S-->>C: result
```

The numbers match the steps in the diagram:

* **1 to 3.** The caller asks for a transaction on one competition. The store takes that
  competition's lock and opens a write ahead log, which exists only in memory so far.
* **4 to 6.** The caller's work runs, and each file it saves is staged in the log in memory
  rather than written.
* **7 and 8.** If the work returns an error, the staged writes are dropped and the cached copies
  of the files they touched are forgotten, so the next read sees the files as they were.
  Nothing is written.
* **9.** If the work staged nothing, there is no log to commit, apply or remove.
* **10 to 12.** Otherwise the log is committed as a file in `.wal/`, each write is applied
  atomically, and the log file is removed. If applying stops midway, the log stays in `.wal/`
  and is finished before the next read or write of the competition, or replayed at the next
  startup. A competition holding such a log is finished at step 2, before its lock is used for
  anything else.
* **13 and 14.** The store releases the lock and answers the caller.

**Concurrent writes are merged, never dropped.** A match result is split into groups of
fields that change together:

- The scoreline.
- The verdict (status, winner, decision and the notes that describe it).
- The overtime.
- The engi flags.
- The representative players.
- Each side's fighter picked for a representative bout (one group per side).
- Each bout of a team match, on its own.

A write names the groups it changes, and each group records
the time of the last change applied to it. A change applies only when it was made no earlier
than the stored change to the same group. So two operators changing different things both
land, whatever order their writes arrive in. For example, one records the overtime while
another enters a point, or two bouts of a team match are scored on two boards. A group a write
does not change is never overwritten. When two writes change the same group, the one made
later stays. The other is not discarded: it is kept in the match's history with its values.
The times compared are when each change was made, never when it arrived. So a court coming back
from an outage cannot overwrite a newer change recorded elsewhere, and its own changes to things
nobody touched since still land. A write all of whose changes are outranked is reported as
not applied (the operator sees an explicit notice naming that it was kept in the history).
One applied in part says which groups were held. A write that does not name its groups
counts as changing every group it carries.

**A finished match is closed.** Changes are compared in the order they were made, never the
order they arrived. Once a finish or a decision (kiken, fusenpai, fusensho, a judges'
decision, a representative bout verdict or a drawn result) is recorded, any tap or scoring
write made after it is not applied. It is kept in the match's history with the reason "the
match was already finished". The device is told that the match is finished and that the
way to change it is Correct. The finished result stays as it was recorded: nothing is
reopened and no winner is worked out again. This holds whichever change arrives first. A tap
that reaches the server before a finish made earlier is applied at that moment. It is moved
out of the match into the history when the finish arrives, so both orders end in the same
match and the same kept change. One exception: a competitor's tap on the public score sheet of
a self-run event, sent to a finished match, is refused outright with the message that the result
has already been reported. It leaves no log entry and no history line.

A tap made before the finish that the finish's writer had not seen does not join the
finished result either. The finish governs every scoring group at its stamp, the ones it names
and the ones it does not. So the scoreline the finish stands on stays and the tap is kept in the
history, whichever arrives first. A tap the writer had seen is already part of the finish, so
nothing is lost or counted twice. What the writer had seen is the basis its write sent. A
finish from a release that sent none is taken to have seen every tap made before it. A decision's points are worked out from the changes made before it rather than
copied from the value it carries. The side that did not withdraw takes the circles, and the
points the withdrawing competitor had already struck stay. A fixed-order team match closed by a
match level kiken, fusenpai or fusensho keeps the bouts that a device which had not seen the
decision scored. The decision credits only the bouts still without a result. A kachinuki match,
and a team match closed by a finish, stay closed whole.

**The first recorded result stands.** Two devices can finish the same match. In the order the
changes were made, a later finish or decision from a device that did not see the result in
force is a rival. A rival is not applied, in the same way as a tap. It is kept in the history
with the match closed reason, whichever of the two arrived first. A result is no rival when its
writer saw the one in force, as a correction does (it names a reason). A reopen and a send back
to the queue are never rivals. The same applies to a
knockout match whose next match has been played or has started. A rival that would replace
the stored result is not applied, and the history says that the next round was already
fought, or has already started.

**The court's result counts.** One writer is the exception to the rule above: the court console
of the tablet that runs the match's shiai-jo, as `court-control.json` records it. The server
judges each finish or decision on arrival: it has the court's standing when its tablet runs the
shiai-jo the match is on at that moment, through any of its court console tabs, and it was made
at or after that tablet's `standingFrom`. In a self-run tournament, no result has the standing.
Neither the tab's id nor the tablet's is kept with the write; its baseline line in
the score log carries `court: true` instead, and a line written before the field existed reads
false, which is how it was recorded. A result with the court's standing is no rival of a result
another device recorded that it never saw: it replaces it in either arrival order. The replaced
result is kept in the history as replaced by the court's result, and the court's own taps made
after the replaced result count. Two results from devices without the standing, and two results
that both had it, keep the first recorded result. Other matches may already be built on the
result the court's would replace: a later Swiss round paired from it, a tie-break or
representative match added from the standings it decided, or the competition finished. The
court's result is then held instead, as a late result is held once the next knockout match was
played, and the history says that other matches were already built on it. That wait is the
court's alone: a late result from any other screen keeps the rules above.

A finish that would leave a knockout match without a winner is refused as invalid, and the
match keeps the result it had. The operator resolves the tie first:

- In a team match, with a representative bout, or with overtime on the final kachinuki bout.
- In an individual match, with overtime (encho) or a judges' decision (hantei).

An engi finish whose flag total is not 1, 3
or 5 is refused too. It is a wrong flag count, so the whole panel's flags are entered.

An out of order running write from the same device session (an older save arriving after a
newer one) is not applied, and is kept whole in the history as an older revision of that board.

A deliberate correction is subject to the same rule, which matters most when it was made
without a connection. Correcting the result you are looking at works normally. Correcting
a result that has since been changed by someone else does not overwrite them. The
correction's outranked parts are held and reported, exactly as any other out of date write
would be. That is the point. A correction saved during an outage can reach the server
hours later, long after the match has moved on. The operator who wrote it has no way of
knowing what happened in between.

**Every write and every tap is kept in the match's history.** Each match has an append only
history file in the competition's `history/` folder, one line per write that reached it and one
per tap. A line records:

- When the change was made.
- When the server received it.
- Which endpoint it came through (a tap's is `event`).
- The groups it changed and, for each, whether it was applied or held, with the held values.

A `requeue` line written by a court move also holds `court`, the shiai-jo the
match was moved to. A tap's line also holds the tap and what became of it (applied, recorded in a
finish that had seen it, capped, turned away because the match was finished, and so on). A tap
whose fate changes later, because a finish made before it arrives afterwards, gets a second line
saying so. A held group that says exactly what is already stored (for example "no overtime"
over a match with none) is no loss. So it is recorded as unchanged and its value is not kept.
When a rule held changes rather than their times, the line also says why. The reason is one of
these:

- An older revision of the same running board.
- A match that was already finished.
- An engi result whose flags and winner are kept together.
- A representative bout that was removed.
- A next round that was already fought or has already started.
- A result the court's result replaced.
- A court result that other matches were already built on.

The history is written in the same
transaction as the match, so the two land together or not at all. A write refused
outright (an invalid payload, the wrong competitors) leaves no line. Reopening, requeueing,
overriding a winner and the other server actions that change a result write their own line.
The history goes with its competition, and with a discarded draw, since a draw generated again
reuses the match ids.

**Score events use per-match event sourcing.** Each match has an append only score event log
stored at `competitions/<id>/events/<matchId>.jsonl`. The log consists of JSON lines, each
stamped with format version `"v": 1`. Each line is one of two kinds:

- An event line: a scoring tap such as an ippon, foul, encho, or flag.
- A baseline line: the state left by a non-tap write such as a finish, decision, correction, or
    migration.

The pattern is explicitly per-match event sourcing
(the match is rebuilt by replaying its log in timestamp order) with a client-side transactional
outbox. The app uses no message broker. Offline tablets hold the queue, and order comes from when
a tap was made, not when it arrived. The app is one binary that keeps its data in files.

A tap is one event, and it carries:

- Its own id.
- The device's session, and a sequence number within it.
- The time it was made.

The device sends taps in batches to the match's score events endpoint.
The server answers every batch with one outcome per tap, even for a tap it did not apply,
so a device never has to retry a tap that no retry can fix. Sending a tap again with the same
id is harmless: the server recognises it and logs it once. Taps from different devices
interleave in the order they were made, so a tablet that was offline for a while adds its
taps where they belong. The sequence numbers let the server tell a device which of its taps it
never received. A whole write (a finish, a decision, a correction, a reopen, a send back to the
queue) enters the same log as a baseline line, stamped with the time it was made. So a tap and a
whole write are ordered against each other by the same rule. Refer to
[Client resilience on flaky Wi-Fi](network-architecture.md#4-client-resilience-on-flaky-wi-fi)
for a diagram of one match's taps, from the device's outbox to the server's answer and the
taps turned away later, and for which writes are outbox entries.

The server adds events of its own to the same log, under the session `server` and with no
sequence number. They are the fighters of a kachinuki encounter's first bout: the first fighters
of the match's lineup, which no device sends. That lineup is the one the match fields, with
its empty places filled by member number as
[Tournament and competition structure](#2-tournament-and-competition-structure) describes for
kachinuki. So on a match with no lineup at all they are each team's member 1, whether or not
that member has a name. The server adds
them only where the first bout holds other names: when a write makes or changes that bout, and
when a lineup or team member changes. They are ordered against the taps like any tap and never
turn one away. They name who fought, never a score, so they reach a finished encounter too
without moving its result. The session `server` is reserved: a device that sends events under it is
refused. A point entered on a kachinuki bout after it was removed, from a device that had not
seen the removal, does not make the bout again, since it would have no fighters. It is kept in
the match's history. Picking the bout's fighters adds it again.

Three figures are derived by the replay and stored beside the match, so that a reader does not
have to replay the log:

- The id of each mark. A removal names its mark by id, so two devices removing two different
  marks both land.
- The number of log lines the stored match was derived from (`ScoreVersion`). It only grows, so
  a screen can tell which of two copies of a running match is older without comparing clocks.
- For each device session, the highest tap number the log holds (`EventSeqs`).

A fourth list names every tap of a device that the log holds and the server does not apply now,
with its outcome (`TurnedAway`). A tap the server first applied can be turned away when a finish
that never saw it arrives after it. The device that made it reads that from the next copy of the
match it receives and tells its operator. The list keeps each device session's latest, at most
128 of a session and 512 on the match. When the sessions together hold more, each keeps the same
share, the largest that fits. So a device with fewer taps listed keeps all of its own, and no
device's taps are pushed out by another's.
Beside it, `ReplacedResult` names the newest result the court's result replaced. It
holds the write id its device sent with that result and the stamp it was recorded at. That
result was answered as applied, so its device learns from the next copy of the match it
receives that the court's result stands instead. A result sent without a write id cannot be
named and is left out. A result that arrives after the court's and is replaced on arrival is
told on its own answer instead.

The score event log is the source of truth for match scoring, while the match result stored in
`pool-matches.csv` or `bracket.json` acts as a materialized cache derived by the replay. This
differs from the match history in `history/`. The score log records the raw events and baselines
that construct the score. The match history keeps one line for every write and every tap that
reached the match. It records whether each change was applied or held, the door it came through,
and the reason when one was held. Both the score log append and the history entry are written in the same
transaction as the match through the write ahead log, ensuring they land together. A log line
with an unknown format version is refused on load naming the file and line. The log is the
truth, and an unrecognized line is never skipped or guessed at.

The merge needs the time of each stored change to compare against, so it only works where
those times are saved. They are saved for every match, in both files. The results file holds
`GroupStamps` at column index 29, followed by `MarkIDs` at index 30, `ScoreVersion` at index 31,
`EventSeqs` at index 32, `TurnedAway` at index 33, `ReplacedResult` at index 34 and `Call`
at index 35. The bracket file holds them too. Saving
them in both is what makes the rule the same wherever a match happens to be
in the competition. A match saved before the per group times existed has only
one time for the whole result, and every group reads as changed then, so it is compared exactly
as before. A running save from a client that does not send a time counts as unstamped and
always applies. The merge discriminates only when both sides carry a stamp, so it can never
silently hold a legitimate change. A result the server orders itself takes the server's time
instead, never older than the stored result. Such a result is a finish or correction that
arrives without a time, or any change a server action builds, such as a quick score. So it still
applies, and a save made before it but arriving later is ordered against it rather than
overwriting it.

The comparison only holds if the two clocks agree, so a timestamp that is far enough in the
future to be impossible is refused and reported rather than trusted or quietly discarded.
Both of the alternatives lose work:

- Trusting it lets that one write beat every later result until real time catches up with the
    stamp, which freezes the match for the whole of that window.
- Discarding it makes the write count as unstamped, and an unstamped write always applies, so
    the device with the wrong clock overwrites a newer result recorded elsewhere and nobody is
    told.

A few seconds ahead is ordinary and is accepted, since a device learns the
server time over the network and a little drift is normal. Beyond that the device is told
its clock is wrong and nothing is written. The app resyncs its clock, re-stamps the queued write
and sends it again by itself. Sending it again is safe precisely because the refused write
never landed. A tap is checked the same way, tap by tap within a batch: one
stamped too far ahead is not logged, and the device stamps it again and sends it under the same id.

The check is applied when the write arrives, not when it was stamped, so a write held in
the outbox escapes it in proportion to how long it waited. A device whose clock is ahead by
less than the time its write spent queued delivers a stamp that has already fallen into the
server's past. There it is honoured like any other, and it can still beat a result recorded
moments later on another court. What the check catches is a clock wrong by more than the
queue age plus the few seconds of tolerance, which is the case that would otherwise freeze
the match or overwrite a newer result with nobody told.

When a queued write is refused for a wrong clock, the app learns the server time again and
rebuilds the stamp before retrying it, and does so again on every later retry. It does this two ways and keeps whichever answer is
older:

- The first way reads the moment the result was entered and adds the freshly learned offset.
    That is right so long as the device clock has not moved in between.
- The second way measures how long the result has been waiting on a steadily ticking timer that
    a clock correction cannot move, and subtracts that from the current server time. That is
    right even if the clock was corrected, but can understate the wait if the device slept.

Keeping the older answer is a deliberate safety choice rather than a coin toss. Too old, and
this result can only lose a comparison it might have won, which costs the operator a re-entry
they are already being told about. Too new, and a result entered before the outage could quietly
beat one recorded during it, which is the silent overwrite the whole check exists to prevent.
Where the two answers disagree, the recoverable mistake is the one to make.

One case needs the operator, and it is worth stating plainly. The steady timer is measured
from the moment the page was opened, so it means nothing to a page that has since been reloaded
or to a second tab. If the clock is corrected across a reload, the rebuilt stamp can be wrong
again and the result refused a second time. It is then kept, never dropped. It stays queued and
held, and the operator is told once that this device's clock is wrong. It is re-stamped and sent
again on every retry until it lands. While it is held, the writes of the same match queued
behind it wait for it. So the operator does one of two things:

- Fixes the device clock.
- Discards the held write and enters the result again from a device whose clock is right.

The held write can be discarded
from its score editor or from the list of held writes.

### When a file is wrong

Section 1 promises that a wrong cell is repairable by hand, but not what happens when a hand
edit is itself wrong. Two things can be wrong, and they behave differently: a single cell that
will not parse, and a whole file that will not parse.

**A wrong cell degrades, and the file keeps loading.** A malformed cell falls back to its
documented default and never fails the row it lives in or the load the row belongs to. For
example:

- A team match's sub-bout cell that will not parse as JSON loads as an empty encounter rather
    than aborting the read.
- A seed row missing its rank or name, or too short to hold them, is skipped rather than
    guessed.
- A number that will not parse is left at the column's documented default, and a negative count
    is clamped to zero.

One bad cell cannot stop a tournament. Two cases go further and discard data outright, because
there is nothing safe to default to:

- A legacy judges'-decision flag with no attributable winner is dropped rather than guessed onto
    a side.
- A hand-edited bracket file carrying both a legacy score string and the current ippon arrays
    keeps the arrays and clears the string.

**A degraded cell is kept, not overwritten.** The results file is rewritten in full every time
any match in it is scored. A cell that read as empty would otherwise be written back as
empty, so the bytes needed to repair it would be gone within seconds of the next bout. A
sub-bout cell that will not parse is therefore held exactly as it was read and written back
unchanged for as long as the encounter stays empty. Re-entering the encounter in the app
replaces it, which is the other way to repair it. While it is unrepaired, the operator console
marks the match and the pool standings it feeds. It marks them because an encounter that loads
as empty contributes no individual victories and no points. Those are the figures a pool tied on
wins is separated on.

**A wrong file fails the load, and nothing is written to it.** When the damage is structural,
a bracket file that is not valid JSON or a results file whose rows no longer parse as CSV,
there is no row left to degrade. The load fails and every write to that file is refused, so
the competition stops rather than continuing from a half-read record. The file is left exactly
as it was: refusing the write is what makes a repair possible. The app reports which file
failed, the line and column, and what the parser found there, so the fault can be found in the
editor already open.

Repairing the file and reloading is always the option that loses nothing. When that is not
possible, what else can be done about an unreadable bracket file depends on where the draw it
held was written down, which is decided by the competition's format. In every case the file
itself is renamed aside rather than deleted, keeping the name it had with `.corrupt-` and a
timestamp appended, so it stays in the competition's folder for a later repair by hand.

**Pools then knockout.** The knockout can be reset. The draw survives in the pool file, so the
tree is built again from it and every finished pool has its qualifiers seeded back in. That
trade is real, and the console states it. The knockout results are not recorded anywhere else
and have to be re-entered from the score sheets. The rebuilt pairings should be checked
against the printed bracket, because the tree is laid out by the current draw algorithm, and the
one that produced the original died with the file.

The knockout can also be rebuilt while its file reads fine, in one case: an earlier version saved
it with no place for someone who qualified, and none of its matches has started. The old file is
kept as `bracket.json.replaced-` and a timestamp. The history and event files of its matches are
removed, because the new matches use the same ids.

**League and Swiss.** Nothing is rebuilt, because neither format draws a knockout bracket at
all. A bracket file in one of these competitions is left over and unused, so moving it aside is
the whole repair and no result is affected.

**Direct elimination.** There is no reset. The bracket file is the only record of who was drawn
against whom, so rebuilding would produce a different set of pairings rather than restore the
original, and it would then disagree with the bracket already printed. The app refuses it and
says why. The same refusal covers a competition whose format is missing or unrecognised, which
a hand edit to the config file can produce: those are drawn as direct elimination, so the file
is the only record of their draw too.

Anyone repairing a file mid tournament should read all of this as: fix the cell, reload, and
check the record, rather than trusting that a malformed edit would have been rejected.

## 6. How the model maps onto rows

The results file is row oriented, and a match is not flat. The mapping between the two is
mechanical: every persisted fact has exactly one representation, and the file holds the
same facts as the structs, encoded for a spreadsheet rather than for a parser. Nesting,
delimited lists, and a mark folded into the score: reading `pool-matches.csv` alone turns
up three encodings worth knowing.

**A team match nests.** The sub bouts are stored as a JSON document inside a single CSV
cell. That keeps the file to one row per match, at the cost of the richest data in a team
competition not being readable as columns.

**Lists sit inside cells.** A side's struck points are joined with `|` in one field, so a
two point match reads `M|K` rather than occupying two columns.

**The judges' decision rides in the score.** A match won on referee decision has no column
of its own. The mark occupies a point slot in the winner's score field, which is exactly how
it is drawn on a paper score sheet, and it stays there when the file is read. The mark is
part of the recorded score, but everything that counts points knows to skip it, so it can
never inflate a result.

Appending columns and leaving some fields unwritten are the two consequences that follow:

* Column position is the contract. New fields are appended. A file written by an older
  version stays readable because the reader leaves each missing trailing column at its
  documented default. The default is empty for most columns and `-1` for the round number,
  which means unknown. `MarkIDs` at column index 30, `ScoreVersion` at index 31, `EventSeqs`
  at index 32, `TurnedAway` at index 33, `ReplacedResult` at index 34 and `Call` at index 35
  default to empty, 0, empty, empty, empty and empty. A file written before `ReplacedResult`
  or `Call` existed reads it empty, which is what it was, so it needs no migration.
* Some fields are useful only in flight and are not written at all. Transient client revision
  markers used to discard out of order writes within a single session are one example. Others
  are a write's own id, what its writer had in view, the groups it names and the endpoint it
  came through. Those judge the write and are then kept only in the score log and the history. By
  contrast, the log-derived `ScoreVersion` is persisted in `pool-matches.csv` and `bracket.json` so readers
  can order running match updates against incoming events. A match's queue position is
  another in-flight field. It is derived from court, status and scheduled time each time a match
  list is served, so the queue shrinks as matches finish. Persisting it would let a stale copy
  disagree with the schedule it was drawn from, so it is
  excluded from `pool-matches.csv` by name, on top of carrying a tag that already keeps it out
  of the YAML-marshalled forms. A court move places a match in its new court's queue through
  the scheduled time, which is persisted. A confirmed running match goes first: it takes a
  time one minute before the court's earliest timed waiting match, or that same time when it
  is 00:00. A waiting match goes last: one minute after the court's latest timed waiting
  match, or that same time when it is 23:59. A match whose own time already sorts ahead of
  (running) or behind (waiting) every one of them keeps it. Only a waiting match with both
  competitors known counts: a knockout match whose side is still a feeder ("Winner of ...",
  "Pool A-1st") or a bronze match's empty side is not a queue entry yet. A time not in
  two-digit `HH:MM` (a legacy "9:45") is not compared. A pool bout ignores its own
  competition's knockout, which is then pushed after the pool phase on that court, never past
  23:59. Where the court's waiting matches have no time at all, a moved waiting match is left
  without one too and sorts last with them, while a running match keeps its own time and sorts
  ahead of them. Where the court has no waiting match, the moved match keeps its own time, and
  a finished match always does.

If the storage were rebuilt around queries rather than around people reading it, the shape
would differ: a match side table would replace the paired columns, and sub bouts would be
rows rather than an embedded document. That would trade away the inspect and repair
properties in [section 1](#1-why-files), so the storage stays shaped for people.

## 7. How the layout is enforced

A single defined column order and a round trip guard on every file hold the layout to its
contract:

* **The results file's layout is defined once.** The header, the row writer and the reader
  all derive from a single ordered column list, so the three cannot disagree. A golden test
  pins the exact bytes. The ordered list, never Go struct order, is the on disk contract.

    Only the results file is built this way, because only it earns the machinery: it is by
    far the widest, and it is the one that grows a column whenever the rules do. Of the
    others, two could not use a positional column list at all: the roster file's layout
    varies by row, and the seed file is read by column name rather than position. A third
    derives a column from row order rather than from a field (pools.csv). The round trip
    guard that follows protects each of them.
* **Every CSV file has a round trip guard.** Each guard sweeps the persisted struct's
  fields and fails when a field neither survives a save and reload nor appears in an
  allow list with the reason it is legitimately transient. The files persisted by
  marshalling a whole structure are immune by construction, and a companion test pins the
  property that makes them immune.
