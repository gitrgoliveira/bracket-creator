# Score a match

The court console at `/admin/shiaijo/<court>` (linked from the dashboard under **Shiaijo operator views**) is your primary surface for running bouts at a single court. It keeps the scoring flow chained to the same court throughout the session. It shows three things, with match numbers:

- **Now** is the match you are officiating. It sits in the score editor, with a **Now** chip in the editor's title.
- **Next** is the court's next match to fight, with **Start match**, **Call to court** and, for a team match, **Enter lineup**.
- The **queue** lists the rest of the court's matches under **Upcoming**, in the order they will be fought, with the **Completed** matches of the whole shiai-jo below it.

The queue is the shiai-jo's one order, the same one the public screens show, so it can mix competitions and mix individual and team matches. Each match names its competition, and a group heading reads "competition, pool". Another competition may have matches on the court, for example one moved here from another shiai-jo. Its matches then come in the order of the queue, and **Next** can belong to it. Its card says "From" and the competition's name. Starting a match from another competition, from **Next** or from **Upcoming**, switches the console to that competition first. The console never switches by itself. A quiet line, "Also waiting here: 19 Men up to 2D and 7 Women up to 2D matches.", names only competitions with matches waiting that the queue does not list, such as those of a later day.

You can move a match to another shiai-jo from any of these:

- the court console, which asks before every move and has no court picker for the match running there
- the schedule page, by choosing a court or dragging the match's card to another column
- the **Scores** tab row's court picker
- the **Bracket** tab's running-match panel picker

Moving a running match asks for confirmation first. The prompt says:

- that the match is running and will stop
- that the score already saved is kept, so starting it again carries on from there
- that any unsaved score entries on screen will be discarded, when there are some

Once confirmed, the match stops running and keeps its score. It goes first in the new shiai-jo's queue, ready to be started again there. Its History records a line naming the shiai-jo it moved to. Moving a waiting match places it last in the new shiai-jo's queue and writes nothing to the History.

The place is set through the match's scheduled time:

- First is one minute before the earliest waiting match on that shiai-jo, or the same time when that is 00:00.
- Last is one minute after the latest, or the same time when that is 23:59.
- A match whose own time is already ahead of, or behind, all of them keeps it.

Only waiting matches whose two competitors are known count: a knockout match still waiting for the matches that feed it does not. A pool bout always stays ahead of its own competition's knockout, which moves later to follow it, though never past 23:59. Two cases have no times to go by:

- Where none of the waiting matches on that shiai-jo has a time, a waiting match moved there loses its time and joins them at the end of the queue. A running match moved there keeps its time and goes ahead of them.
- Where the shiai-jo has no waiting match, a moved match keeps its own time.

Moving a [called](#call-a-match-to-the-shiai-jo) match ends its call, so call it again from its new shiai-jo. The banner comes down too, while a court console that showed the match as called stays open. Moving a waiting match back to its previous shiai-jo places it last in the queue rather than restoring its old position. To reorder it, use the up and down arrows on the court console or edit the match's time on the schedule page. The arrows swap the times of two neighbouring matches, so they cannot pass a match with the same time or one from another day. The console says so, and the schedule page is the way there. A running match moved by mistake can be started again on the new shiai-jo. You can also move it back and start it from the queue: it is now waiting, so it goes last.

A match may be started on another device before your move reaches the server. The move is then refused, with an on-screen notice explaining that the match was started. To stop it and place it first on the new shiai-jo, move it again from the schedule page, the **Scores** tab or the **Bracket** tab. Those ask first. An operator may also confirm stopping a running match that had already stopped before the move arrived. The match then moves anyway, with no second question. A waiting match goes last in the queue. A finished match keeps its result and time and only changes shiai-jo.

## One device runs each shiai-jo

Each shiai-jo is run by one device (a tablet or a laptop) at a time. Of the court consoles open on that shiai-jo, only the one that runs it records anything; a court console open on another device, or in another tab, only watches. The bar under the top bar of the court console always says which, however far you scroll. It opens with an icon and a word in bold, so you can tell the states apart without relying on colour:

| The bar | What it means | What you can do |
|---|---|---|
| Green, a tick: "**In control** This device runs shiaijo A." | This tab runs the shiai-jo. | Everything, as usual. |
| Dark grey, an eye: "**View only** An iPad runs shiaijo A. Last active 2 min ago." and **Take control** | Another tablet or laptop runs it. | Watch the matches only. Starting, scoring, finishing, decisions, **Correct**, the queue order, court moves, **Send back to queue**, the lineups and new court calls are greyed out, and a line above each greyed-out part says why, for example "View only: an iPad runs shiaijo A." A called match still shows **Called**, without **Undo call**. |
| Dark grey, an eye: "**View only** Another tab on this device runs shiaijo A. Last active 2 min ago. Results queued on this device still count." and **Take control** | This device runs it, from another tab: one left open, one that crashed, or a new one the home screen icon opened. | Watch only, until you tap **Take control**. |
| Dark grey, an eye: "**View only** Shiaijo A was closed on a Mac just now. This console takes it within about 10 seconds unless that Mac comes back." and **Take control** | The device that ran it closed or reloaded its console, and the shiai-jo is kept for it for about 10 seconds. | Wait, and the bar turns green by itself once the 10 seconds are over, unless another console takes it first, or tap **Take control** to take it at once. |
| Amber, a warning sign: "**Control lost** An iPad runs shiaijo A now." and **Take control** | Another device took the shiai-jo from this device. The bar names the device that runs it now, which is not always the one that took it. | Watch only. An open score sheet keeps what is on it but cannot save. |
| Amber, a warning sign: "**Control lost** Shiaijo A was closed on a Mac just now." and **Take control** | Another device took the shiai-jo from this device, then closed or reloaded its console, and the shiai-jo is kept for that device for about 10 seconds. | Watch only, until you tap **Take control**. This console does not take it back by itself. |
| Amber, a warning sign: "**Control lost** Nobody runs shiaijo A now; this device lost it earlier." and **Take control** | The shiai-jo is free, and this device lost it to another device earlier, so it does not take it back by itself. | Watch only, until you tap **Take control**. |
| Amber, a warning sign: "**Control lost** Nobody runs shiaijo A now; another tab on this device ran it last." and **Take control** | The shiai-jo is free, and this tab lost it to another tab on this device earlier, so it does not take it back by itself. | Watch only, until you tap **Take control**. |
| Light grey, an hourglass: "**Checking** Finding out who runs shiaijo A…" | The console has just opened and is asking the server. | Score as usual. |
| Light grey, a circular arrow: "**Can't reach court control** Retrying; scoring here still works. This device runs shiaijo A once it gets an answer, unless another device already does." | The page is connected (the top bar says "Connected"), but the server has not answered the question of who runs the shiai-jo. The console keeps asking. | Score as usual. Once it gets an answer the bar turns green, or dark grey if another device runs the shiai-jo. |
| Light grey, a crossed-out signal: "**Reconnecting** Scoring here still works. This device runs shiaijo A once it connects, unless another device already does." | The page has no connection, as the top bar's "Reconnecting…" says. | Score as usual. Once connected the bar turns green, or dark grey if another device runs the shiai-jo. |

While the bar is light grey, what you enter is recorded as usual. If another device turns out to run the shiai-jo, those entries count like any other device's, not the court's (refer to [Whose result counts](#whose-result-counts)).

If the connection stays down, a red strip under the top bar says "Connection interrupted. Reconnecting… Scores on screen may be out of date." On a very slow connection the live updates can take minutes to come back. Tap **Retry now** in the strip to try again at once. The button reads "Trying now…" for a few seconds and then goes back to "Retry now", which does not mean the try failed: the strip stays until the live updates return. The earliest attempt already under way keeps running beside the new one, so a slow answer is not lost.

On a phone the control bar leaves out everything after its first sentence, such as when the other device was last active or what still counts, so it stays one row high.

If this console loses the shiai-jo while you are using it, because another device or another tab on this device took it, the bar turns amber and says once, in the same bar, what became of what you entered:

- "Nothing you entered is waiting to be sent." Every entry you made on this console has left it: the server has answered it, or you discarded it.
- "2 entries for Open individual, Match 1 of 4 are still waiting to be sent from this device. Tell the Mac's operator." This device still sends them when it can, but they now count like any other device's entries, not the court's, and taking the shiai-jo back does not change that. Tell the operator who runs the shiai-jo now, so they can check the match. The match is named only when all of the waiting entries are for the match running on the shiai-jo.
- "Your entries for Open individual, Match 1 of 4 were not saved. Take control to save them, or tell the Mac's operator." The score sheet held entries it sends only when you finish the match, such as a tie or a judges' decision. They stay on screen: take the shiai-jo back and finish the match to save them.

When the device that took the shiai-jo is not the one that runs it now, the bar also says who took it, for example "An iPhone took it from this device." The account stays until you tap **Dismiss** or take the shiai-jo back. Without a connection, **Take control** is greyed out and the bar adds "Taking control needs a connection."

**Take control** waits up to 5 seconds for the server to answer, and the button reads "Taking control…" while it waits. If no answer comes in that time, the console treats the take as made: the bar turns green and adds "The connection is slow, so the server has not confirmed it yet; this console keeps asking." This is not the case where **Take control** is greyed out: that is for no connection at all, while here the connection is up but slow. The console keeps sending the request until the server answers, and it does not believe another device's claim to the shiai-jo in the meantime. When the request lands, it takes the shiai-jo from whichever device runs it. If the server refuses it, the assumed take ends, the bar leaves green and says who runs the shiai-jo now. Closing this console also ends it. Until then, a result you record may reach the server before your take does and count like any other device's. The shiai-jo counts as yours from the moment of your tap, so results the other device records after your tap may be replaced by yours.

![The court console of Shiaijo A on a tablet that does not run it: a dark grey bar under the top reads "View only An iPad runs shiaijo A." with a Take control button, and the queue's Start match buttons are greyed out under the line "View only: an iPad runs shiaijo A."](../../screenshots/console-run-from-another-device.png)

If a tap still reaches the board while the console does not run its shiai-jo (a keyboard shortcut, for example), nothing is recorded and the note beside the board says so: "this device does not run this shiaijo, so nothing was recorded. To run it, tap Take control at the top of the screen, then enter the change again."

The control moves from one device to another in these ways:

- **Opening a shiai-jo nobody runs takes it**, with no question.
- **A device that closes or reloads its console keeps the shiai-jo for about 10 seconds**, so a reload gets it back first, even on a slow venue network. Meanwhile no other console takes it by itself. One opened during that time says the shiai-jo was closed on that device. One already open may go on naming that device as the one that runs it, since nothing is announced until the 10 seconds are over. **Take control** takes it at once. Once the 10 seconds are over, an open console takes it with no question.
- **Opening a shiai-jo another device runs never takes it by itself.** Tap **Take control** and confirm. The confirmation says who runs the shiai-jo and what it has running, for example "An iPad runs it (last active 2 min ago) and has Open individual, Match 1 of 4 running. That device becomes view only; results it already saved are kept." A second line says what taking does: "This device runs shiaijo A from the moment you tap. Results and points the iPad sends after that no longer count as the court's: a result recorded here replaces them. Nothing is deleted; the match's history keeps them." The other screen loses its green bar as soon as the news reaches it. A take made by mistake is undone the same way, from the other device. Taking control needs a connection: without one, nothing changes and the console says so.
- **Closing the tab gives the shiai-jo back once those 10 seconds are over, and switching the console to another shiai-jo gives it back at once.** Neither happens while this tablet still holds results for it that are waiting to be sent, from any of its tabs. It then keeps the shiai-jo, because those results need it (refer to [Whose result counts](#whose-result-counts)).
- **The control never runs out by itself.** A tablet that loses its connection keeps running its shiai-jo, which is the case it exists for. The dark grey bar on the other screens shows when it was last active, so you can judge whether it is still in use.
- **Restarting the server changes nothing**, except that a shiai-jo given back less than 10 seconds before is free after the restart. Restoring a whole tournament from a backup, or creating a new tournament, frees every shiai-jo. Every court console still open claims its shiai-jo again, and the first to reach the server runs it.

The **Scores** tab and page, the pools, the bracket and the public page take no part in this: they hold no control and keep their usual rules, even when they are open on the court tablet itself. Use them for fixes made away from the court.

### When a tab still holds the shiai-jo

If the court console's tab crashed, was left open in the background, or the home screen icon opened the console in a new tab, the console you are looking at shows the dark grey bar: "View only Another tab on this device runs shiaijo A. Results queued on this device still count." Nothing is lost:

1. Tap **Take control**, then confirm. The confirmation reads "Another tab on this device runs it. That tab becomes view only; results queued on this device still count." A second line adds "This tab runs shiaijo A from the moment you tap. Everything entered on this device still counts as the court's."
2. The bar turns green and you carry on scoring. If the other tab is still open, its bar turns amber and says that another tab on this device runs the shiai-jo, and what became of what was entered there.

Results this tablet still holds, from either tab, keep counting as the court's after the take: the tablet runs the shiai-jo, and the tab only shows it. If the tablet itself is broken or lost, open the court console on another tablet and tap **Take control** there. From then on that tablet runs the shiai-jo, and any results the old tablet still holds count like any other device's when they finally arrive.

### Whose result counts

The court console of the tablet that runs the shiai-jo has the last word on its matches. In a self-run event it does not: every result there follows the usual rule that the first recorded result stands.

- **A finish or decision from the court counts, even when another device recorded a different result first** that the court had not seen, for example while the court tablet was offline. Its points count too. The score editor that saved it says "Saved: the court's result counts. The result another device recorded for this match first was moved to the match's history." When a held result from the court lands and replaces a different result recorded on another device, the court console shows: "A held result was saved as the court's. A different result recorded on another device for that match was moved to the match's history."
- **The other result is never lost.** It stays in the match's [History](#match-history) as "Replaced by the court's result", and the device that recorded it is told once, for example "Shiaijo A's court replaced the result you recorded for Pool A · Match 3. The court's result counts; yours is in the match's history."
- **A result that reaches the server after the court's**, but was recorded before it, is answered: "Not applied: the court running shiaijo A recorded a different result for this match. The court's result counts; yours is kept in the match's history."
- **Everything else keeps the usual rule that the first recorded result stands**: two results from screens that are not the court's, or two results from the court. A tablet that lost the shiai-jo to another tablet sends ordinary results from then on.

When the result the court's would replace was already used for something made after it, the court's result waits instead of applying, as any late result already waits once the next knockout match has been played or started. That is the case when:

- the next Swiss round was already paired from it;
- a tie-break or representative match was already added from the standings it decided;
- the competition has already finished.

The court operator reads one sentence saying which of these happened, for example "Not applied: round 3 was already paired from the result another device recorded for this match. The court's result is kept in the match's history. To use it, tap Correct; round 3 keeps its pairings." To use the court's result, tap **Correct** and save it as a correction, which follows the usual correction rules: correcting a finished league reopens it, and the sentence says so. Nothing built on the old result changes without you. This wait is for the court's result only: a late result from another screen keeps the usual rules.

## Call a match to the shiai-jo

**Call to court**, on the **Next** card or on an **Upcoming** row, calls the two competitors. It is optional, and it does not start the match. One tap does two things:

- **It announces the match.** A banner such as "Now calling Aoki and Mori to Shiaijo A." shows on the public viewer for five minutes. Spectators who allow browser notifications receive it too. Display screens, such as the court's TV board and the lobby screen, do not show the banner. A competition that hides names calls the competitors by number.
- **It marks the match as Called.** The server keeps the mark on the match, so it is still there after a reload, and every court console shows it. It lasts until the match starts, however long that takes.

On the console that made the call, until you reload it or leave the page, the line under the **Next** card reads "Announced to spectators. Start the match when both are at the line." while the banner's five minutes run. Otherwise it reads "Start the match when both are at the line. Call again if they have not come." The button on a called match reads **Call again**. It sends a new banner, and the match keeps one mark. Calling one match does not undo the call of another.

**Called** shows in these places:

- On the court console, on the **Next** card and on the queue row, with **Undo call** beside it.
- On the court's TV board, as a yellow box around the match in its lists, without the word. A team match that fills the board before it starts has **Called** in the top line, beside the competition name.
- On the lobby screen.
- On phones. Refer to [Called to court](../spectators/following.md#called-to-court).

While a competition's draw is [hidden from the public](../organisers/run-tournament.md#keep-the-draw-from-the-public-until-it-is-ready), only the court consoles show its matches as called. The banner still goes out and names the competitors, so **Call to court** asks first.

### Undo a call

Tap **Undo call** beside the mark. It asks nothing, and it takes down both the mark and the banner. You can do it on whichever court console runs the shiai-jo, not only the one that made the call, and also after a reload or in a new browser. If you undid it by mistake, tap **Call to court** again.

### When a call ends by itself

A match stops showing as called when:

- it starts, or a decision such as a fusensho closes it
- it moves to another shiai-jo
- one of its competitors changes, for example through a replacement on the **Participants** page or a swap in the draw review
- it is a knockout match and the organiser [rebuilds the knockout](../organisers/run-tournament.md#when-a-knockout-leaves-people-out), even where the same two competitors meet again
- the organiser restores a backup that brings back its competition (refer to [Backup and restore](../organisers/backup-and-restore.md))

A change to a competitor's name on the **Participants** page ends the call, even to fix a spelling, because the hall heard the old name. A change to the dojo or display name alone keeps it. A new time or a new place in the queue keeps it too. A match you send back to the queue after it started is not called.

When a call ends this way, a court console that showed the match as called takes the banner down. With no such console open, the banner stays until its five minutes run out. Dismissing the banner does not undo the call.

A competitor can be barred after the call, for example by a kiken in another match. The console then keeps the mark and **Undo call**, but offers no **Call to court**. Public screens do not show that match as called.

## Keys for the court console queue

On a computer with a keyboard, four keys work the queue. Capital and small letters both work.

| Key | What it does |
|---|---|
| **N** | Highlights the next match of the queue. |
| **P** | Highlights the previous one. |
| **C** | Calls the highlighted match to court, as its **Call to court** button does. |
| **R** | Starts the highlighted match, as its **Start match** button does. |

The highlight starts on the **Next** card and moves through **Upcoming** as the list is drawn. It skips a match that is still waiting for a side or that has a barred competitor, and it stops at each end. A frame marks the highlighted match, and its buttons show **C** and **R**. A line under the **Queue** heading lists the keys that work now. The highlight does not change which match is in the score editor.

While a match is running, **R** asks first. The question names both matches and offers **Keep it running** and **Send back and start**. The **Start match** button asks only when the app cannot check with the server (refer to [Send a match back to the queue](#send-a-match-back-to-the-queue)).

The keys do nothing while:

- a button, link or field is selected, such as a button you have just clicked. The line then reads "Keys are off while a button or field is selected. Click an empty part of the page to use them."
- something is open over the console, such as a confirmation, the lineup panel, the court list, a question in the score editor or a glossary explanation
- the queue is hidden
- you hold Ctrl, Alt or Cmd

Holding **C** or **R** down acts once. A view only console has **N** and **P** alone. A touch screen shows no key line and no keys on the buttons, and the frame appears only once you press **N** or **P** on a keyboard.

## Turn the letter keys off

The **Keyboard letter shortcuts** box turns every letter key off. Clear it if you dictate to your computer, or if a brushed key keeps starting or scoring things. You find it in two places:

- under the **Queue** heading on the court console
- at the bottom of a score editor that takes letters: individual matches, kachinuki bouts and Engi

With the box cleared, these keys do nothing: **N**, **P**, **C** and **R**, the point keys and **X**, and the Engi keys **A** and **S**. The queue then shows no frame around a match. **Enter**, **Esc** and the arrow keys still work. In Engi, **Backspace** stays on, but it takes back a flag only after you added one with **A** or **S**. Otherwise use the **−** button.

The box stays as you left it on that device until you change it. A letter typed in a text box, such as a team member's name, never acts as a key, whether the box is ticked or not.

## Enter scores

Open a match from the Upcoming list to start scoring it; the score editor opens inline within the court console. For outcomes that are not decided on points (withdrawals, no-shows, draws, and representative bouts), refer to [Record match decisions](recording-decisions.md).

A tie-breaker bout, the extra bout that settles a tie for a place in a league or a pool, is scored like any other match. In a league it needs a winner, so a draw is refused. Record encho while it is level, then decide it by hantei if it is still level. On the public self-run page, a competitor scoring the bout is told to ask the organiser for the hantei, which only the organiser can record. In an Engi competition the winner is the side (a pair, or one competitor) with more flags, and the flags cannot end level.

When both sides of a tie-breaker withdrew earlier, the bout cannot be fought: the app says so and offers **Record as drawn (neither can fight)**. In a league or a pool, the drawn bout then settles nothing until the organiser acts. The organiser either enters lots for the place or fights the bout again from its notice. This does not apply when the two now share a place that needs no winner, or when the bouts already gave each a place of their own. Refer to [A tie-breaker neither side can fight](recording-decisions.md#a-tie-breaker-neither-side-can-fight).

On the court console a tie-breaker waits as Next like any other match, with a line saying which place it settles. A team daihyosen is also marked **DH**.

![The court console of Shiaijo A with a tie-breaker as Next: a DH mark, the two teams that finished level, the line "Tie-breaker for 1st place. They finished level, so this bout separates them.", and Start match and Call to court buttons.](../../screenshots/court-tiebreak-up-next.png)

![The score editor: Shiro on the left and Aka on the right, each with ippon buttons (men, kote, do, tsuki), a Mark draw control, foul counters, and an overtime toggle.](../../screenshots/mobile-score-editor.png)

!!! tip
    In self-run events, competitors or table helpers can record their own scores without the admin password. Refer to the [Competitor self-run guide](../competitors/self-run.md) and [Operating modes and access control](../organisers/operating-modes.md) for how that works.

On a laptop you can score without the mouse. When scoring an individual match or a kachinuki bout, press **M**, **K**, **D**, **T**, or **H** to award that strike to Shiro (White). Hold **Shift** with the same key to award it to Aka (Red). In an individual match, **X** marks a draw while neither side has a point, or takes the mark back. It does nothing where the match needs a winner. In the score editor opened from the **Scores** tab, **Left** and **Right** move to the previous or next match on the court. **Esc** closes a score editor that opens over the page; the editor on the court console has no **Esc**, **Left** or **Right** shortcut. The court console has four more keys for its queue (refer to [Keys for the court console queue](#keys-for-the-court-console-queue)). You can [turn the letter keys off](#turn-the-letter-keys-off). On a tablet, use the on-screen buttons.

Every tap on a running match is sent the moment you make it, on an individual match and on every bout of a team match alike. There is no Save step and no delay. Closing the editor, moving to another match or reloading the page keeps what you entered, even straight after a tap. If the connection is down, the app holds each tap on the device and sends it in order when the connection returns (refer to [Score without a connection](#score-without-a-connection)). On a team match, that includes:

- a bout's points and fouls
- a **Tie** or **Fusensho** on a bout
- **Encho** and **Undo encho**
- the fighters you name for a bout
- the representative bout's fighters and judges' decision

Some entries are not taps, so the editor holds them until you press **Finish**, **Start match** or **Save correction**. These are:

- on a running match, a **Mark draw**, a judges' decision (hantei) pick, and a withdrawal you have removed while correcting
- everything you enter on a match that has not started yet
- everything you enter on a finished match you are correcting

If you close the editor or move to another match with any of these not yet sent, the app asks first. It shows "Your unsaved entries will be discarded." and a question naming what you are about to do, for example "Leave this match anyway?". **Discard entries** drops them and carries on; **Keep entries** leaves them on screen and sends nothing.

On the court console, **Finish + Start Next** records the result and starts the court's **Next** match when it belongs to the same competition. If that match cannot start, for example because one of its competitors is fighting on another shiai-jo, the **Next** card says why. When **Next** belongs to another competition, or nothing is waiting, the button reads plain **Finish** and only records the result. A line under the editor then says "Next is from" and the competition's name, and tells you to start it from the **Next** card. Tap **Finish** a second time to confirm, as always. The console never starts a match from another competition for you: tap **Start match** on its **Next** card when you are ready, and the console switches to that competition.

The **Scores** tab and page, the pools and the bracket never start the next match for you. There, **Finish** records the result and stops, and you start the next match from its row. If you start a match from one of these screens on a shiai-jo that is already running a bout, the app warns you first. For example: "Shiaijo B is already running a bout. Pool A · Match 3 is running on Shiaijo B. If you start Pool A · Match 4 too, two bouts will be running on Shiaijo B at once. The court's score table will show both, and both can still be scored; the court's TV board shows only one of them. To get back to one bout at a time, the court's operator sends one of them back to the queue." Tap **Start anyway** to start it as well, or **Cancel** to leave it waiting. The court console does not offer this: there, send the running bout back to the queue or pick another bout.

To take back a strike, tap the scored mark itself in the centre of the board. The editor says so while any mark is scored: under the marks on an individual match, and once above the first bout on a team match. Taking one back frees a cell, and the next strike you award fills it. Take both back and the next two strikes fill the cells in the order you award them, from the outside in.

### The first match of a competition

While a competition's draw is still ready and nothing has been recorded, the app asks whether to start the competition before it records the first result, for example "Start Men's Individual?", and names the match. The first result is whichever comes first: a match started on a shiai-jo, a finished match or a decision. If the draw is still [hidden from the public](../organisers/run-tournament.md#keep-the-draw-from-the-public-until-it-is-ready), the question also says that starting makes it public at once. **Start the competition** goes ahead and fixes the draw, so competitors can no longer be swapped. **Not yet** sends nothing: the match stays as it was, still waiting in the shiai-jo's queue. In a score editor of the admin console the app also says "Not recorded: the competition was not started." If the organiser asked you to wait, choose **Not yet**. Once you have answered **Start the competition** for a competition, the app does not ask again for it, unless its draw is swapped, discarded or generated again first. The question is described in [Before the first result](../organisers/run-tournament.md#before-the-first-result).

### Match history

Every score editor has a **History** button under the board. It is closed until you open it, and opening it changes nothing on the match. It lists every save and every tap that reached the match, oldest first, in the order the changes were made. Each line shows:

- the time
- what made it: the score sheet, a decision, a reopen, a send-back to the queue, a move to another shiai-jo, a representative bout added or removed, and so on
- what it changed

Sometimes a change is kept rather than applied, because a newer change to the same thing was recorded first. It is listed with what it would have set, for example "Kept in history: points, MK vs H" or "Kept in history: the result, Kiken (voluntary) by Aka". A save kept whole for one reason says so. For example, "Not applied: older revision of this board" marks an earlier save from the same device that arrived after a later one. "Not applied: the match was already finished" marks a scoring change that reached a match after it was finished. A change that was recorded and later moved aside for the same reason is listed as "Later change moved to history" with "Moved to history: the match was already finished". A result another device recorded that the court's result replaced reads "Replaced by the court's result" (refer to [Whose result counts](#whose-result-counts)). The history is for the organiser and court operators: it does not appear on a competitor's score sheet in a self-run event.

## Send a match back to the queue

If you start the wrong bout, use **Send back to queue** on the running match. It is always offered, whatever has been scored. The match leaves the active view and returns to the Upcoming list so the correct match can start. It keeps any score already entered: its points, fouls, overtime and, for a team match, its bouts. When you start it again, the score board opens where it left off. If a mark was entered by mistake, tap it on the board to take it back.

While a match waits in the queue, every screen shows it as not started, the court display and the public viewer included, even when it holds points. They appear again when the match is started.

Starting a different match from the Upcoming list works the same way: the match in progress goes back to the queue with its score. The **R** key asks you first. If you switched by mistake, tap **Start match** on it to carry on.

Before the match in progress goes back, the app checks that the match you picked can start. If it cannot, for example because one of its competitors is fighting now on another shiai-jo, nothing changes. The match in progress keeps running with its score, and the picked match shows the reason.

Sometimes the app cannot check with the server:

- there is no connection
- the server does not answer in time
- a finish, start, send back or court move made on this device has not reached the server yet

In these cases it asks you instead:

- **Keep it running** leaves the match in progress as it is. Tap it if you picked the wrong match.
- **Send back and start** sends it back to the queue with its score and starts the one you picked. If the server then refuses the start, the match in progress waits in the Upcoming list with its score. Tap **Start match** on it to carry on.

In an engi match each flag is sent the moment you tap it once the match has started, so the flags are kept too.

Another device may start a match you are scoring before it has started, or reopen a finished match you are correcting. What you entered is then kept on screen. A note says the match was started (or reopened) on another device and that your unsaved entries are still here. Pick one:

- **Save** (tap it twice) adds your entries to the match as if you had scored them after the start. The other device's points stay as they are. Another device may also reopen a match that a withdrawal or a no-show decided. The editor then shows the reopened match with your entries on it, as **Save** adds them. The circles the withdrawal or no-show had given are gone, since they were never part of what you entered. If both devices scored the same point it counts twice: tap the extra mark to take it back.
- **Discard** drops your entries and shows the match as the server holds it.

Finishing the match waits until you have picked one.

The server may turn down a **Start match** tap, for example because the shiai-jo is busy, or because the match changed on another device. The editor then says so with the reason. It shows the match as not started again, with your entries still on screen, and offers **Start match** again. If another device started the match meanwhile, your entries are kept with the note described above, so you can save or discard them. The other device may finish the match, or send it back to the queue, before you pick. Your entries are then dropped, the editor shows the match as the server holds it, and a note says so.

!!! note
    Send back to queue only works on a running, unfinished match. A completed, scored match is not affected. To fix a result that has already been recorded, use **Correct** on the match in the Completed list (refer to [Correct a completed result](#correct-a-completed-result)).

## Correct a completed result

Once a match is scored it moves to the **Completed** list on the court console, and each row carries a **Correct** button. You do not have to leave the console to fix a mistake. Correct opens the finished match back in the score editor. It works while no match is running on the court. If one is, tapping **Correct** names that match and tells you to finish it or send it back to the queue first, then correct.

![The court console Completed list showing a finished match with its result and a Correct button.](../../screenshots/console-correct-completed.png)

What Correct offers depends on the format:

- For most matches, the editor reopens with the recorded scores ready to edit. Adjust the ippons, fouls, or winner, then use **Save correction**. A short reason is required so the change stays traceable. A judges' decision (hantei) given to the wrong competitor is corrected by picking the other competitor's hantei button and then **Save correction**. The new decision replaces the old one.
- For a kachinuki team encounter, the editor shows the recorded bouts with a **Reopen match** button. An encounter that ended with a withdrawal or a no-show shows **Clear kiken and reopen** or **Clear fusenpai and reopen** instead. Refer to [Correcting a withdrawal recorded by mistake](recording-decisions.md#correcting-a-withdrawal-recorded-by-mistake). Reopen is immediate: one tap returns the encounter to running with its bout log intact, so you can carry on or fix a bout. Reopening needs no reason. The app asks for none when you end the match again either, whether you finish on a scored bout or record a withdrawal or a no-show. Correcting a mistake never costs you more than a tap.

While a correction is open, **Start match** does not start another match: it tells you to save the correction or leave it with **Back to court** first. **Save correction** finishes it, and **Back to court** cancels it without saving. Someone may start a match on the court from another screen while you correct. The correction then stays open, and the running match is listed above it until you save or go back to the court.

Reopening puts the encounter back into play, and a court can only run one match at a time. On the court console nothing else is running while you correct. When you correct from the Scores page, another match may be running on that court. Then the editor names it and offers three ways forward:

- Leave it running.
- Send it back to the queue and reopen in a single step with **Queue it and reopen**.
- Reopen it beside the running match with **Reopen anyway**. This leaves two matches running on that shiai-jo at once. The court's score table shows both, and the shiai-jo display shows only one of them.

The match sent back keeps any score already entered for it and carries on from there when it is started again.

If you have changed the board without saving, a tap that would replace your changes asks first. That covers:

- **Clear kiken and reopen** (or **Clear fusenpai and reopen**)
- **Queue it and reopen**
- recording a withdrawal or a no-show, the one-tap **Record fusensho** included
- adding or removing the representative bout on a finished team match
- leaving the match, which includes **Close** and the previous and next match controls of the editor itself

On the court console, leaving the match also means any of these:

- **Back to court**
- **Correct** on another finished match
- starting another match
- switching to another shiai-jo from the title
- the **Dashboard** link
- **Public viewer** or **Sign out**

On a competition's page, while the bracket shows a match in the editor, leaving the match also means any of these:

- choosing another match
- any other section of the side menu
- another competition, or **+ Add competition**
- the links at the top of the page
- a match in the strip of matches in progress
- **Public viewer** or **Sign out**
- **Discard draw** or **Start competition** on a draw that is ready

The message reads, for example, "Your unsaved entries will be discarded. Reopen anyway?", or "Leave this match anyway?" when you leave it. **Keep entries** leaves what you entered on screen and sends nothing. **Discard entries** drops your changes at once and carries on as the tap would. A withdrawal or no-show recorded then keeps the overtime the match already had, not one you had just entered. **Send back to queue**, and moving the match in the editor to another shiai-jo (including when moving a running match), say the same in their own confirm when you have unsaved changes. They drop your changes as soon as you confirm. If you make changes while one of those confirms is open without that warning, confirming shows the warning and asks once more instead of dropping them. Choosing **Discard entries** drops your changes there and then, even if the screen you were leaving for does not open, for example when starting the competition fails. To keep your changes, choose **Keep entries** and save them first.

If the correction changes who won a knockout match, the later rounds update to follow the new winner. The next match, or the bronze (3rd-place) match, may already have been fought and scored. The app then refuses the correction and names the match that is blocking it by its number and round, for example Match 3 (Final). The round is the heading of the bracket column you find it under. You can confirm anyway. Confirming applies the correction and reopens the named match where it is, with the new competitor in it. Its winner is cleared, and its points and bouts are kept. Check them and take back any that no longer apply before you finish it again. The match was already played, so it stays where it is and nothing in the queue changes. A semifinal is the one case that names two matches at once, because it feeds both the final and the bronze match. Confirming then reopens both. A round further on that nobody has played yet stops showing the winner of the reopened match. A round further on that has already been played is not changed yet. When you finish the match you have just reopened, the app asks you the same question again for that round. You work forward one round at a time. A later slot that was only filled by a bye, and never fought, does not block a correction. It simply updates to follow the new winner.

If the next match, or the bronze match, is being fought right now, the correction is refused and nothing is saved. For example: "Match 3 (Final) is being fought now on Shiaijo A. Finish it or send it back to the queue, then save this correction again." Confirming cannot get past it. Sending the match back to the queue keeps its score. A later match may have been sent back to the queue with points already scored. It takes the new competitor's name and keeps its points. Check them when you start it, and take back any that no longer apply. When you are done, **Save correction** ends the correction, or use **Back to court** to cancel it without saving.

### Correct a pool result after the knockout has started

In a competition that has pools and then a knockout, a pool result decides who goes through to the knockout. You can still correct it after its qualifiers have been placed in the bracket, even after they have fought there.

- If the correction does not change who holds any qualifying place in that pool, it is saved as usual.
- If it changes a qualifier whose knockout match has not been played yet, it is saved. The new qualifier takes the old one's place in the bracket.
- If it changes a qualifier who has already fought a knockout match, the app shows you who moves before anything is saved. It also names the knockout match that was fought. For example: "Changing this result moves Pool A's 1st place from Aoki to Sato, who takes Aoki's place in the knockout. Match 9 (Quarterfinals) was already fought with Aoki: it will be reopened with its winner cleared and its points kept, and it must be finished again." A knockout match is always named with its round. That way it cannot be mistaken for the pool match you are correcting, which has its own Match 1, Match 2 and so on. Cancel to leave everything as it was, or choose **Apply and reopen**. The correction is then saved and the new qualifier is placed in that match. The match is reopened where it is, with its points kept. Check them, take back any that no longer apply, and finish it again. If a withdrawal decided that match, the competitor it barred can compete again. A later round that nobody has played yet stops showing the old winner. A later round that has already been played is not changed now. When you finish the reopened match, the app asks you about that round in the same way.
- If a knockout match that the change reaches is being fought right now, the correction is refused: "Match 9 (Quarterfinals) is being fought now on Shiaijo B. Finish it or send it back to the queue, then save this correction again."
- If the correction leaves a qualifying place tied, that place goes back to waiting in the bracket until the tie-break is fought. The tie-break winner is then placed there. A knockout match on that place that was already fought is reopened. It is fought again once the tie-break decides who holds the place.

A correction made while offline never carries a confirmation with it. If it reaches the server after a knockout match has been played with the old qualifier, it is not applied and you get a "Not saved" notice. Make the correction again once you are online, and the app asks you then.

## Matches waiting on earlier results

A knockout final cannot be called until the earlier bouts that feed it are scored. While it is still waiting, it appears under a **Later** heading with a **Waiting** tag. Its competitors read "Winner of …" until the feeding bouts are known.

The 3rd-place match waits there too until both semi-finals are scored. A side still waiting reads "Loser of" and the semi-final's match number (for example, `Loser of M5`). Once both semi-finals are scored, it moves to your queue as the 3rd-place match. A match waits until the results of the matches feeding it are recorded.

You cannot start a match that has no confirmed competitors. The Later heading lets you see that more play is scheduled for your court. The queue never appears empty when further matches are still pending.

## Projected start times

When a shiai-jo runs 5 or more minutes ahead of or behind schedule, the court console's **Next** card shows a projected start time such as "~10:52" instead of the planned time. The app estimates this from how far the shiai-jo has drifted from its plan, measuring every competition on the court. It compares when the last finished bout on that shiai-jo ended against its planned finish. When no bout is running, it uses how long the first waiting bout has been overdue instead. When neither applies, or the difference is under 5 minutes, the planned time shows as usual. The planned times stored on the Tournament schedule and the **Scores** tab remain unchanged.

The projected time is an estimate. Correcting the last finished bout re-stamps that bout and can move the estimate. Correct a result whenever it is wrong all the same. If a bout starts late after the shiai-jo stood idle, the next bout shows the current time (for example ~10:52 at 10:52) until the running bout finishes.

## Refresh the court view

If the console looks out of date (for example, a bout that finished on another court has not appeared yet), use **Refresh** in the header to re-pull this court's matches from the server. The console also refreshes automatically when it reconnects after a network drop.

## Score without a connection

The court console keeps working if it loses its connection to the server. You can finish scoring the bout in progress while offline. Everything you enter is held on the device and sent when the connection returns.

While a result is held on the device, the score editor says "Not sent yet: saved on this device, and sent when the connection returns." The console moves on to the next match once you finish a bout. For that reason, the bar at the top of every admin page also counts what is held, for example "Offline: 1 result not sent". The connection status beside it reads "Reconnecting…". When the connection returns and the held results reach the server, the count goes. A short message confirms it, for example "1 finished result sent." You do not need to do anything: keep scoring. A result you finish while the connection is working is sent at once, so neither appears.

If the browser cannot store what it holds (its storage is full), an alert says so. The score editor then says "Not sent yet: keep this page open until the connection returns." instead. The result is then held in that page only, and closing or reloading the page loses it. Keep the page open until it is sent.

Results held on the device are kept however long they wait. Everything you enter for one match is sent in the order you made it. A change waits behind an earlier change to the same match that has not been sent yet, so it never overtakes it. The next match started automatically after a finish also waits for that finish. Matches do not wait for each other, so a held result for one match never holds back another match. The server puts the changes in the order you made them, whatever order they arrive in. If you finish a match while offline and then tap again on the same match, both are kept: the later tap never replaces the finish. A decision and a score for the same match are both kept too. If the server refuses a held result when it is finally sent, you are told, with the reason. It is never treated as saved.

A result the court console holds while offline still counts as the court's when it is sent, as long as this tablet still runs the shiai-jo. It counts even if another device recorded a different result for that match in the meantime (refer to [Whose result counts](#whose-result-counts)). The points the court scored on that match before its result count with it, including those scored after the other device's finish. If another tablet took control of the shiai-jo before the result arrives, the result counts like any other device's instead, and can be answered "Not applied".

A court call made with **Call to court** while the connection is down is held on the device too. The match shows as called on this console at once. When the connection returns, the banner goes out and the other screens show the match as called. The banner counts its five minutes from the moment you made the call. A banner already over by then shows nothing, and the console, if still open, tells you the call did not go out. The match is still marked as called. A banner with little time left still shows for at least a minute.

A held call does not mark a match that started, moved or changed competitors meanwhile, or one with a competitor who was barred meanwhile, and the console says why. The banner is then withdrawn, or never shown, as long as the court console that made the call stays open. If that console is closed or reloaded meanwhile, the banner may still show when the connection returns. **Undo call** works without a connection too. An undo that is sent late leaves alone any call made after you tapped it. If you undo a call while it is still held, its banner is never shown. The other screens may still mark the match as called for a moment when the connection returns. Taking a banner down after it was shown is held and sent in the same way. A banner that is already gone is not an error.

If the server keeps failing a held result (an error on every attempt), it is still tried again. The bar at the top reads "Not saving: 1 result" and an alert says so. Your results for other matches are still sent. Later changes to the same match wait behind it until it goes through or you discard it. Its score editor then says "Not saved yet: the server keeps refusing it. It is still being tried." If it never goes through, open that match: its score editor shows **Discard held result** beside that line. After you confirm, that result alone is discarded and nothing else is. Check the match, and enter the result again if it is still needed.

The count in the bar at the top is also a button. Tap it to see everything held on the device. Each item names:

- what it is about: its competition and match, the team for a lineup, the competitor for a check-in, or the message of a court call
- what it is: a score update, a finished result, a decision, a team lineup, a check-in, the tournament settings or the fighting-spirit awards. For a call to court, it is the called mark or its undo, the court call or its withdrawal, or a clear of the court calls
- whether it is waiting to be sent, waiting for you to sign in, or the server keeps refusing it

An item the server keeps refusing has a **Discard** button, which works the same way: after you confirm, that item alone is discarded. Use it for anything held that has no score editor of its own to offer it, such as a lineup. An item that is only waiting for the connection cannot be discarded: it is sent when the connection returns.

Nothing you enter is thrown away. Changes are put in the order they were made, not the order they arrive. Each save says what it changed: the points, the result, the overtime, the flags, or one bout of a team match. Of the court consoles, only the one that runs the shiai-jo records anything for it (refer to [One device runs each shiai-jo](#one-device-runs-each-shiai-jo)). So a second device changing the same match is another screen, such as the **Scores** page. If two devices changed the same match while one was offline, changes to different things both apply, for example one device's points and the other's overtime. Scoring taps (a point, a foul, a flag, an overtime period, or taking one back) are not compared with each other. Each is counted, so the taps of two devices add up. They add up only to the most a side can have: two points in an individual bout, five flags in an engi match. Two devices that both tap the same point count it twice, up to that limit. For the other changes, such as a lineup, where both devices changed the same thing the more recent change applies. The other one is kept in the match's history rather than applied (refer to [Match history](#match-history)). The result follows its own rules, which the following paragraphs and [Whose result counts](#whose-result-counts) describe.

The device whose change was kept rather than applied is told:

- When none of a save applied, a "Not applied" notice appears on the score editor and as an alert. It says that a newer change to the same thing was recorded first. It also says that this one was kept in the match's history, so nothing is lost. When you see it, check the match and its history before entering anything again. Do not simply re-enter your result: a fresh entry counts as the newest change and would replace the one that was recorded first.
- When only part of a save was kept, the rest applies as usual. A short note in the editor names what was kept, for example "Kept in the match's history, not applied: points. A newer change to the same thing was recorded first."

A finished match keeps the result it was finished with. A point, foul, flag, or overtime period that reaches the server after the match was finished is not applied. It is kept in the match's history. This holds whichever of the two arrives first, because the changes are put in the order they were made. It also holds whether the finish came from the court or another device. The score editor says "Not applied: this match is already finished, so this change was kept in the match's history. To change the result, tap Correct." When only part of the save was held, the note in the editor reads "The match is finished: to change the result, tap Correct." To change the result, use **Correct** (refer to [Correct a completed result](#correct-a-completed-result)), not further scoring. The first result recorded for a match stands in the same way. If a second device finishes the same match without having seen the first result, its finish is kept in the history and the first result stays. The one exception is the court's own result, which counts over a result another device recorded that the court had not seen (refer to [Whose result counts](#whose-result-counts)).

Sometimes a point, foul, flag, or overtime period was made before the match was finished, on a device whose score the finishing court had not yet seen. It is not added to the finished match either. The result stands as it was finished, and the change is kept in the match's history. That device is told "Not applied: the result was recorded without this change, so it was kept in the match's history. To change the result, tap Correct." This holds whichever reaches the server first. When the tap arrived before the finish, it first showed as counted. The device is told as soon as it next receives the match, even after it was offline or the page was reloaded. That alert names the match and the tap. A change the finishing court's screen already showed is part of the finish and counts once.

A match closed with a kiken, fusenpai, or fusensho (a withdrawal, or a fusensho recorded for a competitor barred elsewhere) keeps that result too. Points or overtime sent for it by a device still scoring the match, for example from a device that was offline when the match was closed, are not applied. The result stands. The match's history records the held change with the reason "the match was already finished". The score editor on that court shows the same notice as for any finished match: "Not applied: this match is already finished, so this change was kept in the match's history. To change the result, tap Correct." To change that result, use **Correct** and change the decision there, not further scoring.

The same rule holds the other way round. A finish made earlier may reach the server after a later change to that match was already recorded, for example a finish held on a device that was offline. The finish is then recorded, and the later change is moved to the match's history. The court that sent the finish sees "Saved. A later change to points was made after the match was finished, so it was moved to the match's history." When a finish held while offline lands, an alert says "A held result was saved. A later change to that match was moved to the match's history." The court's own result can replace a different result another device recorded (refer to [Whose result counts](#whose-result-counts)). When it does, the alert instead says "A held result was saved as the court's. A different result recorded on another device for that match was moved to the match's history." There is nothing to correct: the match has the result it was finished with. The history lists the moved change as "Moved to history: the match was already finished". If that later change was right after all, correct the result as usual.

This applies to a correction as well. A correction you save while offline is held on the device like any other result. It can reach the server long after you wrote it. If someone has changed the same thing on that match in the meantime, your correction is kept in the match's history rather than applied on top. You get the same "Not applied" notice. Look at the current result and its history first, since it may already be right. If it is not, correct it again from what is now recorded.

## Team matches and kachinuki

In a regular team match every bout is fought, so **Finish** does not record the encounter while a bout has no result. It names the bouts that still need one. Give each of them a score, a **Tie**, or a **Fusensho**. Every bout needs a result or a decision, whoever the lineups name:

- If only one team has a fighter for a position, record a **Fusensho** for that team.
- If neither team has a fighter for a position, record that bout as a **Tie**: it counts as an individual draw for both teams.

**Save correction** follows the same rule.

A team match that ended with a withdrawal (**Kiken** or **Fusenpai**) is the exception. When you correct a bout fought before the withdrawal, **Save correction** saves the bouts you enter. It keeps the withdrawal exactly as it was recorded: the same winner, and the same effect on the team's eligibility. The bouts nobody fought after the withdrawal are not left empty. They are credited to the other team, 2-0 each, exactly as a fusensho bout is scored. Refer to [Fusenpai and fusensho](recording-decisions.md#fusenpai-and-fusensho). An individual match corrected after a withdrawal works the same way. The withdrawn competitor's points you enter are saved, and the winner's circles for that decision and the withdrawal are kept.

When the withdrawal itself is wrong, there are two fixes:

- If it was recorded against the wrong team, open **Withdrawal or no-show** in the same editor and record it again for the other team.
- If nobody withdrew, choose **Clear kiken and reopen** (or **Clear fusenpai and reopen**). The match goes back to in progress with the bouts already fought kept, and the team is eligible again. You then score the remaining bouts and finish it.

For both fixes, refer to [Correcting a withdrawal recorded by mistake](recording-decisions.md#correcting-a-withdrawal-recorded-by-mistake).

Kachinuki team encounters are scored one bout at a time. Score the current bout, then use **Record bout** to keep going: the winner stays on and the next pairing is added. Use **End match** instead to finish on the last scored bout. You decide when the encounter is over. End it when a team is out of fighters or when the other team's Taisho has been beaten.

A team with no saved lineup fights in member number order. The first bout is member 1 of each team. **Record bout** pairs the winner with the loser's next member, whether or not those members have a name yet. A member without a name shows by number, for example "T1.2", and you can type the name over it on the bout. When a team has no fighters left, the line above the current bout says so, for example "Aka has no fighters left. End match finishes the encounter."

If the team members or the lineups cannot be read, the sheet shows one warning for that match. **Record bout** still records the bout you scored. The rest depends on what cannot be read:

- With the team members unreadable, the warning is "Team members could not be read, so fighters are not seated by member number. Add each bout's pairing by hand." It shows only when a lineup leaves a place to fill. **Record bout** brings in only the fighters a saved lineup names. After a team with no saved lineup loses a bout, no pairing follows.
- With the lineups unreadable, the warning is "The lineups could not be read, so who fights next is not worked out. Add each bout's pairing by hand." **Record bout** adds no next pairing.

Either way the line that a team has no fighters left never takes the place of the current bout. When no pairing follows, tap **+ Add next bout manually** and pick or type both fighters of the next bout. Tell the organiser that the file could not be read. If the bout you recorded names no fighter, the sheet says the score is saved but no pairing was added. Pick or type who fought and tap **Record bout** again, which records the bout. Then add the next one with **+ Add next bout manually**. Once the file can be read again, the next **Record bout** pairs by member number again.

On a tied bout you also decide what the tie means, according to the [kachinuki mode](../organisers/team-tournaments.md#kachinuki-modes) in force:

- **Record bout** retires both fighters. Under the taisho rule a Taisho who draws stays on, and **Record bout** pairs them with the next opponent automatically.
- **Encho** keeps the same pair fighting when the pairing must produce a result. It is available in any stage.
- **End match** records a drawn encounter in pools or leagues. In a knockout a tied last bout cannot end the match, so continue with **Record bout** or **Encho**. When both teams have nobody left, **Record bout** adds no pairing: use **Encho**, or **+ Add next bout manually** if a team has another fighter.

If you finish too early, open the completed match and use **Reopen match** to carry on. Reopening takes a single tap, and ending the match again asks for no reason. The bouts you have already fought stay on screen as read-only rows above the current bout. The encounter reads like a regular team sheet, and you can check the winner-stays-on order at a glance. **× Remove this bout** takes back an unscored pairing the app added by mistake without ending the encounter.

To fix a bout you have already recorded, tap its row: it reopens in place with the scoring controls. If your change flips who won, the app flags the later bouts for you to check. Refer to [Scoring a kachinuki encounter](../organisers/team-tournaments.md#scoring-a-kachinuki-encounter) for the full flow.

![The kachinuki score editor: the one-line Kachinuki (winner stays on) note above the bout list, the bouts already fought shown as read-only rows above the current bout (which carries the ippon buttons for each side), a muted line just above the current bout naming each team's fighter on and the fighters left, the × Remove this bout undo, and the Record bout and End match footer actions.](../../screenshots/kachinuki-scoring-buttons.png)

A fighter's name you type on the score sheet is matched against the team's member list. The sheet waits for that list first, for up to about 12 seconds. While it waits, the name stays in its box and these are greyed out:

- **Close**, **Cancel**, **Prev** and **Next**
- on a regular team match, also **Finish** (or **Save correction**) and the representative bout buttons
- on a kachinuki match, also **Record bout** and **End match**

Once the list arrives, the name picks its member, names a blank numbered place, or adds a member, as described under [Team members](../organisers/team-tournaments.md#team-members), with no note.

If the list cannot be loaded, for any reason, the name is saved in the match's lineup by that name alone. Nobody is added to the team. The row under the bout then says "Saved by name only: the team member list could not be loaded. Scores will still record normally." Keep scoring, and tell the organiser. Once the team members can be read again, fix each name saved by name only before the next **Record bout**. Pick the team member from the list in place of the name. For a person who is not a team member yet, type the name again on the bout instead. In a kachinuki match a name saved that way does not count as the member it names. Member number order can then seat that person a second time. Refer to [When the team member list cannot be loaded](../organisers/team-tournaments.md#when-the-team-member-list-cannot-be-loaded) for what the organiser checks.
