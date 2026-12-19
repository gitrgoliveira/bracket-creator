# Your first tournament

This page walks you through the fastest path from opening Bracket Creator to real-time results on a screen. Each step links to the full reference for that topic.

## 1. Install and open Bracket Creator

Install Bracket Creator on the computer that will run the tournament, following the section of [Download](../install/download.md) for it (Windows, macOS or Linux). Then open it like any other program: from the Start menu, from Applications, or from the application menu.

Your browser opens at **Open a tournament**. Choose **A new tournament**, keep the suggested folder or give it another name, and select **Make the folder and start**. Every result is saved in that folder as you go. Next time, the tournament is listed under **Recent tournaments**. Refer to [launch](../commands/launch.md) for the folder page and the icon's menu.

![The folder page: recent tournaments, another folder, and a new tournament.](../../screenshots/launch-folder-page.png)

The app then asks you to create the tournament. Before you start, read [Operating modes](../organisers/operating-modes.md) to choose between officiated and self-run: the tournament type cannot be changed after the tournament is created. Then fill in the name, start date, duration in days, number of shiai-jo, the tournament type and the admin password, then select **Create tournament**.

The form also has an **Optional** part with four closed sections: public information such as the Public URL and the venue, the competitor names choice, branding and sponsors. Fill them in now, or leave them for **Edit details** later. A tournament needs only the main fields. Refer to [Create the tournament](../organisers/run-tournament.md#create-the-tournament).

The operating system may ask whether to allow incoming connections for Bracket Creator: allow them, or the other devices in the hall cannot connect. [Security notes](../organisers/operating-modes.md#security-notes) explains what opening the app to the hall network means for the admin password.

To start the app from a terminal instead, on a folder you name, run `bracket-creator mobile-app --folder ./tournament-data --bind 0.0.0.0`. `--bind 0.0.0.0` lets the other devices reach it. Refer to [Start the server](../organisers/run-tournament.md#start-the-server) for its flags. To run it in a container, use the [Docker option](../install/download.md#any-computer-with-docker), which is already open to the other devices in the hall.

## 2. Create a competition

From the dashboard, click **+ Add competition**. Choose Individual or Team, then pick a format: **Knockout only**, **Pools + Knockout**, **League**, or **Swiss** (work in progress). Refer to [Formats](../organisers/formats.md) for a description of each format and when to use it.

The number of shiai-jo you entered in [Install and open Bracket Creator](#1-install-and-open-bracket-creator) is your venue's total. It can be anything from 1 to 16. Each competition is then assigned some of them. A competition that ends in a knockout must be assigned 1, 2, 4, 8 or 16. Its bracket splits into one block per shiai-jo, and those blocks merge in pairs. So a hall with three shiai-jo runs each competition on 1 or 2, and can run two competitions at once to use all three. Refer to [Assigning shiai-jo](../organisers/run-tournament.md#assigning-shiai-jo).

![Creating a competition: the name, type, format, pool-size, and shiai-jo options on the setup form.](../../screenshots/mobile-create-competition.png)

## 3. Add competitors

Open the competition setup and paste a newline-separated roster into the participant panel, then click **Apply changes**. The [Run a tournament](../organisers/run-tournament.md) guide covers import options and roster management in full.

![The participant panel: a line-numbered paste box holding a roster of names and dojos, with a CSV import area above it.](../../screenshots/mobile-add-participants.png)

## 4. Generate the draw and start

Click **Generate draw** to build the pools and bracket. Review the preview, then click **Start competition**. Matches now appear to scorers and to the public viewer page.

![The draw preview: pools of players with their result grids, ready to start or discard.](../../screenshots/mobile-draw-preview.png)

## 5. Enter a score

Go to the **Scores** tab, open a match, and record the result. Refer to [Scoring a match](../court-operators/scoring-a-match.md) for the full scoring workflow, including points, decisions, and team bouts.

![The score editor: Shiro and Aka fighters with ippon buttons, foul counters, and decision controls.](../../screenshots/mobile-score-editor.png)

## 6. Bring in the courts and screens

You can do this any time after step 1. Select **Court address** at the top of the organiser page. It shows the address the other devices open, such as `http://192.168.1.10:8080`, with a QR code. Scan the QR with a court tablet, a phone or the browser of a scoreboard TV on the same Wi-Fi. They need no password to follow the tournament. Standings and brackets update in real time as a scorer records each result.

![The Court address window: the address for the courts and its QR code.](../../screenshots/court-address.png)

If a device cannot open the address, check that it is on the same Wi-Fi and that the firewall allows Bracket Creator: refer to [Firewall and Wi-Fi](../install/download.md#firewall-and-wi-fi). Refer to [Following a tournament](../spectators/following.md) for the full viewer experience.

## If you print your brackets instead

Steps 1 to 6 run the whole tournament in the app. To run the day from paper instead, with no app at the courts, follow steps 1 to 4 up to **Generate draw** for every competition. Then print from the app instead of starting the competitions:

- **Export PDFs** on the dashboard renders print-ready PDFs from the draw you generated. They cover the registration sheets, name sheets, competitor tags, pool and match sheets, and bracket trees of every competition. The [sample printouts](../organisers/sample-printouts.md) show a page of each. A competition with no draw yet prints as empty places. It needs LibreOffice, which is free, on the computer running Bracket Creator. Without it, the Export PDFs window says so with a **Get LibreOffice** button. Install LibreOffice, then press **Download** again: Bracket Creator finds it without a restart. With Docker, run the `ghcr.io/gitrgoliveira/bracket-creator-mobile-pdf` image instead.
- **Download blank template (.xlsx)** on a competition's **Export & print** tab gives the same draw as a workbook with linked formulas for scoring by hand. Before the draw it gives empty places only, sized from the expected number of participants. The tab warns if you have not shuffled the competitor list yet.

Neither export covers a Swiss competition; follow its live standings instead. Refer to [Export and print](../organisers/run-tournament.md#export-and-print).

Competitor tags carry QR codes only once the tournament has a **Public URL**. The venue posters always carry one: it opens the Public URL, or, while that is blank, the address the page is open at. The print screens also name the address the codes open and list what was printed with an old address (refer to [Printed QR codes and the network](../organisers/run-tournament.md#printed-qr-codes-and-the-network)).

--8<-- "qr-address-warning.md"

On the day you need:

- **A3 printer**: for team and competitor name sheets
- **A4 printer**: for the bracket trees
- **Scoreboards, whiteboard markers, scissors, tasuki**: for keeping score at the courts and marking competitors

### Keep courts in sync

If you have multiple shiai-jo and run on printed brackets, share each competition's workbook online so every table works from the same document:

1. Download the blank template (.xlsx) from the competition's page, upload it to Google Drive and open it with Google Sheets. The workbook's formulas work in Google Sheets as they do in Excel.
2. Share the sheet with the person at each table, with permission to edit.
3. At each table, open the sheet on any device with a browser or the Google Sheets app. Type that court's results into its own matches: the points in the score cells, and an **X** in the centre column for a tie.

## Next steps

For the complete organiser workflow, including pools, seeding, and competition settings, refer to [Run a tournament](../organisers/run-tournament.md). Before the event, take a backup of the whole tournament: refer to [Backup and restore](../organisers/backup-and-restore.md).
