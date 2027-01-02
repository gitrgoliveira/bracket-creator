# Team tournaments

Team tournaments work with any of the four formats described in [Tournament formats](formats.md). The format controls how rounds and brackets are structured. The team setting changes how individual bouts are grouped into team encounters and how standings are calculated.

## Team lineups

A team's lineup is its fighting order across the five positions: Senpo, Jiho, Chuken, Fukusho, and Taisho. A 3-person team fights as Senpo, Chuken, and Taisho, and a team of any other size numbers its positions.

A team keeps the lineup of its previous team match unless you enter a new one for a match. The **Lineups** page sets each team's **Starting lineup**, which its first match uses unless that match has a lineup of its own. It can also set the lineup of any one of the team's matches. Pick the team, then choose **Starting lineup** or one of its matches in **Lineup for**. A lineup you enter for a match is used for that match and for every later match of the team, until you enter another. It never changes an earlier match. Changing a match's lineup also changes every later match of the team that carries it, including matches already played. The exception is a kachinuki encounter that has started: it keeps the lineup it started with (refer to [Scoring a kachinuki encounter](#scoring-a-kachinuki-encounter)).

Matches count in their order: pool matches by their number in the pool, then the knockout by round, with the 3rd-place match last. **Lineup for** lists a team's matches in that order. In that order, the lineup a team fields in a match is the first of these that exists:

1. The lineup entered for that match.
2. The latest lineup the team had before it: one entered for an earlier match of the team, or its **Starting lineup**.

The lineup panel for a match says where the lineup it shows comes from: **Lineup for this match**, **Same as** the earlier match it is carried from, or **Starting lineup**. These other places use the same lineup as the panel:

- the score sheet
- the viewer
- the court display
- the streaming overlay
- the Kachinuki Detail sheet of the export

In the panel, a box that holds a team member reads with the member's number, for example "T1.3 Sano", or "T1.3" alone while that member has no name yet. Before the draw gives the team a number, it reads "Slot 3 Sano".

A kachinuki team with no saved lineup fights in member number order: member 1 first, then each member up to the team size, whether or not the member has a name yet. A reserve fights only where you place them, in the lineup or on a bout. Number order never seats one. A saved lineup that leaves places empty has those places filled the same way, by the lowest-numbered member up to the team size that the lineup does not already place elsewhere. In the lineup panel of a kachinuki match, each empty place shows in amber the member who fights there if you change nothing, for example "T1.1 Ishida". Amber means the place is open to editing and holds that member by default. The default is only shown: nothing is saved until you pick someone, and picking a member replaces it. After each pick the panel works out the other defaults again, so they follow what you have chosen. While it is working them out, or if it cannot, an empty place shows a plain "Add player…" box. The panel tries again a few seconds later, up to three times. Typing a name over a default whose member has no name yet gives that member the name, so nobody new is added to the team. Fixed-order team matches keep an empty place as an empty box.

![The Lineups tab: a team and lineup selector above a completed fighting order, with a competitor picked for each of the five positions (Senpo, Jiho, Chuken, Fukusho, Taisho) from a numbered list, and the Team members list beneath it with a Rename and a Clear name control on each named position.](../../screenshots/team-lineup.png)

To go back to the previous match's lineup, choose **Use the previous match's lineup**, on the **Lineups** page or at the top of the lineup panel. It appears while the lineup shown is the match's own. It asks first, then removes that lineup, so the match carries the team's previous lineup again. Every later match that has no lineup of its own follows it.

Saving a lineup writes only the positions you changed. If someone saves a change to another position of the same lineup from a different device, both changes are kept, whichever save arrives first, even when yours is sent later because this device was offline. If you both changed the same position, the change made last is kept, whichever arrives last. The first time you save a match's own lineup, the positions you did not change keep what the match carried when you made your change. A change to the starting lineup or to an earlier match's lineup may arrive after yours. If it was made before yours, it still reaches those positions. If it was made after yours, it does not. A save made while this device is offline says "Not sent yet: saved on this device, and sent when the connection returns." and is sent once the connection is back.

Changes you make to a lineup and have not saved are kept in that browser tab. A reload, going back, or closing the lineup panel does not lose them. When you open the same lineup again, on the **Lineups** page or in the lineup panel, it shows **Unsaved lineup changes restored**. Its **Discard** button puts the saved lineup back. Nothing is saved until you press **Save lineup**. If the lineup changed in the meantime, for example saved from another device, the kept changes are not applied. A notice lists the names that were not restored.

Lineups that an earlier version of the app saved on the **Lineups** page for a round are converted when the app starts. Every match then shows the lineup that version showed for it. Each match the team is seated in gets that lineup as its own. A match the team reaches later, such as its next knockout match, gets it as soon as the team is seated there. You can change or remove any of these like any other match's lineup, and a lineup you remove stays removed. A team with no **Starting lineup** gets the lineup of its latest round as its **Starting lineup**. That is what that version showed before the team's first saved round. The round lineups themselves are removed once the competition is completed.

That version also used a lineup entered for a match for that match only. A team that had one is converted the same way. Each of its matches shows what that version showed there: the lineup entered for that match, else the team's **Starting lineup**, or no lineup when the team had none. A lineup you enter after the upgrade is carried to later matches as usual.

Discarding a draw removes the lineups of its matches, including those converted from an earlier version, since a new draw makes new matches. The new draw's matches are given the lineups converted from round lineups again, and each team's **Starting lineup** stays. Lineups that version entered for a match went with the old draw, so those teams carry their lineups like any other.

### Team members

A team's people are its members. A team starts with one position per fighter
the competition's team size defines, plus two reserve positions, each numbered
and waiting for a name. The **Lineups** page is the one place to name, rename,
add and clear a team's people. Build the list as you go, picking an existing
member for a position or typing a new name.

Every position a team has is offered, including the ones still waiting for a
name. You can field a fighter by number first and fill the name in later. A
fighter picked that way counts in every format, winner-stays-on included.
Typing a name that already belongs to a member simply picks that member, with
nothing created and nothing to confirm, whatever case or accents you type it with. Member
names are stored title-cased, by the same rule as competitor names (refer to
[How names are stored](input-format.md#how-names-are-stored)). For example, `sato ken` is saved as `Sato Ken` and
`ken 2nd` as `Ken 2nd`. A fighter typed into a lineup without picking a
member is saved the same way. A new name instead names the position's
blank slot when one is free. When none is left, the app adds a new position
to the team in the same step. On the Lineups page it confirms both of those
first, so a mistyped name cannot quietly create a person nobody expected. The
match lineup panel and the score sheet apply the name when you save.

Nobody can be placed at two positions of the same lineup. Those pickers do not
offer a fighter who is already placed, and a name typed for one is refused with
the position they hold. A winner-stays-on bout after the first is not a lineup
position. Its list offers everyone: the fighter who stayed on is meant to
appear again.

Renaming a member keeps them attached to everything they have already done. A
bout they fought, and the winner-stays-on order, still refer to the same person
after the change. You can correct a spelling or switch to a full name mid
tournament without disturbing results already recorded. Rename from the **Team
members** list on the Lineups page, or from the match's lineup panel on the
court console
(the Rename control under the position), at any time. The corrected name shows
everywhere, including bouts already fought and the exported sheet.

Nobody is removed from a team. Instead, you can clear a name from the **Team
members** list on the Lineups page, which empties that position and keeps its
number.
You can only do that before the competition starts. Once it has started every
name stays, so a bout already fought always names the same person. An unused
member is harmless: they never appear in a lineup.

A team can hold more members than the number of positions a round has. Add the
replacements a team brings and field whichever of them you need in each
encounter. You can add a member after the competition has started, which is how
a team fields a replacement mid tournament.

Each member shows as the team's competitor number followed by their position in
the team, for example T10.1 and T10.2. These labels follow the team's number,
so if you change a competition's number prefix the labels change with it. A
label appears wherever the member's name does:

- the lineup panel
- the score sheet
- the viewer
- the court display
- the streaming overlay
- the bout detail sheet a winner-stays-on competition adds to its export

Before the draw a team has no number yet, so the Lineups page labels each
position by its place in the order alone, Slot 1 upwards. A five-person team
runs to Slot 7, its five positions plus the two reserves. The numbered form
appears once the draw is generated.

### When the team member list cannot be loaded

The match lineup panel, the Lineups page and the score sheet each read the
team's members when they open. A name you type is matched against that list,
so all three wait for it before they place the name, for up to about 12
seconds:

- On the lineup panel, **Save lineup** reads **Saving…** and the boxes are
  locked.
- On the Lineups page, **Add** reads **Adding…**, and **Save lineup** and the
  other positions are greyed out.
- On the score sheet, the name stays in its box while **Close**, **Cancel**,
  **Prev** and **Next** are greyed out. On a regular team match, so are **Finish** (or **Save
  correction**) and the representative bout buttons. On a kachinuki match, so
  are **Record bout** and **End match**.

Once the list arrives, the name picks its member, names a blank numbered place,
or adds a member, as described under [Team members](#team-members), with no
note.

The list may not load, whatever the reason:

- a dropped connection
- a list that does not arrive in time
- a team members file the server cannot read

In that case, the name you typed is saved in the lineup by that name alone, and nobody is
added to the team. When a typed name was saved that way, one note says so:
"Saved by name only: the team member list could not be loaded. Scores will
still record normally." On the Lineups page, while the list cannot be loaded, **+ Add new member…** places the
name in its position by name only. It shows as
"Unresolved:" followed by the name, and **Save lineup** saves it so.

A name saved by name only is not linked to any team member. In a kachinuki
match, a team fights in member number order wherever its lineup names
nobody. A name saved by name only does not count as the member it names, so number order can seat
that same person a second time. Once the team members can be read again,
whether the connection came back or the file was corrected, open the lineup
and pick the team member in place of each name saved by name only. For a
person who is not a team member yet, add them with **+ Add new member…** on
the Lineups page or type the name again on the score sheet. On the Lineups page each such name shows as "Unresolved:" followed by
the name. On the lineup panel or the score sheet, you pick the member from the
list in that place. Do this before the next **Record bout**.

While the list cannot be loaded, the lineup panel shows a plain "Add player…"
box in each empty place. The Lineups page shows the notice where the
**Team members** list would be. Both say one of two things:

- When the list only failed to load: "The team member list could not be
  loaded, so the list is not shown. You can still type names and save the
  lineup; they are saved by name only."
- When the server cannot read the file: "The team members could not be read,
  so the list is not shown and no member can be added or renamed. You can
  still type names and save the lineup; they are saved by name only. The
  organiser needs to check team-members.yaml in the tournament data."

A team's members are kept in `competitions/<competition id>/team-members.yaml`
inside the data folder. That is the folder given with `--folder` or
`TOURNAMENT_DATA_DIR` when the app was started, or with neither, the folder it
was started from (refer to the [mobile-app command](../commands/mobile-app.md#flags)).
When it cannot be read, the server log has an error line, "team-members.yaml
cannot be read", with the request path, which names the competition, and the
reason. Correct the file, or ask whoever runs the server to. The app reads it
again the next time a screen asks for the team's members, for example when you
open the lineup panel, the Lineups page or the score sheet again, with no
restart. Then pick the team member in place of each name saved by name only,
as described above.

Restoring the competition from a backup also brings its team members back. It
also puts back every result and lineup of the competition as the backup holds
them. Anything recorded since the backup was made is lost or changed.
Check the restore plan first: it says how many recorded results each
competition will lose or change. Refer to
[Restoring from a file](backup-and-restore.md#restoring-from-a-file) and
[What is restored and what is not](backup-and-restore.md#what-is-restored-and-what-is-not).

### Incomplete and uneven teams

Team sizes are not fixed. A lineup can leave any position empty. Teams in the same competition can field different numbers of fighters. The app never blocks a save or disqualifies a team over a vacancy. Fill in as many positions as each team brings and save. You can edit a lineup at any time, including after the match has started. This lets you complete or adjust the order as a round is running. Every bout still needs a result or a decision:

- When only one team leaves a position empty, the court operator records a **Fusensho** for the team whose fighter is present.
- When both teams leave a position empty, the court operator records that bout as a **Tie**, which counts as an individual draw for both teams.

An empty position also shows a box directly on its score sheet row, labelled with its own number. You can name the fighter there without leaving the bout you are scoring.

If your rules require a full team or set conditions on which positions may be left open, apply those off the app. The app treats the lineup you save as authoritative and scores against it.

Lineups appear on the viewer, the court display, and the streaming overlay, so competitors and spectators can follow the order in real time.

**Call to court** works for a team match as it does for an individual one. When a called team match fills the court display before it starts, **Called** stands in the top line, beside the competition name. Refer to [Call a match to the shiai-jo](../court-operators/scoring-a-match.md#call-a-match-to-the-shiai-jo).

## How a team encounter is decided

This is how a **regular** team encounter, where every position plays its opposite number, is decided. Kachinuki encounters are decided bout by bout instead. Refer to [Kachinuki (winner stays on)](#kachinuki-winner-stays-on).

Individual bouts are scored first. Once all bouts are done, the encounter result is determined in this order:

1. The team with the highest number of individual wins (victories) wins the encounter.
2. If wins are equal, the team with the highest points scored wins.
3. If both wins and points are equal, the encounter is a draw in pools or league. In a knockout stage, the encounter goes to a representative bout (daihyosen). Refer to [Recording decisions](../court-operators/recording-decisions.md) for how daihyosen is handled. The results workbook lists each representative bout on its own sheet, described under [Daihyosen](../court-operators/recording-decisions.md#daihyosen).

When the encounter itself ends on a kiken, fusenpai, or fusensho, every bout that has no result yet is also credited to the other team. Each such bout counts 2-0: one individual victory and two points, on top of whatever was already fought before the withdrawal. This feeds straight into those three criteria and into [Team standings and tie-breaks](#team-standings-and-tie-breaks). Refer to [Fusenpai and fusensho](../court-operators/recording-decisions.md#fusenpai-and-fusensho) for the full rule.

Two fighters from opposing teams may share a name. The app therefore records who won each bout by identity rather than by the name on the sheet. You do not have to do anything for this, and bouts you score now are unaffected. The one exception is an encounter scored by a much older version. A bout there between two same-named fighters can show no individual win for either team, because the name it stored cannot say which of the two it meant. The points scored in that bout still count.

## Kachinuki (winner stays on)

In kachinuki format, the winner of each bout remains on the court to face the next opponent from the opposing team. If a bout ends in a hikiwake (draw), both fighters retire instead of one continuing, and the next pair takes the court. Kachinuki is run under one of two rule sets, described in [Kachinuki modes](#kachinuki-modes). Only the shiai-jo operator knows which rule set governs a match, and team sizes are flexible. For these reasons, the app never decides on its own when a kachinuki encounter is over. The court operator ends it, using the buttons in the score editor. A withdrawal or a no-show that ends a kachinuki encounter early does not credit any further bouts. Unlike a regular team match, kachinuki has no fixed positions left to fill, so the encounter simply stands on the bouts already fought.

### Kachinuki modes

Which mode governs a match comes from your tournament rules. It can differ between rounds of the same competition, for example plain exhaustion in the pools and the taisho rule in the final rounds. The app has no mode setting. You apply the mode through the scoring buttons.

**Exhaustion (plain winner stays on).** A win eliminates the loser; a tie eliminates both fighters. The encounter ends when one team has no fighters left, and that team loses. If the two Taisho meet and draw, both teams are out at the same time and the encounter is drawn. A drawn encounter is a legal result in pools and leagues. In a knockout the bracket needs a winner, so the final pair fights on in overtime (encho) instead.

**The taisho must be defeated.** A tie or a win still eliminates every other fighter, but a Taisho is only eliminated by being beaten. A Taisho who draws stays on the court: the tied opponent retires, and the opponent's next fighter comes up against the same Taisho. The encounter only ends when one Taisho is defeated, so it is always decisive, whatever the stage. When Taisho meets Taisho and the bout is tied, neither can retire on the tie: the pair fights on in encho until one takes a point.

How each situation plays out at the table:

| The bout just ended with | Exhaustion | Taisho must be defeated |
|---|---|---|
| A winner | **Record bout**: the winner stays on against the loser's next team-mate. If the losing team has nobody left, **End match** instead: their team has lost. | Same, and if the beaten fighter was a Taisho, **End match**: their team has lost. |
| A tie between two ordinary fighters | Mark the **Tie**, then **Record bout**: both retire and the next pair comes up. | Same. |
| A tie involving one Taisho | The Taisho retires like anyone else. If their team now has nobody left, tap **Record bout**: the app adds the next bout, pairing the surviving team's next fighter with the fighter who just tied. Under this mode that fighter is out, so give the surviving fighter the walkover (**Fusensho**), then **End match** on that point. | The Taisho stays on. Tap **Record bout**: the app adds the next bout with the same Taisho against the opponent's next fighter. Nothing to re-type; score it as normal. |
| A tie between the two Taisho | **End match** records a drawn encounter in pools and leagues. In a knockout there are no drawn encounters, so End match is held back: use **Encho** until one Taisho scores, then **End match**. | **Encho**, in any stage: the same pair fights on until one takes a point, then **End match**. |

The following clip walks through the flows end to end, recorded from the score editor:

<video controls muted playsinline width="100%">
  <source src="../../videos/kachinuki-demo.webm" type="video/webm">
  Your browser does not support the video tag.
</video>

1. **Winner stays on** (0:02): each win keeps the winner on to face the losing team's next fighter. Every fought bout reads **vs** in the centre.
2. **A knockout tie and Encho** (0:08): a knockout cannot end in a draw, so a tied bout holds **End match** back and offers **Encho**. The same pair fights on, marked **(E)**, until a point lands.
3. **A drawn encounter in a league** (0:14): the same tie in a league is simply ended as a draw, marked **X**.
4. **Reopen** (0:21): a completed encounter is reopened with all its bouts intact, then ended again.

### Choosing the team match format

When you create a team competition, set **Team size**, the number of fighters in a team, from 2 to 30. Then pick the format under **Team match format**: **Regular** (every position plays its opposite number, the default) or **Kachinuki (winner stays on)**. The **Team match format** control also appears in the competition's **Settings** tab. It locks once the draw is generated: discard the draw to change it. Once the competition has started, the format can no longer be changed.

### Scoring a kachinuki encounter

Kachinuki encounters are scored one bout at a time. Score the current bout, then choose one of two actions:

- **Record bout** keeps the encounter going. The winner stays on and the app adds the next pairing. If the bout was a draw, both fighters retire and the next pair comes up. When the app cannot work out who fights next, for example when a team brings fighters it has not seen, use **+ Add next bout manually** and pick or type both players on the new row.
- **End match** finishes the encounter on the last scored bout. The winning team is the one that won that bout. You do not pick it: the app reads it from the score.

The first bout is always fought by the first fighter in each team's lineup for that match (member 1 when the team has no lineup). You do not pick them on the score sheet. Every device scoring the match shows the same two names. Points scored on the first bout from two devices at the same moment both count. When an encounter starts, the app keeps each team's lineup at that moment as the encounter's own lineup. From then on, changing a team's starting lineup, or an earlier match's lineup, no longer changes this encounter. The change still reaches the team's matches that have not started, exactly as before. A change to the starting lineup that was made before the encounter started still counts for it when it reaches the app later, for example from a device that was offline. A change made after the encounter started never does, even if it reached the app first. To change who fought, change this match's own lineup, on the first bout's name box, in the lineup panel or on the **Lineups** page. The first bout is then renamed on every device and keeps its points, even after the encounter has finished. A fighter who won it and stayed on for the bouts after it is renamed the same way. A finished encounter's result does not change. A fighter you picked yourself for a later bout is left as you picked them. The match's **History** lists each name the app set, for example "Bout 1: Shiro fighter set from the lineup (Baba)". **Use the previous match's lineup** on an encounter that has started counts as changing its lineup. The encounter takes the lineup its team would carry at that moment as its own, and its first bout is renamed on every device. A later change to the starting lineup does not change it again. An encounter sent back to the queue keeps the lineup it started with, and starting it again changes nothing.

A bout you add with **+ Add next bout manually** reaches the other devices with the first thing you enter on it, a point or a fighter. Two devices that add the same next bout at the same moment therefore both keep what they entered on it. After **Remove this bout**, the same bout is added again by picking its fighters. A device that had not yet seen the removal may enter a point there. That point is not counted, the device is told, and the point is kept in the match's **History**.

The bouts you have already fought stay on screen as read-only rows above the current bout. The encounter reads like a regular team sheet, and you can check the winner-stays-on order at a glance.

Just above the current bout, a short line shows for each team:

- its fighter on the shiai-jo
- how many fighters its lineup has left after them
- who those fighters are, next fighter first

For example: "Shiro: T1.2 Ueda on, 1 left (T1.3 Sato) · Aka: T2.1 Kudo on, last fighter". Each fighter carries their team member number, as on the bout rows. The line is read from the lineup and the bouts recorded so far, the same reading the app pairs the next bout from. It is a guide only: it never ends the encounter, and you still decide when the encounter is over. A team with no lineup entered is read in [member number order](#team-lineups). The places a saved lineup leaves empty are filled in that order too.

While a bout is being fought, the line names both of its fighters as on, whatever the score. After **Record bout**, the fighter who lost goes off and the winner stays on, and after a draw both go off. Some cases read differently:

- **A team has nobody left.** When **Record bout** takes the last fighter in a team's lineup off, no pairing follows. The bout you recorded joins the read-only rows. One line stands where the current bout was, for example "Aka has no fighters left. End match finishes the encounter." **Record bout** is greyed out, because that bout is already recorded. If the team does have another fighter, use **+ Add next bout manually**. You can still tap the recorded bout to correct it like any earlier bout. A correction that changes who won, or makes it a draw, makes it the current bout again, to record anew. A different technique for the same winner does not. Until the editor has read the lineups, when it is opened again or on another device, the bout you recorded shows as the current bout. In that time, tapping **Record bout** again changes nothing.
- **A draw leaves one team with nobody.** That team's last fighter stays on for the next pairing.
- **A team has no saved lineup.** It fights in member number order, and a lineup that leaves places empty is filled the same way, as [Team lineups](#team-lineups) explains. A reserve you pick on a bout, rather than place in the lineup, does not count against "no fighters left". Picking or typing a fighter on a bout still overrides the order, and a saved lineup always wins. **Record bout** pairs the winner with the next member of the team that lost, or says that team has no fighters left.
- **The team members or the lineups could not be read.** The score sheet shows a warning once for that match, and the server log names the file. With the lineups unreadable it reads "The lineups could not be read, so who fights next is not worked out. Add each bout's pairing by hand." Neither team then fields anyone. There is no line above the current bout, and **Record bout** records the bout you scored but adds no next pairing. With the team members unreadable, and a lineup that leaves a place to fill, it reads "Team members could not be read, so fighters are not seated by member number. Add each bout's pairing by hand." Then no place is filled by member number. **Record bout** brings in only the fighters a saved lineup names, and the line above the current bout lists only them. After a team with no saved lineup loses a bout, no pairing follows. Either way scoring carries on, and the line that a team has no fighters left never takes the place of the current bout. Use **+ Add next bout manually** to pick or type both fighters of a bout the app does not add. The first bout can be named by hand too once a lineup read has failed. With the team members unreadable, a name you type on the first bout is saved in the match's lineup by that name alone. Nobody is added to the team. The row under the bout says "Saved by name only: the team member list could not be loaded. Scores will still record normally." To repair the file, read the server log's error line: it names the competition and says why the file could not be read. Correct that file, or ask whoever runs the server to. Once the file can be read again, the next **Record bout** pairs by member number again. While the lineups cannot be read, the lineup panel of the match shows an error instead of the lineup, since it is the page that edits that file. For what the lineup panel, the Lineups page and the score sheet do with a typed name while the team members cannot be loaded, and where the file is, refer to [When the team member list cannot be loaded](#when-the-team-member-list-cannot-be-loaded).
- **A tie leaves both teams with nobody.** The bout stays the current bout, in pools, leagues and knockouts alike, and the line names both of its fighters as on. **Encho** is there if you want the pair to fight on. **Record bout** is greyed out because nothing can follow it. **End match** decides the rest: a drawn encounter in a pool or league, held back in a knockout, which needs a winner. Scoring a point on that tie, or starting **Encho**, makes it a bout being fought again: both fighters stay on and **Record bout** records it anew.

If the app adds a pairing you did not want, for example an extra bout after the encounter was really over, use **× Remove this bout** to take it back. It only removes a bout that has no score yet, so nothing you have recorded is lost. What happens next depends on how the bout was added:

- When the bout you remove is the pairing **Record bout** added, the bout before it becomes the current bout again, as if **Record bout** had not been pressed. The line above then names both of its fighters as on until you record it again.
- When you remove a bout you added with **+ Add next bout manually** after a team had nobody left, the sheet goes back to how it was before you added it. The recorded bout stays recorded and the line still names the team with nobody left. Editing a lineup in between does not change this.
- If the match's history does not show how the bout you removed was added, for example because that history could not be saved, the recorded bout stays recorded. Tap it to correct it.

![The kachinuki score editor: the bouts already fought shown as read-only rows above the current bout (which carries the ippon buttons for each side), a muted line just above the current bout naming each team's fighter on, the fighters left and who is next, the × Remove this bout undo for a pairing added by mistake, and the Record bout and End match footer actions.](../../screenshots/kachinuki-scoring-buttons.png)

To fix a bout you have already recorded, without ending the encounter, tap its row. It reopens in place with the same scoring controls as the current bout. You can adjust the points or change who won. Each change is sent the moment you make it, like a tap on the current bout, with no Save step. Each fought bout carries a black triangle in its number column: it points right when the bout is collapsed and down when it is open. Tap it to expand the bout for a correction, and tap it again to collapse it when you are finished.

![The kachinuki score editor with an earlier bout reopened for correction: the bout sits in an accent frame with its ippon buttons for each side and a downward black triangle in its number column that collapses it again, while the other fought bouts stay as read-only rows above and below, each with a rightward triangle, and the line naming each team's fighter on and fighters left sits just above the current bout.](../../screenshots/kachinuki-correct-bout.png)

If your correction changes who won that bout, the bouts after it were fought on the old result. The app flags them for you to check and put right. It never re-shuffles the later bouts on its own: only you, at the court, know how they actually went.

When the last bout is tied, the editor offers every legitimate way forward. You choose, according to the [kachinuki mode](#kachinuki-modes) in force. The app never decides it from the stage:

- **Record bout** retires both fighters and brings the next pair up.
- **Encho** keeps the same pair fighting on that bout until one of them takes a point. It is offered on any tied bout: whether a pair fights on is your call, and the app records it. Use it whenever your rules say the pairing must have a result, in any stage. Tapped Encho by mistake, or twice? **Undo encho**, beside it, takes back one overtime period per tap while nothing has been scored in overtime. Taking back the last one returns the bout to its tie. Its place beside Encho is kept empty until there is something to undo, so no button moves under your finger when it appears.
- **End match** finishes the encounter on the tie. In pools and leagues this records a drawn encounter. In a knockout the bracket needs a winner, so End match is held back while the last bout is tied. Continue with Record bout or Encho instead. When both teams have nobody left, **Record bout** adds no pairing: use **Encho**, or **+ Add next bout manually** if a team has another fighter.

![The kachinuki score editor on a tied knockout bout: the line above bout 1 reads "Shiro: T2.1 Mori on, 4 left (T2.2 Ueno, T2.3 Kimura, T2.4 Aoki, T2.5 Saito) · Aka: T1.1 Ishida on, 4 left (T1.2 Kono, T1.3 Sano, T1.4 Hara, T1.5 Abe)", the notice that a knockout cannot end in a draw sits above the Record bout and Encho buttons, and the End match button is held back.](../../screenshots/kachinuki-knockout-tie-encho.png)

There is no representative bout (daihyosen) in kachinuki. A tied pairing that must produce a result is settled by encho on that same bout, not by a separate rep bout.

If you finish an encounter too early or record the wrong result, reopen it. Open the completed match and use **Reopen match**. A single tap returns the encounter to in progress with its bouts kept, so you can add or rescore bouts and end it again. An encounter that ended with a withdrawal or a no-show shows **Clear kiken and reopen** or **Clear fusenpai and reopen** instead, because reopening it also makes the withdrawn team eligible again. It states that beside the button, and one tap reopens the encounter. Refer to [Correcting a withdrawal recorded by mistake](../court-operators/recording-decisions.md#correcting-a-withdrawal-recorded-by-mistake). Neither button needs a reason, and nor does ending the encounter again, however you end it.

In a knockout, reopening also rolls back the next-round slot that this result had filled:

- If that later match has already been played, the app names it and asks before going ahead. Confirming reopens it too, so it is fought and scored again. The editor names it once the reopen is done.
- A round after it that nobody has played yet stops showing its winner.
- If that later match is under way, the app refuses the reopen. Finish it or send it back to the queue first.

In a pool of a competition that ends in a knockout, reopening is never refused because of the knockout. Instead, ending the encounter again with a result that changes who qualifies is checked then, as described in [Correct a pool result after the knockout has started](../court-operators/scoring-a-match.md#correct-a-pool-result-after-the-knockout-has-started).

Reopening keeps every bout that was fought. The bout log is preserved in full, including who fought each bout, the points scored, and any overtime. Nothing you have already recorded is lost. Reopening clears the finished-match verdict it is discarding: the winning team, the final score line, and any withdrawal or no-show recorded against the encounter.

Reopening is refused while another match is already running on the same court, because the reopened encounter would go back into play alongside it. Finish the running match, or send it back to the queue, and then reopen.

![The score editor for a completed kachinuki match, showing the recorded bouts and the Reopen match button, the correction control for a kachinuki match that did not end with a withdrawal.](../../screenshots/kachinuki-reopen.png)

The results workbook (**Export & print**, then **Download results (.xlsx)**) and the blank template (**Download blank template (.xlsx)**) include a **Kachinuki Detail** sheet with a section for every kachinuki encounter in the draw. Each section is titled with its match's name followed by (Kachinuki). A knockout section's name is the title of that match's block on the **Elimination Matches** sheet. For example, Round 2 - Match 3 there is Round 2 - Match 3 (Kachinuki) here. A side that is not decided yet reads as the match it comes from, for example M 3. Each section is laid out like a match on the **Elimination Matches** sheet: White (Shiro) on the left and Red (Aka) on the right, matching the scoreboard, each over its own team's name. Each bout row shows:

- the bout number, with who fought it and their lineup position (the position in the lineup the team fielded in that encounter)
- each side's score
- a tie or overtime in the centre column

The result mark (Fus., Kiken) sits beside the fighter it names. An encounter with recorded bouts lists exactly those bouts. An encounter with none yet gets empty numbered rows to fill in by hand. That includes every encounter in a blank template, whether downloaded before the draw or after it. Each such encounter gets one row for each bout it can take, which is twice the team size less one (9 rows for teams of five).

The **Pool Matches** and **Elimination Matches** sheets give each kachinuki encounter the same number of bout rows, the 3rd-place match included. A result fills the bouts fought, in order, and leaves the rest empty. If an encounter fields reserves and runs to more bouts than that, those sheets show its first bouts and the Kachinuki Detail sheet lists them all.

## Team standings and tie-breaks

In pools, league, and Swiss, team standings are resolved in this order:

1. Team matches won
2. Team matches lost (fewer is better)
3. Draws in team matches
4. Individual winners across all bouts
5. Individual losses across all bouts (fewer is better)
6. Individual draws across all bouts
7. Points scored
8. Points lost (fewer is better)

In Swiss, two further tie-breaks apply after those eight criteria:

1. Head-to-head (the team that won the direct encounter ranks higher)
2. Name order, as the final deterministic fallback

![Team Swiss standings: a table with rank, team, and the full tie-break columns W, L, T, IV, IL, IT, PW, and PL, with a caption ranking by team wins, then IV, then PW, then head-to-head.](../../screenshots/swiss-standings-team.png)

!!! note
    Two or more teams can remain tied after all eight criteria. In pools, such a tie is consequential when it decides who advances or how they are seeded. In a league, it is consequential when it is at a place that cannot be shared. For a consequential tie, the next step depends on format:

    - **Pools + Knockout**: the app schedules a daihyosen automatically to break the tie.
    - **League**: a tie at a place that cannot be shared needs a tie-breaker with a winner. You run it from the League tab once every regular match is finished. Refer to [Ties in a league](#ties-in-a-league).

    Any other tie is left as a shared rank with no extra bout. If a daihyosen still cannot separate the teams, it goes to chusen (drawing lots). Refer to [Recording decisions](../court-operators/recording-decisions.md) for the procedures for both.

### Ties in a league

A league has no knockout, so its table is its result. One rule, the same for team, individual and Engi leagues, decides which tied places the app asks about. The following steps are for a team league. An individual league schedules its ippon-shobu tie-breakers itself (refer to [Individual competitors: another round, or lots](../court-operators/recording-decisions.md#individual-competitors-another-round-or-lots)). An Engi tie-breaker is decided by flags (refer to [Ties between competitors](engi.md#ties-between-competitors)).

**Of the podium places, only 3rd can be shared.**

- **A tie for 1st or 2nd place** is always settled by a tie-breaker that has a winner. Teams are never left sharing 1st or 2nd place.
- **A tie for 3rd place** follows **Award two joint 3rd places** on the competition's Settings tab. With it on (the default), teams tied only for 3rd place share it, with no bout. With it off, they play a tie-breaker. A tie that also includes 1st or 2nd place is always asked about.
- **A tie for 4th place or lower** always shares its place. Nothing is asked and no bout is held.

**When you are asked.** Once every regular league match is finished, the League tab shows **Tie-breaker required** with the tied teams of each group. The choices are:

- **Run tie-breaker** schedules a daihyosen among the tied teams.
- **Remove unscored tie-breaker** replaces Run tie-breaker once one is scheduled. It takes the tie-breaker back while nobody has scored it, so you can run it again.

![The League tab of a team league after the last regular match: a Tie-breaker required banner naming Kenshinkan A and Mumeishi as level for 1st to 2nd place, with a Run tie-breaker button, above the standings table where both teams share rank 1 on amber rows, with two wins, one draw and the same IV and PW.](../../screenshots/league-tiebreak-banner.png)

Once the tie-breaker is run, it joins the shiai-jo's queue like any other match. On the court console it waits as **Next** with a **DH** mark and a line saying which place it settles. The court operator starts it and scores it there.

![The court console of Shiaijo A with the tie-breaker as Next: a DH mark, Mumeishi against Kenshinkan A, the line "Tie-breaker for 1st place. They finished level, so this bout separates them.", and Start match and Call to court buttons, with the six finished encounters listed below.](../../screenshots/court-tiebreak-up-next.png)

The league finishes once every tie at a place that cannot be shared has a winner, or its lots are entered.

**A tie-breaker needs a winner.** A league tie-breaker bout cannot be saved as a draw unless neither side can fight it (refer to **Lots are the exception**). **Mark draw** is turned off on it, and the editor says why: "A tie-breaker needs a winner: fight encho, then decide by hantei". Record encho while the bout is level, and if it is still level afterwards, tap **Decide by hantei** and pick the winning side. Refer to [Recording decisions](../court-operators/recording-decisions.md#encho-overtime). A tie-breaker already on record as a draw holds the league until it has a winner. The League tab shows a notice naming the bout, with **Open bout** to decide it by encho or hantei, and **Fight it again** to play it again.

**Lots are the exception, and they are yours to run.** Chusen (drawing lots) is offered in two cases only:

- a tie-breaker round fought with the teams still level, for example a cycle in which A beat B, B beat C and C beat A;
- a tie-breaker that cannot be fought because both teams withdrew earlier. The match reads "Both withdrew earlier: neither can fight this match.", and **Record as drawn (neither can fight)** records it as a draw nobody fought. You then either enter lots for the place, or fight the bout again. Refer to [A tie-breaker neither side can fight](../court-operators/recording-decisions.md#a-tie-breaker-neither-side-can-fight).

The app never draws the lots or ranks the teams itself. You draw them offline and enter the order in the **Chusen (drawing lots) required** panel (refer to [Recording decisions](../court-operators/recording-decisions.md#chusen-drawing-lots)). You can change a recorded order with **Change** even after the league has finished, and the table and podium follow it at once.

**A recorded order stands until you replace it.** The app never draws, changes or deletes the lots you entered. If a competitor who had withdrawn is reinstated after the lots were recorded, the league stays finished on those lots (in a team or an individual league). The lots stay in the panel for you to change.

The tie-breaker the lots settled stays on the League tab, with a note that your lots decide it. You can still correct it with **Fight it again**, **Open bout**, or a result in the score editor. The app asks first: "This replaces the lots you entered for 1st: Bea 1st, Aki 2nd. The bout's result will decide the place." Choose **Replace the lots** to go on, or **Cancel** to leave everything as it was. The lots stay stored but no longer apply to that place, unless the bout is drawn again. A draw separates no one, so the lots you entered apply again. That is also what happens when both sides withdrew earlier and the court records the bout as drawn again.

The warning names only the competitors the lots ranked. When the lots ranked three or more, one bout's result may leave some of them level, so the app says instead: "This replaces the lots you entered for 1st (Bea 1st, Aki 2nd, Cal 3rd) for the competitors this bout's result separates. The lots keep ordering the ones it leaves level."

**Correcting a result after the league has finished.** Open any finished match and change its result as usual. Because the league is finished, the app warns first: "This league has finished. Changing this result can change the final table and podium. If it leaves a new tie at a podium place, the league goes back to match play to settle it." Choose **Change it anyway** to save it, or **Cancel** to leave everything as it was. Reopening a finished match warns in the same way: "This league has finished. Reopening this match puts the league back into match play. Its final table and podium are decided again when the match is finished." After a corrected result:

- if the table and podium are still settled, the league stays finished and they follow the corrected result;
- if a match is no longer finished, the league goes back to match play;
- if the correction leaves a tie at a place that cannot be shared that still needs a tie-breaker bout or lots, the league goes back to match play and asks about the tie again.

A tie-breaker that was already fought is never deleted by a correction. If the correction unties its group, the bout stops counting.

An earlier version of the app may have finished a league with a tie shared at a place that can no longer be shared. Such a league goes back to match play at its next change (a result, a withdrawal, a reinstatement or a change of lots) and asks about the tie.
