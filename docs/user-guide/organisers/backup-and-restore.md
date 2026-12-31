# Backup and restore

A backup is a zip archive of the whole tournament or of one competition. Restoring one puts that data back, after a mistake, a failed computer, or an accidental change, and a restore can itself be undone. Taking a backup does not interrupt running matches.

## The backup routine

The app saves every change to disk as it happens. A backup archive is a copy you can carry to another computer or return to after a wrong correction. Take one at these points:

1. **Before the event begins**: take a full backup once your rosters, pools, and brackets are set up.
2. **After each round completes**: take a backup when pool play finishes, and after major knockout rounds.
3. **Before any risky correction**: take a backup before re-opening a completed match, changing a scoreline, or editing pool standings.

You can back up the entire tournament at once, or back up any single competition on its own.

## Which version can restore a backup

A backup can be restored with the version of the app that made it or any later version. A later version brings the restored data up to date, as it does a data folder after an upgrade. Other backups and builds follow these rules:

- A backup that a later version made is refused, since an earlier version cannot read what a later one may have written.
- Some builds have a version with no place in the release order, such as one built from a source branch. Such a build restores only backups that carry exactly its version. Its own backups restore only on a build with that same version.
- A Docker image built with uncommitted changes restores as the version it was built from. It restores that version's backups and earlier ones. Its own backups, however, restore only on a build with exactly its version.
- A backup made with a version older than this app can bring up to date (before 2.3.0, for this version) is refused too.

The same holds for daily copies and safety copies.

## Automatic daily copies

While it runs, the server checks when it starts and then once an hour. It takes a backup of the entire tournament in any of these cases:

- The newest daily copy is at least 24 hours old.
- There is no daily copy yet.
- This version of the app cannot restore the newest daily copy.

These rules also apply:

- A daily copy is created only if something has changed since the newest daily copy. Backups you download and safety copies do not count. A newest daily copy that this version cannot restore counts as none. So after you go back to an earlier version, its first check takes a copy even when nothing has changed. A save that changes nothing, such as the same score sent twice, does not count as a change.
- A copy is also taken when the app is closed normally, if something changed since the newest daily copy, or this version cannot restore that copy. A crash, a pulled plug, or a shutdown that runs past its time limit takes none.
- The app takes no daily copy while the tournament has no competitions.
- Daily copies are saved inside the `backups/` folder within your tournament data directory, on the computer that runs the app (the server), not on the device whose browser you use.
- The app never deletes backup files automatically. Every copy remains on disk until you choose to delete it.

## Privacy of backup files

A backup archive does not contain the admin password, so a tournament restore keeps the admin password you already have. In file mode, a whole-tournament restore needs one when the data folder has no tournament or no admin password yet. On the command line, you pass `--password`.

A backup file does contain every competitor's full name, dojo, match record, and tournament results. Keep your backup files private and do not share them on public channels.

A competition that has links to reveal hidden names also carries, in its backup, the secret those links are worked out from. Anyone who holds the archive can work out the links and so read every name, even when the public pages show numbers. Keep the archive as private as the admin password. Refer to [Hide competitor names from the public](hide-competitor-names.md).

## How to create a backup

1. In the admin console, click **Backup and restore** on the dashboard.
2. To save the entire event, click **Back up the whole tournament**. Your browser downloads a zip file containing all competitions, participants, matches, tournament settings, logos, and sponsor images.
3. To save a single competition, scroll to **Back up individual competitions** and click **Back up** next to that competition. Your browser downloads a zip file containing only that competition.

The file is named after the tournament, then the competition ID for a single competition, then the time in UTC, for example `london-cup-mens-individual-20261104T031552Z.zip`. Downloading needs no second password. In self-run mode, every action on this page is for organisers only and needs the admin password.

If a competition has a change that could not be written to disk, the backup is refused and says so. Free disk space or fix the data folder's permissions, then take the backup again. If that does not clear it, refer to the same refusal under [When a restore is refused](#when-a-restore-is-refused).

## Restoring from a file

You can restore data from a file on your computer, or from one of the copies kept on the server machine:

1. Under **Restore from a file**, click **Choose a backup file** and pick your backup zip file. Alternatively, scroll down to **Copies kept on this computer** and click **Restore** next to any saved copy.
2. The app inspects the archive and shows a **Restore plan**, naming the file it came from. This is a dry run: nothing on disk changes yet.
3. Review the plan warnings, including how many recorded results each competition will lose or change, and make your choices for each competition.
4. Click **Restore**. To leave the plan without restoring anything, click **Cancel** beside it.
5. The app checks your choices once more, so a name that is already used is shown on its competition before you are asked for the password. The confirmation dialog then sums up what the restore will do, for example `This restore replaces 5 competitions, adds 1 copy and leaves out 1 competition. 42 recorded results will be lost or changed.` Enter the admin password to proceed.

An uploaded file can be at most 64 MB. A downloaded file larger than that restores from the command line. A daily or safety copy of any size restores from **Copies kept on this computer**.

![Previewing a tournament restore plan with choices for existing and missing competitions](../../screenshots/backup-restore-plan.png)

### Restoring one competition from a tournament backup

If you have a whole-tournament backup file but only want to restore one competition from it, you do not need to restore everything else.

Above the competitions in the restore plan, the **Restore** list starts at **All competitions**. Pick **Only** and a competition's name to run the preview again for that single competition. The other competitions in your data folder and your tournament-wide settings are left as they are. Pick **All competitions** to go back to the whole tournament. Changing the list clears the choices you made in the plan. The list appears when the backup holds two or more competitions.

### The choices you must make

When restoring, the plan presents you with decisions depending on what is currently in your data folder:

- **For a competition that already exists in the folder**: the plan lists it under its name in the backup. If you renamed it after the backup was made, a line below gives the name it has now. **Replace it** brings back the backup's name, and **Keep the one I have** keeps the new one. The command line shows the same, for example `("Men up to 2D", called "Men Kyu to 2D" now)`.
    - **Replace it**: overwrites the current competition with the one from the backup.
    - **Restore as a copy named:** keeps your current competition intact and restores the backup copy under a new name. You must type a name for the new copy in the box.
    - **Keep the one I have (don't restore it)**: leaves your current competition exactly as it is, and the backup's version of it is not restored. Offered when restoring a whole tournament.
- **For a competition that is only in the backup file** (when restoring a whole tournament): it is added as a new competition, with no question asked. Tick **Don't add it** to leave it out; the competition is then not created.
- **For a competition that exists in the folder but is missing from the backup file** (when restoring a whole tournament):
    - **Keep it**: leaves the competition in your tournament folder as it is.
    - **Remove it**: deletes the competition from your tournament folder.

When you restore **Only** one competition, or a competition backup, there is no choice to keep your current competition or to leave the competition out. That would restore nothing, so click **Cancel** under the plan instead. A competition you keep, or do not add, keeps its own name and number prefix. The plan's name and prefix checks treat it as staying in place.

Nothing is preselected. **Replace all existing** answers **Replace it** for every competition that already exists. You can still change any of them. Until you make a choice for every competition that requires one, the button stays disabled and names the next open choice, for example `Choose what to do with "Mens Individual"` or `Enter name for copy of "Mens Individual"`. Tapping it takes you to that choice.

As you choose and type, the app checks your choices against the data folder. A name for a copy that is already used shows **That name is already used.** under its box. The button then reads, for example, `Pick another name for the copy of "Mens Individual"`. If a competition from the backup has the name of another competition that stays in place, it shows **Another competition already has this name.** The button then names it until you choose something else for it, such as a copy with a new name.

### What is restored and what is not

When you restore a backup:

- **What comes back**: Competitor lists, pools, brackets, recorded scores, decisions, match histories, lineups, team members, and overrides. A whole-tournament restore also brings back the tournament settings, logos, and sponsor images. A competition backup, or a restore of **Only** one competition, leaves the tournament settings as they are.
- **Printed QR codes and the phone test**: The app keeps a list of printed QR codes so it can still tell you what to reprint after an address change.
    - **Printed-code records, whole-tournament restore**: The list is kept, except the records of a competition the restore removes, and the backup's poster records are added. The backup's records are also added for the competitions the restore creates or replaces under their own id, not those restored as a copy or kept.
    - **Printed-code records, one competition**: A restore of one competition drops the printed-code records of a competition it removes in the same way.
    - **Phone test and confirmation**: A whole-tournament restore forgets this computer's last passed **Test with your phone** and your **This address is right** confirmation, because they describe this computer's network and not the backup. A restore of one competition keeps the phone test.
    - **Codes on screen**: A whole-tournament restore also drops every phone-test code still on screen. A phone that scans a code shown before the restore opens the page but the badge does not change to Tested, so make a new code.
    - **Test again before printing**: After a whole-tournament restore, the badge reads **Not tested on this network** again and the moved-network banner can come back, so test the address again before you print.
- **Announcements are not restored**: Announcements live only in temporary server memory and expire on their own. They are never saved in backup files.
- **Calls to court are not restored**: In a competition the restore brings back, no match shows as **Called**, even one that was called when the backup was made. Call it again if it is still waiting. A competition the restore leaves alone keeps its calls. When you use **Undo this restore**, the competitions it puts back show the calls that stood before the restore, and the calls made in them since end.
- **Offline court devices**: Let every court device sync before you restore. If a court table device recorded scores while offline and reconnects after a restore:
    - If the device's recorded change is newer than the restored match record, the server applies the change. An older change is kept in the match's history instead.
    - If the restored record already has that match marked as finished, the late change is preserved in the match's audit history instead of altering the result.
    - If the restored tournament no longer holds that match (for example, if the competition was removed or was not yet drawn in the backup), the late change is refused.
- **Tournament mode change warning**: If a tournament restore changes the operating mode (for example, from officiated mode to self-run mode), the plan displays a warning. The mode changes what the public page can do, such as whether anyone can enter scores.
- **Hidden names in a self-run tournament**: Only an officiated tournament may hide competitor names. A competition restored into a self-run tournament with its names hidden is restored like any other, with no warning. Its public pages show the names, because the competitors score their own matches there. The competition keeps its option, which applies again if you restore that competition into an officiated tournament.
- **Reveal links after a restore**: A restore keeps the links that [reveal hidden names](hide-competitor-names.md) as the backup held them. A competition you restore in place (a plain restore, or **Replace it**) comes back with its own secret. A link or tag you printed before the backup then still works, as long as the backup was made after the competition's links were first switched on. A backup made before that holds no secret, and the competition's earlier links stop working. The expiry time, **Links stop working at**, comes back with the competition too. A competition restored **as a copy** gets new links of its own. The original's printed links never reveal the copy's names. The copy's links, once shown in its **Settings** or printed on its tags, are different from the original's. After a restore that changes a competition's links, print the tags and the competition QR code again.
- **Missing shiaijo warning**: If a competition, restored or staying in place, uses a shiaijo that the restored tournament settings do not have, the plan warns you. Its matches there cannot be called until you add the shiaijo back in the tournament settings or move those matches to another shiaijo.
- **Matches that were running in the backup**: A match the backup holds as running comes back in the queue with its score, as if you had sent it back to the queue. The plan lists how many for each competition before you choose. Start it again from the court when its shiaijo is free. If the app cannot finish this step, or the number prefix check (refer to **Number prefix collisions**), the restore card says so. Restart the app and it finishes them as it starts.
- **Number prefix collisions**: If a restored competition uses a competitor number prefix that a competition staying in place, or another competition in the same restore, already uses, the app assigns a new prefix automatically. A warning tells you to reprint tags for that competition.
- **Running matches**: If a competition you could replace or remove has matches in progress on court, the plan warns you before you choose. It names the choice that would replace or remove them. The page lets the restore go ahead, and the restore replaces those matches with the backup's version. On the command line, the same restore is refused unless you pass `--allow-running`.
- **Do not upload images during a restore**: Do not upload tournament logos or sponsor images while a restore is running. Branding and sponsor folders are swapped as part of the restore process, so an upload in progress could fail or be overwritten.

### When a restore is refused

A refused restore changes nothing. The page tells you why, and the common reasons are:

- **That name is already used**: the name you typed for a copy is taken. The plan normally shows this before you are asked for the password. The restore still refuses it if another competition took the name in the meantime. Pick another name.
- **Another competition already has that name**: a competition from the backup has the same name as one that stays in place. The plan shows this on the competition before you are asked for the password, and the restore refuses it if it still holds. Rename one of them, restore it as a copy with a new name, or keep the one you have.
- **Matches are running**: after the plan was made, a match started in a competition the restore replaces or removes. The plan is checked again; click **Restore** again to go ahead.
- **The competitions changed since the restore was checked**: someone added or removed a competition after the plan was made. Check the plan again, then restore.
- **A competition folder in the app has no settings file**: that competition cannot be copied before the restore replaces or removes it. Keep it, or restore the backup's competition as a copy.
- **A competition has a change that could not be written to disk**: free disk space or fix the data folder's permissions, then try again. The restore writes that change first, so it goes ahead once the disk accepts writes; restarting the app does not help. If that does not clear it, a folder the change names may have been removed outside the app. Restore that folder, or check the server log, which names the change's log file. [Write guarantees](../../architecture/data-model.md#5-write-guarantees) explains what to do with it.
- **The backup file could not be read from the upload**: the upload failed. Choose the file again.
- **The backup file is over 64 MB**: the page cannot take an upload that large. Restore it from the command line, or, for a daily or safety copy, from **Copies kept on this computer**.
- **A file cannot be read**: the backup is damaged, or the app cannot read its own list of printed QR codes. Only restoring a whole tournament reads that list, so a single-competition restore is never refused for that reason. Try another copy first. If every copy is refused, the data folder's `qr-address.json` is probably the file that cannot be read: fix its permissions, or move it out of the data folder, and restore again. Moving it makes the app forget the printouts the backup does not hold, including those of competitions that stay in place, so after an address change reprint anything you are unsure of.
- **That backup is not there any more**: the kept copy was deleted, for example from another browser tab. Reload the list.
- **Wrong password. Nothing was restored.**: the password typed in the confirmation dialog was wrong. Type it again.
- **This file is not a backup this app can restore**: the file is damaged, was changed after it was made, is not a backup archive, or was made by a newer version of the app that stores backups differently.
- **This backup was made with version ... and this app is version ...** (or **This backup does not say which version made it**): a later version of the app made the backup, or a build this version cannot be compared with. In that second case the message adds **These two versions cannot be compared**. [Which version can restore a backup](#which-version-can-restore-a-backup) explains the rule. The plan says so before anything changes. Restore it with the version that made it or a later one.
- **This app can bring a backup up to date only from version ... on**: the backup is older than the oldest version this app can upgrade from. Restore it with a version between the two, then take a new backup there.

If the page says **The restore could not be completed**, something failed partway through. Restart the app: it finishes a restore that was under way as it starts.

## Safety copies and undoing a restore

Before a restore changes anything, the app takes a safety copy of the data that is about to change. This safety copy is saved in the `backups/` folder with a filename that contains `before-restore`, for example `20261104T031552Z-before-restore-tournament.zip`.

When the restore completes, the page displays a confirmation card with an **Undo this restore** button:

![Restore completed card showing safety copy name, prefix reprint warning, and Undo button](../../screenshots/backup-restore-done.png)

Clicking **Undo this restore** shows the undo's plan, with a line on each competition saying what the undo does with it. It then prompts for the admin password. The dialog sums up the undo, and confirming it puts back the data from the safety copy:

- Competitions that were replaced return to their pre-restore state.
- Competitions that were removed are brought back.
- Competitions that were created or restored as copies are removed.
- Competitions that were kept remain untouched, including a competition you kept instead of restoring it. A competition you chose not to add was never created, so the undo has nothing to do with it.
- Matches that were running when the safety copy was taken come back in the queue with their score, as after any restore.
- After a tournament restore, the tournament settings, logos, and sponsor images return as well.

The card, and its button, last until you leave or reload the page. After that, click **Restore** on the `before-restore` copy in the list instead, which asks the usual choices.

An undo is itself a restore, so the app takes a new safety copy before undoing. The card then reads **Restore undone**, names that new copy, and offers no second undo. To reverse an undo, restore that new safety copy from **Copies kept on this computer**.

## Copies kept on this computer

The **Copies kept on this computer** section lists the backup archives the app saved inside the data directory's `backups/` folder. "This computer" is the one running the app, which may not be the device whose browser shows the page:

- **Daily**: automatic copies, taken once a day when the data changed, and when the app is closed normally after a change.
- **Before restore**: safety copies taken immediately before a restore operation.

A copy this version cannot restore, such as one a later version made, stays listed. Restoring it is refused, as [Which version can restore a backup](#which-version-can-restore-a-backup) explains.

A file you copy into `backups/` yourself, such as a downloaded backup, is not listed: the list shows only files with the app's own names. Restore such a file with **Restore from a file**.

Each copy shows its kind and the local time it was taken first, then its file name and size, and provides three actions:

- **Download**: downloads the backup zip file to your local computer.
- **Restore**: opens the file in the restore planner to review choices and restore.
- **Delete**: prompts for the admin password and permanently removes the backup file from the server disk.

## Using the command line when the server is stopped

Use the command line in either of these cases:

- The app will not start.
- You need to restore data onto a new computer before starting the app there.

Always stop the `mobile-app` server before running command-line backup or restore commands. The command-line tool reads and writes the tournament files directly on disk. If a server has the folder open, the command stops with "This folder is already open in another Bracket Creator on this computer" and changes nothing. If a competition has a change that could not be written to disk, the command refuses. Free disk space or fix the data folder's permissions, then run the command again. If that does not clear it, a folder the change names may have been removed outside the app. Restore that folder, or set aside the change's log file by renaming it so its name no longer ends in `.json`, as [Write guarantees](../../architecture/data-model.md#5-write-guarantees) explains. The lines the command prints above the refusal name that file.

### Command-line backup

To back up an entire tournament folder:

```bash
bracket-creator mobile-app backup --folder ./tournament-data --out ./backup-2026.zip
```

To back up a single competition by its ID:

```bash
bracket-creator mobile-app backup --folder ./tournament-data --competition mens-individual --out ./mens.zip
```

### Command-line restore

To restore a tournament archive, specify your choices for every competition that requires one:

```bash
bracket-creator mobile-app restore ./backup-2026.zip \
  --folder ./tournament-data \
  --replace mens-individual \
  --copy juniors-individual="Juniors Individual (Copy)" \
  --keep open-championship
```

In a whole-tournament restore, `--keep ID` leaves the folder as it is for that competition. One you already have is not replaced, and one only the backup holds is not added. Without the flag, a competition only the backup holds is added. The command prints `Kept:` and `Left out:` lines for them. With `--only`, `--keep` is not a choice.

Three more flags change what a restore does:

- Add `--only ID` to restore one competition from a tournament archive.
- Add `--remove ID` to remove a competition that the backup does not hold.
- Add `--undo` with a `before-restore` file to undo a restore.

The [mobile-app command reference](../commands/mobile-app.md#mobile-app-restore) lists every flag.

Into a folder with no tournament yet, only a whole-tournament archive can be restored. You must also pass `--password` to set the admin password, unless you pass `--lock-password` because you will start the server in locked mode.

If you run `mobile-app restore` without specifying decisions for competitions that require them, the command does not make any changes. Instead, it prints the required choices so you can re-run with the appropriate `--replace`, `--copy`, `--keep`, or `--remove` flags, for example `mens-individual ("Mens Individual"): choose replace, copy or keep`.
