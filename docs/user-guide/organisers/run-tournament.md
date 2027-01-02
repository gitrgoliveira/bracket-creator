# Run a tournament on the day

This page is the operational hub for tournament day: start the tournament app, manage competitions, score matches, and export results. If you have not set up your tournament data yet, follow the quickstart at [First tournament](../start-here/first-tournament.md) before continuing here.

## Start the server

Run the following command from your terminal:

```bash
bracket-creator mobile-app --folder ./tournament-data
```

Then open `http://localhost:8080` in a browser. The server binds to `localhost` by default, so other devices cannot reach it yet. To let helpers on the same network connect, start the server with `--bind 0.0.0.0` (or a specific LAN interface). Then share your machine's LAN address, for example, `http://192.168.1.10:8080`.

The following flags and environment variables control the server:

| Flag | Short | Env var | Default | Description |
|---|---|---|---|---|
| `--folder` | `-f` | `TOURNAMENT_DATA_DIR` | `.` | Path to the data folder |
| `--port` | `-p` | `PORT` | `8080` | HTTP port to listen on |
| `--bind` | `-b` | `BIND_ADDRESS` | `localhost` | Network address to bind |

An explicit flag always takes precedence over the matching environment variable.

The `make` targets let you launch quickly without typing flags:

```bash
make run-mobile                            # Default port 8080, ./tournament-data folder
PORT=8082 make run-mobile                  # Different port
TOURNAMENT_DATA_DIR=/path make run-mobile  # Different data folder
```

Two environment variables tune the API rate limiter for large events:

| Env var | Default | Description |
|---|---|---|
| `API_RATE_LIMIT` | `5000` | Sustained requests per second |
| `API_RATE_LIMIT_BURST` | `10000` | Peak burst size |

!!! tip
    For events with hundreds of simultaneous spectators, consider raising both rate-limit values before the tournament starts.

A built-in limit also applies to each visitor's address. When the app runs behind a reverse proxy or load balancer, set `TRUSTED_PROXIES` to the address range the proxy connects from, or every visitor counts as the proxy's one address. Refer to [Behind a proxy or load balancer](../commands/mobile-app.md#behind-a-proxy-or-load-balancer).

## Create the tournament

The first visit to a server that holds no tournament opens **Welcome to Bracket Creator**, the form that creates it. It has the same fields, in the same order, as **Edit details**, which shows them again later.

What other devices see while no tournament exists:

- A public page takes you to the form on its own. Once the tournament is created on another device, that page goes back to the public page it opened. Anything typed in the form on that device and not yet created is lost.
- A court display keeps showing its own empty board.
- With the desktop app, only the computer running Bracket Creator gets the form. Every other device shows **The tournament is not open yet** and loads the tournament by itself once it exists.
- With the `mobile-app` command, any device that can reach the address may create the tournament, unless the server was started with a locked password.

Create the tournament yourself before you share the address.

On this form and on **Edit details**, a red asterisk marks each field you must fill in, and the others can stay blank. The main fields come first, and a tournament needs all of them:

- **Tournament name**.
- **Start date (Day 1)** and **Duration in days**.
- **Number of shiaijo (courts)**, from 1 to 16. Refer to [Assigning shiai-jo](#assigning-shiai-jo) for how competitions share them.
- **Tournament type**: **Officiated** or **Self-run**. It has no asterisk, because one of the two is always chosen: **Officiated** when the form opens. It cannot be changed after the tournament is created. Refer to [Operating modes](operating-modes.md).
- **Admin password**, the last of the main fields. When the server was started with a locked password (`--lock-password`), type the password it was started with. Refer to [Operating modes](operating-modes.md#security-notes).

Under the heading **Optional**, four closed sections hold the rest. There, an asterisk marks only what adding a sponsor or uploading a logo needs. Leave those fields empty if you are doing neither. Open any section now, or leave them all for **Edit details** later:

- **Public information**: the Public URL, venue name, venue address and map link, opening and closing times, website link, awards, notes and contacts. The new form does not warn when the Public URL only works on the local network; **Edit details** and the screens you print from (**Posters**, **Export PDFs** and **Export & print**) do.
- **Competitor names visibility**: what the public pages show for a new competition. It is offered for an officiated tournament only, and the section disappears when you choose **Self-run**. The choice is the starting choice for every competition you add. Refer to [Hide competitor names from the public](hide-competitor-names.md).
- **Branding**: the browser tab title, the accent colours, the tournament logo and **Show the logo on the lobby display**.
- **Sponsors**: logos for the public viewer page and the QR-code posters, up to 6, PNG or JPEG up to 1 MB each.

![The new tournament form: the main fields, then the heading Optional over four closed sections, and Create tournament.](../../screenshots/new-tournament-closed.png)

Select **Create tournament** to make it. The app signs you in with the password you typed and opens the dashboard.

![The new tournament form with every optional section open, a logo and a sponsor chosen, and a Public URL typed.](../../screenshots/new-tournament-open.png)

### What is kept

One press of **Create tournament** saves everything on the form, the logo and sponsors included. Nothing is saved before you press it, so you can fill in the sections in any order. A contact needs a value: a row with only a label is not saved.

A chosen logo shows as a row with its file name and size, and an added sponsor as a row with its picture and name. Each row says it is uploaded when you create the tournament, and has a **Remove** button. A picture needs a tournament to belong to, so the app makes the tournament first and uploads the pictures straight after: the logo, then the sponsors in the order shown.

A sponsor needs both a name and a logo. If you filled in both but did not press **Add sponsor**, **Create tournament** adds it for you. A name with no logo, or a logo with no name, is a mistake shown beside the logo field, and nothing is created until you fix or clear it.

### When something is wrong

A mistake in a field shows right under that field, which is marked in red and takes the cursor. A closed section that holds the mistake opens by itself. A web address (the Public URL, the map link, the website link or a sponsor's link) must start with `http://` or `https://`. The Public URL and a sponsor's link must also name a site, such as `https://kendo.example.org`.

![The new tournament form after Create tournament was pressed with the name left empty: the box is red and the sentence sits under it.](../../screenshots/new-tournament-field-error.png)

If the server does not answer, the form says "The server did not answer, so the tournament may not have been created. Check the connection, then press Create tournament again." Everything you typed and chose stays in the form.

Keep the same admin password when you press it again: if the first attempt did reach the server, the second one is taken as the same tournament only with the same password.

The server can also refuse the create, on the first press or a later one:

- If the form says "This server already has a tournament", note down what you typed, because the next step clears the form. Reload the page and sign in.
    - If the server did not answer an earlier press and the password you typed the first time you pressed **Create tournament** works, that attempt landed. Add your logo and sponsors again on **Edit details**.
    - If you pressed it once, or that password does not work, another device created the tournament first and none of what you typed was saved. Ask whoever created it for the admin password and enter your details on **Edit details**. The tournament type cannot be changed there.
- On a server started with a locked password, a wrong password shows "This is not the password this server was started with." under the password field. Type the one the server was started with.

### When an image does not save

The tournament is created even when a logo or sponsor does not upload. The dashboard then shows a notice under its heading, for example "Northgate Taikai 2026 was created, but 1 image was not saved". It lists each file with the reason, and says everything else you filled in was saved. The notice stays until you close it, reload the page, open the public viewer or sign out, and is not shown again after that. Note which images it names first. Then select **Open Edit details** to add the image again there, or close the notice. A sponsor that was not saved needs its name and link typed again as well as its logo.

![The dashboard notice after a sponsor logo did not upload: the tournament name, the file and the reason, and the Open Edit details button.](../../screenshots/create-images-not-saved.png)

## The admin console

Click **Admin** in the navigation bar and enter the admin password. The rules for who can access which features depend on your tournament's operating mode. Refer to [Operating modes](operating-modes.md) for the full access-control rules.

Some organiser actions are sent directly and are not held for later:

- Uploading files.
- Adding a walk-up competitor.
- Editing a participant or a seed.
- Saving a competition's settings.
- Changing the admin password.
- Deleting a competition, which asks you to type the admin password to confirm.
- Generating, publishing, hiding or discarding a draw.
- Starting or completing a competition.

If the connection is down when you tap one of these, the app says "No answer: the connection dropped. The change may or may not have been saved. Check, then try again if it is missing." Once the connection is back, check the participant list, seed or settings you changed. Repeat the action only if the change is missing.

These changes are held on the device instead, and sent when the connection returns:

- Scores.
- Lineups.
- Check-in.
- Announcements and court calls.
- Tournament settings.
- Fighting-spirit awards.

A password change waits for tournament settings saves still held on this device. **Change the password now** asks you to confirm first.

### When the venue link drops

The console keeps a copy of the tournament on the tablet. Each time it reads the tournament from the server, it saves what it read with the time: the competitions, each competition's details and each shiai-jo's matches. It saves the competition calendar too, each time you open it. The copy lives in that browser's own storage, so only a tablet that has opened the console has one. It is removed when you sign out.

If the console loads but the server does not answer the reads that follow, it opens every screen from the copy instead of an empty page, and it never shows the copy as current:

- The top bar reads "Offline, as of 13:52", with the time the copy was last known to be current, in the tablet's own clock.
- A strip reads "Offline. Showing this tablet's copy from 13:52. Results you record are kept here and sent when the link is back." Tap **Retry now** on it to try at once.
- Scores and the other changes in the held list above are kept on the tablet and sent in the order you made them when the link returns.
- The direct actions listed earlier are not held, and a screen that has to ask the server for something it does not hold cannot show it.
- The competition calendar opens from the last one this tablet read, with a line giving the time it was saved. It is for looking at only: competitions cannot be moved until the connection is back, and the calendar is read again as soon as it is. A tablet that never opened the calendar has none saved, and shows *Could not load the calendar.* instead.

When the link returns, the console asks the server only for what changed since the copy was saved, when the server still remembers it. The server remembers the last 200 changes, which is about a minute of busy scoring across several shiai-jo, and longer on a quiet floor. This covers a short drop. After a longer outage, or after the server was restarted, the console reads the whole tournament again, which takes a little longer on a weak link. While it catches up, the top bar reads "Connected, as of" with the time. A change to a competition you are not looking at marks that competition as out of date on the tablet. It is read when you open it, or in the background once the link has been quiet for about 10 seconds.

The page itself always comes from the server, so a tablet with no link at all cannot load the console again, and the copy cannot help it. Leave the console open on the tablet through a drop rather than reloading it. The copy helps when the page loads and the reads after it fail.

## Dashboard

The dashboard lists all competitions for the tournament. Each card shows the competition type, participant count, bracket format, and current status. Click a card to manage that competition.

![Admin dashboard](../../screenshots/mobile-dashboard.png)

## Backup and restore

Click **Backup and restore** on the dashboard to save or restore tournament data. Take a backup at these times:

- Before the event starts.
- After each round finishes.
- Before a risky correction.

You can download an archive of the entire tournament or an individual competition. You can also review restore plans before applying changes, and undo a restore if needed. The server also takes daily backup copies automatically when data changes.

Refer to [Backup and restore](backup-and-restore.md) for the complete guide on taking archives, making restore choices, and managing safety copies.

## Tournament details and the public info page

Open **Edit details** from the dashboard to change anything you set when you [created the tournament](#create-the-tournament), except the tournament type. It is the same form, with the same fields in the same order, and every section is open.

The **Tournament details** card holds the main fields: **Tournament name**, **Start date (Day 1)** and **Duration in days**, **Number of shiaijo (courts)**, the **Tournament type** (shown, and fixed once the tournament exists) and **Admin password**, always the last of them. Leave the password blank to keep the current one, or type a new one to change it. When the server was started with a locked password, the password field says so and has no box.

![Edit details: the Tournament details card, then the heading Optional over Public information, Competitor names visibility, Branding and Sponsors, all open.](../../screenshots/edit-details-open.png)

Under the heading **Optional**, four sections follow. Each header closes its section, and a closed one keeps what you typed in it.

- **Public information**, which attendees see on the public pages:
    - The Public URL, described below
    - **Venue name**, the name of the hall or building. It shows with the date under the tournament name, and in the preview of a shared link
    - **Venue address**, the street address, and a map link. They show on the public home page, so people can find the hall
    - Opening and closing times
    - A website link and an awards note
    - Free-text info notes (rules, transportation, access details)
    - Contact entries
- In an officiated tournament, **Competitor names visibility**: what the public sees for a competitor's name, and the starting choice for new competitions. It is optional, since each competition has its own setting. Saving a new choice also sets every competition except a Swiss one. You first confirm the list of competitions it will change. Refer to [Hide competitor names from the public](hide-competitor-names.md).
- **Branding** and **Sponsors**. Refer to [Branding and sponsors](#branding-and-sponsors).

When you press **Save changes**, a mistake in a field shows right under that field, and the page opens the section that holds it. A Public URL, map link or website link that does not start with `http://` or `https://` is one such mistake. A problem with a logo or sponsor upload shows in a short message instead.

A logo you chose but did not upload, or a sponsor you filled in but did not add, is not taken by **Save changes**. The first press stops beside that logo or sponsor with a sentence such as "Press Add sponsor to save Second Sponsor, or press Save changes again to leave it out." Press its own button to keep it, or press **Save changes** again to leave it out. Until then the form counts it as an unsaved change, so **Cancel** asks before throwing it away.

Set the **Public URL** field to the externally reachable address of your app (for example, `https://my-tournament.example.com`). Setting this field has two effects: it enables QR codes on competitor tags, and every share link and poster uses it. Left blank, share links use the address the page is open at, and printed tags carry no QR code.

A Public URL that only works on the network this computer is on now gets a warning under the field as you type. That covers `localhost`, a home or venue network address like `192.168.1.20`, and any address with a port number. The warning names the address, for example "`http://192.168.1.40:8080` only works on the network this computer is on now. QR codes printed with it stop working if the computer moves to another network, such as the venue's." For a `localhost` address, it says "`http://localhost:8080` only opens on this computer. No phone can open QR codes printed with it." It is advice only: you can still save the address and print with it. When **Public information** is closed, it opens by itself to show the warning. Under it, the form lists any printouts made with another address (refer to [Printouts made with another address](#printouts-made-with-another-address)).

When this computer has moved to another network, the form helps you set the new address:

- A line under the field reads "This computer is now at `<address>`." with a **Use this computer's address** button. When the computer holds several addresses, there is one line and one button per address, each button reading **Use** and the address.
- The button puts that address in the field. Once the field holds that address, the button gives way to the hint "Filled in. Save changes to use it."
- Opening **Edit details** moves the cursor to the Public URL field, under **Public information**. So does an **Edit details** button on an address warning or on the **Printed with another address** list.
- While the typed address is not one of the addresses listed, the local-address warning is hidden, because the line above it already says what to do. A `localhost` address is the exception: no phone can open it, so its warning stays.

You can also type an IP address with a port number, or a home or venue network address, that this computer does not hold, even when it has not moved. This needs the computer to have a current address of its own: with none, the line does not show and the local-address warning stays. Then the line reads "This computer is not at `<typed address>`; it is at `<address>`." and says that QR codes printed with the typed address only open if that address reaches this server. It has the same **Use this computer's address** button. Once the field holds an address the computer does hold, the line goes away, so the "Filled in" hint does not appear. The local-address warning is hidden while that line shows, as above.

<figure class="bc-fig" markdown="span">
  ![The Public URL field on Edit details holding http://192.168.1.40:8080, with the warning under it that http://192.168.1.40:8080 only works on the network this computer is on now.](../../screenshots/qr-edit-details-local.png)
  <figcaption>A local Public URL: the warning shows under the field as you type.</figcaption>
</figure>

--8<-- "qr-address-warning.md"

Save closes the form at once. If the details were saved on another device after you opened them, the save is refused when it reaches the server. What you see then depends on whether you opened the form again:

- If you did not, an alert says "Tournament settings were not saved: they were changed on another device. Open them and save again." The app then shows the current details.
- If you have opened **Edit details** again by then, the form says "Not saved: the tournament details changed somewhere else after you opened this page (another screen or device). Reload to see the current details, then make your change again." It keeps what you typed, and **Reload** shows the current details.

Lowering the number of shiai-jo is refused while an unfinished competition still uses one you would remove. The alert names the competition. To go ahead, take that shiai-jo out of the competition's **Assigned shiaijo (courts)** first. That field locks once the draw is generated, so discard the draw to change it. A started competition keeps the field locked for good. The refusal lifts once that competition finishes. If a bout still to be fought was moved onto that shiai-jo, move it to another one first.

!!! note
    For guidance on making the app reachable over the internet, refer to [Hosting](../install/hosting.md).

## Branding and sponsors

**Branding** and **Sponsors** are the last two sections of the same form, on **Edit details** and on the new tournament form. You can leave both empty, and the default kendo theme then applies. To add a sponsor, fill in its name and logo, the two fields marked with a red asterisk.

- **Browser tab / window title**: the text shown in the browser tab and title bar on all pages. Blank shows "Bracket Creator Mobile".
- **Logo**: upload an image file shown on the viewer and the admin screens. It must be a PNG or JPEG of at most 1 MB, and a square image is recommended. Tick **Show the logo on the lobby display** under it to show the logo on the lobby display too. Removing the logo keeps that setting, so the logo returns to the lobby once you upload another. On **Edit details** the file picker has a red asterisk, because **Upload logo** (**Replace logo** once one is there) needs a file. The tournament itself needs no logo.
- **Accent colours**: set a primary accent colour and, if you want one, a soft background tint. The viewer and display screens adopt them across the whole site. Leave the tint alone and it is derived from the primary. One colour choice then re-tints every surface, including the running-match rings and focus halos.
- **Sponsors**: up to 6, each with a name, a logo (PNG or JPEG of at most 1 MB, a wide image is best) and an optional link that opens in a new tab. On screen they appear as a small strip on the public viewer page only, and they print along the foot of the QR-code posters. Sponsor images do not appear on the TV lobby boards or scoring displays.

On **Edit details**, **Save changes** saves the details, the admin password, the public information, the competitor names, the browser tab title, the accent colours and the **Show the logo on the lobby display** tick. The logo and sponsors save on their own buttons, as you upload them. On the new tournament form nothing is uploaded until **Create tournament**, as [What is kept](#what-is-kept) describes.

## QR-code posters

Click **Posters** on the dashboard to print a poster for the viewer home and one for each shiai-jo, each with a QR code that opens the right page on a spectator's phone. Refer to [Print QR-code posters](posters.md) for the choices, saving and printing. The codes open the **Public URL** set above. When it is not set and the page is open at an address phones may not reach, such as `localhost`, the poster page warns you.

## Printed QR codes and the network

Posters and competitor tags carry QR codes that open the tournament's **Public URL**. A code on paper cannot change, so the screens you print from tell you which address the codes will open, let you test it with a phone, and warn you when the address has changed since you printed. Every one of these is a warning: nothing stops you printing.

### The address the codes open

On **Posters**, in **Export PDFs** and on a competition's **Export & print** tab, a line names the address the printed codes will open: "QR codes on these tags open `https://taikai.example.org`. That address must still reach this server during the tournament." On **Posters** it says posters. The line shows only when the printout will carry QR codes. In **Export PDFs**, the **All** and **Tags** rows also say which address their codes open, or **Without QR codes**.

When the Public URL only works on the network this computer is on now, **Posters**, **Export PDFs** and the **Export & print** tab show the same amber warning as **Edit details**. It names the address, and for a `localhost` address it says no phone can open codes printed with it. The warning has an **Edit details** button that takes you to the field. Where it shows, and what it says, depends on the state:

- **Export PDFs** and the **Export & print** tab show it only when the tags will carry QR codes.
- In **Export PDFs**, when the **Printed with another address** list also shows, the warning sits inside that list's box.
- While the moved-network banner shows, these screens show the banner instead of the warning.
- After you press **This address is right**, the warning says the address is a local one that you said reaches this server, so codes printed with it work only while that stays true.
- After a phone test passes for an address this computer has left, the warning says a phone test reached this server with it, with the same caution.

### Test with your phone

Under the address line, **Test with your phone** shows a QR code made for the test, with a badge that reads **Not tested on this network** or **Tested on this network**. Scan the code with a phone on the network attendees will use: the venue Wi-Fi for a server in the hall, or mobile data for an address on the internet. A phone that reaches the address opens the public viewer page. The phone shows nothing else, so read the result on the computer: the badge turns to **Tested on this network** without a reload, and the line under it says when, for example "A phone opened this address from this network at 18:42."

<figure class="bc-fig" markdown="span">
  ![The address line and the phone test on the Posters page: the posters open http://192.168.1.40:8080, a test QR code beside the heading Test with your phone, the badge Tested on this network, the time a phone opened the address, and the New code button.](../../screenshots/qr-posters-phone-test.png)
  <figcaption>A passed phone test: the badge reads Tested on this network.</figcaption>
</figure>

- Only the first scan of a code counts, within 10 minutes. After that the line says "This code has expired." Click **New code** for another.
- If the phone opens nothing, the address does not work from that network. Fix the Public URL before you print.
- Restarting the app forgets every test code. A page left open across a restart still shows its old code, and a phone that scans it opens the public viewer page but the badge stays **Not tested on this network**. Click **New code** and scan that one.
- The badge goes back to **Not tested on this network** when the Public URL changes or this computer's network address changes.
- An address too long for a QR code gets no test code. The line says "This address is too long to put in a QR code. Shorten the Public URL in Edit details."

### When this computer moves to another network

When the Public URL's host is an IP address that this computer no longer has, the dashboard, **Posters**, **Export PDFs** and the **Export & print** tab show a banner. It says "This computer has moved to another network.", names the old address and the new one, and ends "QR codes and links with the old address won't open. Update the Public URL, then reprint and share the links again." When this computer has no network address at all (for example Wi-Fi is off), the banner keeps its title and its buttons. Only the sentence that names the new address changes: it reads "The Public URL points at `<old address>`, but this computer has no network address right now." The closing sentence stays the same. A Public URL with a name, such as `https://kendo.example.org`, is never judged this way, and neither is a blank one.

<figure class="bc-fig" markdown="span">
  ![The banner on the dashboard: this computer has moved to another network, the Public URL points at http://192.168.1.40:8080 but this computer is now at http://10.0.0.23:8080, with the buttons Edit details, Test with your phone and This address is right.](../../screenshots/qr-dashboard-moved.png)
  <figcaption>The banner names the old address and the address this computer has now.</figcaption>
</figure>

The banner has three buttons:

- **Edit details** opens the tournament details, where you set the new Public URL.
- **Test with your phone** goes to the phone test on the screen you are on. A screen with no test of its own opens the test in a dialog instead: the dashboard always, and the **Export & print** tab when **Print QR codes on the tags** is unticked or no tags can carry codes. **Export PDFs** shows the test under the banner in those two cases. A passed test hides the banner.
- **This address is right** hides the banner without a test. Use it when the address belongs to something in front of this computer, such as a router or a Docker host that passes it on. It does not mark the address as tested.

Once hidden, the banner comes back when the Public URL or this computer's address changes.

### Printouts made with another address

The app remembers each printout that carried QR codes, with the address its codes open and the day it was made:

- Posters printed with **Print this poster** or **Print all posters**, or with the browser's own print command on the Posters page.
- The workbook from **Download blank template (.xlsx)** on the **Export & print** tab.
- **Tags** and **All** from **Export PDFs**.
- Tags from the [`print`](../commands/print.md) command with `--tournament-data`.

Nothing is recorded for a printout with no QR code on it. The records are kept with the tournament, so they travel in whole-tournament backups. A backup of a single competition carries none.

When a printout's address differs from the one the same printout would carry now, **Edit details**, **Posters**, **Export PDFs** and the **Export & print** tab list it under **Printed with another address**. While the moved-network banner shows, **Posters**, **Export PDFs** and the **Export & print** tab show the banner in place of both this list and the local-address warning. The banner does not depend on anything having been printed.

<figure class="bc-fig" markdown="span">
  ![The list Printed with another address: The posters and the tags for Men's Individual were printed on 3 Dec with http://192.168.1.40:8080, reprint them, with the button I have reprinted them.](../../screenshots/qr-reprint-list.png)
  <figcaption>Each line names what was printed, the day and the old address.</figcaption>
</figure>

Reprint what the list names, then click **I have reprinted them** to clear it. Clearing the list cannot be undone, so press it only once the new ones are printed. Printing again with the new address does not clear the list by itself, because the old paper may still be on the walls.

- On **Edit details** the list compares with the Public URL as you type it. It offers **I have reprinted them** only when the typed address is the saved one and this computer has not moved. Otherwise it says "Save the new Public URL first. Then you can mark these as reprinted." When the field holds a local address this computer does not hold, and the computer's own address is offered above it, the line says "Use this computer's address above and save. Then you can mark these as reprinted." While this computer has moved to another network and the field still holds the saved address, it tells you to use the computer's new address and save, or to press **This address is right** on the dashboard. Either way, the button comes back.
- While the Public URL is blank, no posters are listed for reprinting, whatever address they were printed with, because until then each device would compare them with its own address. They are listed again once a Public URL is set. Tags are still listed.

The page can only warn you when it can check. If the app cannot read the tournament or this computer's addresses, the screens show no banner and no list, which is not an all-clear. A workbook or **Export PDFs** printout whose record cannot be saved is written to the server log only. A poster printout whose record cannot be saved is not shown anywhere. Neither is ever listed for reprinting. Reprint after any change of address when in doubt.

## Announcements

Click **Announce** from the dashboard to broadcast a short message to every viewer. Choose a duration of 5, 10, 15, or 30 minutes; the message clears itself automatically when the time expires. It appears as an overlay on the viewer and display screens. Spectators who allow browser notifications can receive it in the background.

While any competition hides competitor names, the announcement box carries a short warning. What you type is shown to everyone exactly as typed, and the app does not check it for names. The awards note in the tournament details carries the same warning. Refer to [Hide competitor names from the public](hide-competitor-names.md).

Posting the same text again while it is still showing replaces the banner rather than adding a second one. Viewers see one message, and its time starts again from the full duration.

A court call, made with **Call to court** on the court console, is announced the same way. It disappears once the match starts, or is closed with a decision such as a fusensho, from any device. That depends on the court console that made the call:

- If that console is still open, the call disappears, even if another console called the same match again meanwhile.
- If that console was closed or reloaded meanwhile, the call stays up until its five minutes run out.

An announcement, a court call, a dismissal (the × beside an active announcement) or **Clear all** made while the connection is down is held on the device. It is sent when the connection returns, so there is no need to click **Send announcement** or **Call to court** again. A held announcement or call follows these rules:

- It may be over by the time it arrives. The page that made it, if still open, then says "That announcement did not go out: its N minutes ran out before it reached the server." It says "court call" for a court call, whose time is always 5 minutes. You can send it again.
- A held call counts its time from the moment it was made.
- One with a little time left when it arrives shows for at least a minute so players can read it.
- A call you withdrew while it was still held is never shown.
- Calling the same match twice while offline still shows one banner.

## Registration desk

Open **Registration desk** from the dashboard to access the check-in surface for the welcome table. Check-in exists only for competitions with **Check-in tracking** turned on in their Settings. This desk is the one place to do it. It lists every competitor across those competitions, so a registration helper can mark participants present as they arrive. A competition with the setting off does not appear here. Its Ordering & seeding panel carries no check-in controls either. A self-run tournament has no check-in, so the dashboard offers no Registration desk there. Refer to the [Check-in workflow](#check-in-workflow).

## Set up a competition

A competition moves through three phases:

1. **Setup**: configure participants, seeding, and optional check-in.
2. **Draw preview** (`draw-ready`): review the generated pools, bracket, or first Swiss round. The roster is locked during this phase. The draw stays hidden from the public until you publish it or start the competition. Refer to [Keep the draw from the public until it is ready](#keep-the-draw-from-the-public-until-it-is-ready).
3. **Match play**: Pools + Knockout, League, and Swiss competitions all start in `pools` status. That is the shared name for the phase their matches run in, not a claim that each one has pools. Knockout-only competitions start in `knockout`.

![Competition setup overview](../../screenshots/mobile-participants.png)

### Changing a competition's settings

The **Settings** tab offers the same controls as the form you used to create the
competition, so anything you chose at creation you can revisit later. That
includes:

- **Competition type** (individual or team).
- **Format**.
- For **Pools + Knockout**, **Who fights whom** (refer to
  [Mixed](formats.md#mixed) for its two choices).

Three rules govern when a setting stops being editable:

- **Once the draw is generated**, the settings that shape the output lock.
  Discard the draw to change them, then generate it again.
- **Once the competition has started**, the format and the competition type are
  fixed for good. Both decide how matches are generated and scored. Results
  already exist by then, so neither can be changed after the fact. The settings
  that shaped the draw stay locked too: **Who fights whom**, **Pool size is a**,
  **Players per pool**, **Winners per pool**, **Knockout qualifiers**,
  **Team size** and **Assigned shiaijo (courts)**. The pools being fought were
  drawn with them, and changing **Winners per pool** mid-pools would change who
  goes through. These settings stay locked after the competition finishes,
  because its results and exports come from that draw. The competition's
  shiai-jo stay as drawn. To run a bout on another one, move the bout
  ([Moving matches between shiai-jo](#moving-matches-between-shiai-jo)).
- **Once participants are loaded**, the competition type locks separately and
  earlier than everything else. Individual and team rosters are not
  interchangeable. To switch, clear the paste box in the **Participant list**
  panel and click **Apply changes**, as described in
  [Adding participants](#adding-participants).

Changing the format clears the settings that only apply to the format you left
behind. Switching a **Pools + Knockout** competition to a **League**, for
example, drops **Players per pool**, **Winners per pool**, and **Knockout
qualifiers**, because a league has no pool phase to size.

Nothing is cleared while you are still deciding. When you pick a different
format, a note appears under the control. It lists each setting the save will
clear, with its current value, so you can see the cost before you commit.
Switching back to the original format keeps them.

In an officiated tournament, the **Settings** tab also holds **Competitor names on public pages**, with **Links stop working at**. For the choices that have one, it also holds the **Competition link** to copy or print as a QR code. A Swiss competition does not offer it. Refer to [Hide competitor names from the public](hide-competitor-names.md).

A new competition always has a start time: the **Add competition** form fills one in (refer to [Sharing a shiai-jo between competitions](#sharing-a-shiai-jo-between-competitions)), and a start time cannot be left empty. A competition saved without one in an earlier version keeps none until you give it one.

On a drawn competition, a **Date** or **Start time** change moves its matches. Refer to [Moving a competition on the calendar](#moving-a-competition-on-the-calendar) for how it waits for time changes still held on this device.

### Assigning shiai-jo

The competition **Settings** page has an **Assigned shiaijo (courts)** field listing every shiai-jo in the venue. Pick the ones this competition runs on. The number you pick is how many of its matches can run at the same time.

Assign **1, 2, 4, 8 or 16 shiai-jo**. The knockout draw gives each shiai-jo its own block of the bracket, and the blocks merge in pairs. The count therefore has to halve cleanly all the way down. Being even is not enough on its own. Six blocks pair off into three, and three cannot pair off again, so 6 and 10 are refused just as 3, 5 and 7 are. When you pick a count the rule does not allow, the settings page names the counts to use instead. It always offers 1. A single shiai-jo is always allowed. How its bracket splits depends on how many each pool sends up:

- Where a competition sends two or more qualifiers up from each pool, its bracket splits into two half-blocks that act as partner shiai-jo. The draw then has the same shape as a two-shiai-jo one.
- Where each pool sends up a single competitor, nothing crosses between shiai-jo, and the bracket is left whole.

16 is the highest, and it is also the most shiai-jo a tournament can have. Every shiai-jo you can add is therefore one a competition could be given. Refer to [The knockout draw](knockout-draw.md#how-many-shiai-jo-a-competition-can-use) for the full explanation.

**This is a rule about each competition, never about your venue.** A hall with three shiai-jo is completely normal, and nothing asks you to change it. What it means is that each competition there runs on 1 or 2 of the three, not that the third stands idle. Run the seniors on 2 shiai-jo and the juniors on the remaining 1 at the same time, and all three are busy. A five shiai-jo hall works the same way. Run one competition on 4 and another on 1, or two competitions of 2 alongside a third on 1.

A competition also cannot end up with a count the rule does not allow by inheriting one. If you create a competition without choosing its shiai-jo, it starts from the venue's list. That inherited list is checked in exactly the same way. On a three shiai-jo venue you are therefore asked to pick 1 or 2 rather than being handed all three.

The rule applies only to the formats that produce a knockout bracket, which are **Knockout only** and **Pools + Knockout**. League and Swiss competitions have no bracket to merge. They can use any number of shiai-jo the tournament has.

#### If you assign more shiai-jo than the competition has pools

The draw never uses more shiai-jo than the competition has pools. A shiai-jo with no pool of its own would own an empty block of the bracket. When you assign more than that, nothing is refused and no warning is shown. The draw steps down to the largest allowed count that fits and is generated on that. A competition with seven pools assigned eight shiai-jo runs on four. The count you assign is therefore not always the count you get.

The step-down applies to the whole competition, not only to the knockout. The blocks are handed to the assigned shiai-jo in order. Assign A to H to a seven-pool competition, and it runs entirely on A, B, C and D. The pools split 2 / 2 / 2 / 1 across those four. Every knockout match from the first round to the final is on them as well. Open the Shiaijo operator view for E, F, G or H and it reads "No matches on this court".

So assign a count the competition can fill, and give the rest to another competition running alongside it. If you want eight shiai-jo busy, the competition needs at least eight pools.

#### If a competition already has a count the rule does not allow

You can meet this after an upgrade, because the rule is newer than the data folder. A competition set up on 3, 5 or 6 shiai-jo before the rule existed keeps that allocation on disk. So does one whose data folder was edited by hand.

Such a competition is not broken:

- It loads, and its matches and results are intact.
- It appears to spectators as usual.
- Its Settings page stays fully editable. Renaming it or changing anything else on that page still saves normally.

The page carries a standing warning naming the counts to use instead.

What you cannot do is draw or start it. **Generate draw** and **Start competition** are disabled with the reason shown. The app also refuses the same action from anywhere else. This lasts until you reassign its shiai-jo to 1, 2, 4, 8 or 16.

### Knockout qualifiers

A **Pools + Knockout** competition shows a **Knockout qualifiers** table under **Players per pool** and **Winners per pool**. It is on the Add competition form and in the competition's Settings. Its three rows are the three choices: **Standard**, **Oversized send +1** and **Fit the knockout**. Refer to [How many qualify from each pool](knockout-draw.md#how-many-qualify-from-each-pool) for what each one does, with worked examples.

Each row shows the pools the choice makes, who goes through, the byes, and the number of fights in all, so you can compare the three. Tap a row to pick it. Under the table is the knockout that the picked choice makes, drawn as a tree. Pool winners are blue, runners-up are orange, and third places are green. A dashed line is a bye.

![The Knockout qualifiers table for 22 people at a minimum of 3 players per pool and one winner per pool. Each row shows the pools, who goes through, the byes and the fights. Fit the knockout is picked, and the knockout it makes is drawn under the table.](../../screenshots/mobile-knockout-qualifiers.png)

The table and the tree come from the draw itself, made for the number of people named above the table:

- **On the Add competition form**: your [**Expected participants**](#expected-participants-and-the-estimate-on-a-new-competition). While that is empty, the form shows an example and says so.
- **In Settings**: the people entered. When the competition uses check-in and somebody has checked in, it is the people checked in. Until anyone is entered, it is your Expected participants, or an example while that is empty.

If that number changes before the draw, the table changes with it.

A choice that cannot be drawn is greyed out and says why. Where a change to the pool settings makes it work, a button makes that change. The usual reasons are:

- **Pool size is a** is set to **maximum**. **Oversized send +1** and **Fit the knockout** need a minimum. If a minimum makes pools of the same sizes, the form names it.
- There are too many **Winners per pool** for **Oversized send +1** and **Fit the knockout**, which take 1 or 2.
- The people make only one pool. A knockout needs at least two.

The numbers come from the server. Without a connection the form says so and shows none, and you can still pick a row. Once the draw is made, the choice is locked and the table is gone: the **Pools** and **Bracket** pages show the real draw.

### Adding participants

The participant setup view has two panels.

The **Participant list** panel (labelled **Team list** for team competitions) contains a line-numbered paste box. Paste newline-separated rows in one of these formats:

- Without display name: `Name, Dojo[, Dan grade]`
- With display name (zekken): `Name, Zekken display name, Dojo[, Dan grade]`

Click **Paste clipboard** to read a tab-separated selection from the clipboard and convert it automatically. Click **Apply changes** to save the list. The box clears once the list is saved. The box is for a new or replacement list, not a copy of the saved roster. Applying while a roster already exists asks you to confirm, because the new list replaces the current one. The new list is matched against the roster:

- A competitor or team matched to one already on the roster, by name and dojo, keeps their id and seed. For a team, their team members and lineups are kept too.
- Anyone not in the new list is removed. While the competition is still in setup, a removed team's members and lineups are deleted with it.

Applying the list gives every competitor a participant id. The id is not shown on the row. The **Overview** names any competitor still without one. Competitor numbers come later: every competition numbers its competitors when the draw is generated. A pooled competition is numbered pool by pool, and a knockout-only one down the bracket. Nothing is shown before that. Refer to [Competitor numbers](pool-draw.md#competitor-numbers). A competition saved by an earlier version of the app may have a list with no ids. Its **Overview** then shows a notice naming the competitors: apply the list once to assign them. The draw does not run until every competitor has an id.

Two more notices can appear on the **Overview** for the same reason, once a competition has drawn. The app tries to repair these automatically, behind the scenes, the next time it reads the competition's data. Saving the participant list again lets it try once more. It matches in two ways:

- It matches a pool member to a participant by name and dojo together. When the row records no dojo and only one competitor has that name, it matches by name alone.
- It matches a match side by name alone, because a match row only records a name.

A notice remains only for a row it could not match this way:

- A notice naming pool members with no id. The app could not match that member to a participant on the current roster (for example, the roster changed after the draw was made). That competitor shows no competitor number. Regenerate the draw, while it is still draw-ready, to fix it.
- A notice naming pool matches with no id on a side or a winner. The app could not match that side automatically, most often because two competitors share the same name. That match is not counted in the standings. Re-entering the result assigns a missing winner id. Regenerating the draw, while it is still draw-ready, restores a missing side id.

Both notices are advisory, not blocking: the competition keeps running, and nothing you have already recorded is lost.

![Participant setup panels](../../screenshots/mobile-participant-setup.png)

The **Ordering & seeding** panel shows the working roster, one competitor per row. Each row shows the competitor number once a draw exists, the name and the dojo. Before the draw the rows are in roster order, which you can change. Once the draw has numbered the competitors, the rows are listed in number order. Anyone the draw left out comes at the end. From here you can:

- Drag rows to assign seeds, or type a rank number directly.
- Click **Shuffle unseeded** to randomise unranked positions. The app records that the list was shuffled. Until it has been, the competition's **Export & print** tab warns that the draw will follow the order the names were entered in. Refer to [Export and print](#export-and-print).
- Click **Import seeds (CSV)** to load a seed file, or **Clear seeds** to remove all ranks.

The order you rank the seeds in is used, not just the set of seeded competitors. Seeds 1 and 3 land in one half of the knockout draw, and seeds 2 and 4 land in the other, each in its own quarter. A seeded pool's winner is first in line for any bye in its shiai-jo's block. Fewer than four seeds, including none at all, is a normal configuration. Refer to [Seeding in the knockout draw](knockout-draw.md#seeding).

Ranks must run from 1 with none missing. You can enter them in any order, and each is saved as you type it, so a partly-entered seeding is expected. While it has a hole in it, the panel names the ranks still to set. The **Generate draw** and **Start competition** buttons are disabled meanwhile. Fill in the missing ranks, or click **Clear seeds** to start again.

#### Editing a single competitor

Click the pencil icon on any row to open the edit modal for that competitor. You can change the name, dojo, dan grade, and display name during setup and while the draw is pending. A change made after the draw is generated is carried into the draw (pools and bracket) for you. Once the competition has started the pencil is no longer shown.

### Check-in workflow

Enable **Check-in tracking** in **Settings** for the competition. Competitors are checked in at the [Registration desk](#registration-desk), which works across every competition. The Ordering & seeding panel carries no check-in controls. Self-run mode has no check-in: the setting is not offered and the draw includes every participant on the roster ([operating modes](operating-modes.md)).

The check-in rule is opt-in. When you click **Generate draw**:

- If at least one participant is checked in, only checked-in participants join the draw. Unchecked participants are excluded, and their seeds are dropped.
- If nobody is checked in, everyone is included.

#### Checking in while the connection is down

The desk keeps working when the venue connection drops. A tap on a competitor, or on **Check in all**, shows on the row at once and is held on the device. It is sent in the order you tapped when the connection returns. The bar at the top of every admin page counts what is still held, as it does for scores.

Two desks can check in the same competitor. If one desk checked someone in and another desk then took the check-in back, the later tap wins. The desk that made the losing tap sees one of two things:

- If its tap reaches the server after the later one, that desk is told in one line, for example "Aiko Tanaka was changed on another desk: now not checked in." Its row shows the result that stands.
- Otherwise its row updates.

**Generate draw** waits for check-ins this device still holds, so the draw is made from the roster this device shows. Check-ins still held on a separate desk device are not counted. Check that the desk shows nothing held first. While any are held, the screen reads, for example, "Waiting for 3 check-ins to be sent. The draw is made once they arrive." The draw is made on its own when the last one arrives. Two buttons are offered meanwhile:

- **Cancel** leaves the competition in setup.
- **Generate now anyway** makes the draw at once. Its confirmation says that the competitors whose check-ins have not arrived are left out of the draw. When the server holds no check-in for the competition, it says instead: "The server holds no check-in for this competition, so a draw made now includes every competitor."

The same wait applies to **Start competition** on a competition that is still in setup, and to **Start all** on the dashboard. On both, the button reads **Start now anyway**. If the connection stays down, reconnect, or choose **Generate now anyway**. An item the server keeps refusing is named on the waiting screen with **Discard**.

### Draw preview

Click **Generate draw** to produce the bracket. The competition enters `draw-ready` status and shows an interactive preview:

- **Pools + Knockout** competitions show pool assignments.
- Knockout competitions show the bracket tree.
- Swiss competitions show round 1.

If a seeding rule could not be honoured, a banner above the preview reads **Seeding: the draw could not honour every rule** and lists what gave way. The draw still stands. Refer to [Seeding](knockout-draw.md#seeding) for which rule gives way first.

You can still toggle individual check-in status during `draw-ready`, but roster edits (add, remove, reorder) are locked.

When the preview looks correct, click **Start competition** to move to match play. To make roster changes instead, click **Discard draw** to delete the draft and return to setup.

A draw-ready competition is already listed on the shiai-jo operator views, since its matches exist. Scoring one of those matches starts the competition on the spot, exactly as **Start competition** would. A court that begins play never has to wait for the desk. Because that first result fixes the draw, the app asks first. Refer to [Before the first result](#before-the-first-result).

#### Keep the draw from the public until it is ready

A new draw starts hidden from the public. Spectators, court displays and the stream overlay see the competition as if it were still in setup: its name, its competitors and the line **Draw being prepared**, but no pools, bracket, matches or competitor numbers. Your own screens show the draw as usual, and so does the court console. Refer to [Follow the tournament](../spectators/following.md#when-the-draw-is-being-prepared) for what spectators see.

The preview header holds three buttons, in this order: **Discard draw**, **Publish draw** and **Start competition**. Beside the **Draw ready** badge next to the competition's name, a crossed-out eye and "Hidden from the public", or an open eye and "Public", say at a glance who can see the draw. A line below the buttons says it in full, and ends with **Open the public page**, which opens the competition's public page in a new tab so you can check what spectators see before and after you publish.

![The draw preview header of a hidden draw: Discard draw, Publish draw and Start competition, with "Hidden from the public" beside the badge and in the line below them.](../../screenshots/draw-hidden-header.png)

![The same header once the draw is published: Discard draw, Unpublish and Start competition, with "Public" beside the badge and the line "Published" below them.](../../screenshots/draw-published-header.png)

The line below the buttons reads:

- While it is hidden: "Hidden from the public. Publish draw or Start competition makes it public."
- Once it is published: "Published. The public can see this draw. Changes you make show on public pages at once."

The dashboard card of a draw-ready competition shows the same thing at a glance: a crossed-out eye and "Hidden from the public", or an open eye and "Public". Under **Start competition**, the card has its own **Publish draw** (**Unpublish** once public), which works as the header's does, so you can publish several draws from the dashboard without opening each competition.

![A dashboard card of a draw-ready competition with a crossed-out eye and the words Hidden from the public, Start competition, and Publish draw under it.](../../screenshots/draw-hidden-card.png)

- **Publish draw** shows the draw on the public pages at once, without waiting for the start. It asks nothing first. Once published, the button reads **Unpublish**.
- **Unpublish** hides the draw again, for example when you published it by mistake or spotted an error after publishing. The app says "Hidden again. Anyone who looked still has what they saw.": a spectator who already read the draw, took a screenshot or printed it keeps that copy, so tell people when a published draw changes.
- **Start competition** makes the draw public whether or not you published it. On a hidden draw it asks first, under the title "Start <name>?": "The draw for "<name>" is still hidden from the public. Starting the competition makes it public at once." Choose **Start competition** to go ahead, or **Cancel**. **Start** on the dashboard card asks the same, and **Start all** starts every competition in setup and every competition whose draw is already made, and before you confirm it names the hidden draws it would make visible: "Starting makes these draws visible to the public: <names>."
- **Discard draw** asks first, under the title "Discard the draw for <name>?". On a published draw it warns you that the public has already seen it, and that the new draw you generate starts hidden again. On a hidden draw it asks only whether to remove the pools and bracket so you can edit participants and settings.

Scoring a match of a draw-ready competition starts it, so that also makes its draw public. A court operator who taps **Call to court** for a match of a hidden draw is asked first: "The draw for <competition> is still hidden from the public. Calling this match shows its competitors on the public screens." **Call anyway** makes the call, and **Cancel** (or Escape) leaves the match uncalled. Publish the draw first if you do not want the call to be the first thing spectators see.

A self-run tournament has no **Publish draw** button: its draw is public as soon as it is made, because the competitors run their matches from the public pages.

A published draw also puts its competition on the calendar spectators see. To share the plan of the day before you make any draw, use **Publish calendar**. Refer to [Show the calendar to spectators](#show-the-calendar-to-spectators).

<!-- The build rewrites a raw-HTML src as relative to THIS Markdown file
     (docs/user-guide/organisers/run-tournament.md), the same as a Markdown
     image path: two levels up to docs/, not three. -->
<figure class="bc-fig">
  <video controls loop muted playsinline preload="metadata" width="900" height="580" aria-label="Generating the draw: the pools preview appears after clicking Generate draw.">
    <source src="../../screenshots/draw-generation.webm" type="video/webm">
  </video>
  <figcaption>Generating the draw. Press play to watch.</figcaption>
</figure>

### Review the draw

A **Pools + Knockout** or **Knockout only** competition whose draw is ready shows a **Draw review** card on its **Overview**, under the card that opens the preview. It shows when two competitors from the same dojo can first meet. If a pairing is wrong, you can swap two competitors there and then, without discarding the draw. The Draw review card takes the place of the Overview's status cards for these formats. League and Swiss competitions have no Draw review card; their Overview keeps a **Draw ready** card and a **To start** card instead.

Under its title, the card gives the facts in one line, counted from the pairs in its **Dojo separation** table, for example "12 pairs from 4 dojos. None share a pool; the earliest any can meet is the Quarterfinals (4 pairs)." When some pairs share a pool it says how many, and when no pair can meet before the final it says "They can meet only in the Final."

A second line says what that means for you: "No swap is needed." when no pair shares a pool and none can meet before the final, "No swap can do better." when the app finds no swap that helps, or how many swaps it suggests, for example "2 swaps would keep dojo-mates apart longer. They are under Change the draw."

![The Draw review card: the facts and the conclusion under the title, the Dojo separation table with each dojo named once over its pairs and the round where each pair can first meet, then Change the draw (optional) with the button to swap competitors on the preview tab.](../../screenshots/mobile-draw-review.png)

#### Dojo separation

The card's first section, **Dojo separation**, lists every pair of competitors from the same dojo, one row per pair. The pairs are grouped by dojo, with the dojo named once beside its pairs and a rule between two dojos; the dojo with the earliest meeting comes first. Each row names the two competitors (with their numbers) and where they **Can first meet**:

- **Share Pool C**: the two are in the same pool, so they fight each other there. These rows come first.
- A round name, such as **Quarterfinals** or **Final**: the earliest knockout match their paths can join. In a **Pools + Knockout** competition this counts every place their pools send up, so a pool's second qualifier counts too. When that is an earlier round than the one where the two pool winners would meet, a second line gives the later round, for example **Final if both win their pools**.

A dojo of three gives three rows, one for each pair. When no two competitors share a dojo, the section says "No two competitors share a dojo." The table is worked out from the draw every time you open it, so it always matches the draw as it stands. Refer to [The pool draw](pool-draw.md#review-the-draw) and [The knockout draw](knockout-draw.md#review-the-draw) for what the rows mean in each format.

#### Change the draw

The second section, **Change the draw (optional)**, is there for when a pairing is wrong. It is a separate step: you can read the summary and start without touching it.

To swap any two unseeded competitors yourself, click **Swap competitors on Pools** (for a **Knockout only** competition, **Swap competitors on the Bracket**). It opens the preview tab with the Swap competitors mode already on. Refer to [Swap competitors on the preview tabs](#swap-competitors-on-the-preview-tabs).

Below the button, the app suggests up to five swaps of two unseeded competitors that keep dojo-mates apart for longer, each with what it changes and a **Swap** button. The draw already keeps dojos apart, so there is often no suggestion, and the line under the card's title says so.

The app judges a swap one dojo at a time, by all of that dojo's pairs together. It takes where each pair can first meet, earliest first, before the swap and after it, and compares the two lists from the earliest meeting: the first difference decides whether that dojo is better or worse off. So two competitors of one dojo trading places changes nothing for that dojo, and a dojo whose earliest meeting moves later is better off even if one of its other pairs now meets a little earlier. A swap is suggested only when no dojo is worse off and at least one is better off. A swap that helps one dojo but leaves another worse off counts as worse.

#### If you swap them

Every swap, a suggestion or one tapped on a preview tab, opens **If you swap them** before anything changes. Its first line names the dojos by what the swap does to each: in amber, the dojos that would be worse off, for example "Dojo-mates from Hizen and Mumeishi could meet earlier." or "Dojo-mates from Fudo would share a pool."; otherwise what happens to each, for example "Dojo-mates from Kenyu could meet later. No change for Fudo.", or "No change for any dojo." Then it says:

- Where each competitor goes, named by the number they hold now, for example "K5 Ren Suzuki goes to Pool C, K8 Luca Conti to Pool B." In a **Knockout only** competition the place is the first-round match as the bracket prints it: "K1 Ren Suzuki goes to M3, K6 Luca Conti to M1."
- How each affected dojo's earliest meeting changes, naming the round and the match number the bracket shows, for example "Fudo (Ren Suzuki and Aiko Mori): could first meet in the Semifinals (M5), or the Final if both win their pools; now the Semifinals (M6) either way." A pair that moves to another match of the same depth meets no earlier and no later, and a dojo whose meetings are the ones it had reads "no change".
- Which tags to exchange. A competitor number belongs to the place in the draw, not to the person, so the competitor who moves into a place takes that place's number: "Numbers stay with the place: Ren Suzuki takes K8, Luca Conti takes K5. Swap their tags." If you have already handed out tags, swap the two competitors' tags.
- For a team competition, how many saved lineups move with their team, and any that are removed because the team's new place has no matching match.
- Who gains or loses a first-round bye.

Click **Swap them** to make the swap, or **Cancel** to leave the draw as it is. When a dojo would be worse off, the button reads **Swap anyway**, in amber, so the swap is a choice you make knowing it. Every other device showing the draw updates at once, and so do the public pages once the draw is public; while it is hidden from the public, the panel does not mention them.

What moves with a competitor: their name, dojo, check-in, any withdrawal, and, for a team, the lineups saved for single matches, which move to the match the team now plays in the same order. What stays with the place: the number, and every match's shiai-jo and time. Since no seed moves, the knockout is never rebuilt: a **Pools + Knockout** bracket stays as it is, and in a **Knockout only** bracket only the two competitors change places. A swap inside one pool is always allowed; it only changes the order of the pool's bouts.

If the draw changes on another device while the panel is open, the panel works the swap out again, so what it shows is always for the draw as it is now. If either of the two competitors was moved, or the draw was started or discarded, the swap is not made: the draw is read again and you pick the two competitors again.

If the connection drops before the swap is answered, the panel stays open and says "No answer: the connection dropped. The change may or may not have been saved. Check, then try again if it is missing." Click the button again: a swap that was already made is not made twice, and the app says "That swap was already made. The draw shows it now."

To undo a swap, swap the same two competitors again. The draw goes back to how it was, except that in a team competition the lineups the first swap removed are not brought back.

#### Swap competitors on the preview tabs

You can also swap straight from the draw. **Pools (preview)** of a **Pools + Knockout** competition, and **Bracket (preview)** of a **Knockout only** competition, have a **Swap competitors** button. A Pools + Knockout bracket has none, because its places are pool places, such as Pool A-1st, rather than competitors. The Draw review card's button opens the tab at its top, with the mode already on.

With the mode on, a banner says "Swap competitors: tap two unseeded competitors to swap them." While the mode is on, a tap picks a competitor instead of opening a score sheet. The banner stays at the top of the screen as you scroll. Every competitor you can tap has a dashed outline. A seeded competitor is grey, with a line such as "Seed 1, stays in place", and cannot be picked, because seeds keep their places in the draw.

Tap a competitor to pick them; tap them again, or **Cancel**, to put them back. Once one is picked, the banner names them, number first, and their place, for example "Swap K5 Ren Suzuki (Pool A) with…". Every other competitor is then marked by what swapping the two would do to dojo-mates, judged one dojo at a time as for the suggestions. Green, with a line such as "Better for Kenyu", keeps that dojo apart for longer and leaves no dojo worse off. Amber, with a line such as "Worse for Fudo, Hizen", leaves the dojos it names worse off. The dojos named are the ones the swap affects, which need not include the competitor's own. A plain dashed outline changes no dojo. The line under the pick says what the colours mean, and when only amber shows it says that no swap for that competitor helps. The marks are advice: any swap can still be checked.

Tap a second competitor and the same **If you swap them** panel opens. After a swap the mode stays on, so you can make another; **Done**, Escape, or leaving the tab turns it off.

#### Before the first result

Until the first result is recorded, the draw can still change. The first result fixes it: from then on competitors can no longer be swapped, and the draw can no longer be discarded. So before the app records the first result of a draw-ready competition (a start on a shiai-jo, a finished match or a decision), it asks whether to start the competition, for example "Start Men's Individual?", and names the match. If the draw is still hidden from the public, the question also says that starting makes it public at once. **Start the competition** goes ahead. **Not yet** sends nothing and leaves the match as it was; in a score editor of the admin console the app also says "Not recorded: the competition was not started." The question is asked on the shiai-jo operator view and in every score editor of the admin console. Once you have answered **Start the competition**, the app does not ask again for that competition, unless its draw is swapped, discarded or generated again first. Participants scoring their own matches on the public page in self-run mode are not asked.

Once the competition has started, the Draw review card, with its **Dojo separation** table and **Change the draw** section, and the **Swap competitors** buttons are no longer shown, and a swap sent from elsewhere is refused. A result sent from a device that loaded the match before a swap is refused too, rather than recorded against the wrong pairing: open the match again to see who is now on each side.

## Pools and bracket

The **Pools** tab shows standings for every pool. Ranks are computed automatically from match results. Operators do not edit them by hand, with one exception: chusen (drawing lots). It is the last-resort tie-break for a consequential pool tie that its tie-break bouts cannot settle. Refer to [Recording decisions](../court-operators/recording-decisions.md). When a daihyosen settles a tie that determines pool advancement, the winning side carries a **DH** badge in the standings.

Two or more competitors can be level on every ranking criterion. The app then schedules tie-break bouts between them if the best-placed of them finishes within the pool's qualifying places. This is because finishing place decides where a qualifier lands in the bracket. The qualifying places are:

- **Winners per pool**.
- The extra place an oversized pool sends under **Oversized send +1**.
- The extra place that **Fit the knockout** takes from some pools to fill the bracket. It is the second place, or the third with two **Winners per pool**.

A tie wholly below them gets no bout and shares its place.

Until the bouts are scored, the tied competitors share one place, shown as **=2nd** for a tie over second place. The pool's qualifiers are not yet seated in the bracket. Where the tie lies decides the advancing mark:

- A tie that runs across the advancing line leaves none of them with the advancing mark.
- A tie inside the advancing places, such as two competitors level for first, reads **=1st** and keeps it.

Once the bouts are scored, each takes their own place.

When the bouts do not settle it:

- In a team pool the bout is a daihyosen. If that round still leaves teams level, the pool waits for chusen.
- In an individual pool, each tied pair fights once. If that round goes in a circle, the pool waits. The Pools tab offers **Run another round** or **Draw lots instead**. Refer to [Individual competitors: another round, or lots](../court-operators/recording-decisions.md#individual-competitors-another-round-or-lots).
- A tie-break bout saved as a draw settles nothing: the pool stays tied and the knockout places it decides stay empty. The Pools tab names the bout and offers two buttons. **Fight it again** clears the draw and puts the bout back on its shiai-jo. **Open bout** lets you decide it by encho or hantei. A drawn daihyosen stops holding the pool once you record a chusen for its teams.
- A tie-break bout recorded as drawn because both sides withdrew earlier also offers lots for its place. Enter them, or fight the bout again. Refer to [A tie-breaker neither side can fight](../court-operators/recording-decisions.md#a-tie-breaker-neither-side-can-fight).

Pool finishers move into the knockout bracket on their own. As soon as a pool's last match is scored, its qualifiers are seeded into their bracket slots. Those knockout matches can be scored without waiting for the other pools. Once the last pool is seeded, the competition moves to the knockout phase. The bracket updates in real time as results come in. A pool result corrected later still moves its qualifiers in the bracket; refer to [Correct a pool result after the knockout has started](../court-operators/scoring-a-match.md#correct-a-pool-result-after-the-knockout-has-started).

![The Pools tab: each pool as a card with its standings in draw order, every competitor carrying their number and a rank badge, the pool's matches with their results, and the head-to-head grid beneath.](../../screenshots/mobile-pool-standings.png)

![The Bracket tab of a knockout of ten competitors, part-way through. The first column holds only the two first-round bouts, M1 and M2; everyone else first appears in a quarterfinal. M1 to M4 are scored, each winner ticked and joined to the row they fill. Quarterfinal M5 is marked NOW, the winners of M3 and M4 already face each other in semifinal M7, and the Final waits for the winners of M7 and M8.](../../screenshots/knockout-bracket-in-play.png)

Other pages cover the rest of match play:

- For the four competition formats and the Swiss round-by-round flow, refer to [Formats](formats.md).
- For team lineups and team scoring rules, refer to [Team tournaments](team-tournaments.md).
- For how to enter scores and navigate between matches, refer to [Score a match](../court-operators/scoring-a-match.md).
- For kiken, fusenpai, daihyosen, and other special decisions, refer to [Recording decisions](../court-operators/recording-decisions.md).
- For naginata divisions, refer to [Naginata](naginata.md); for a kata competition in any art, refer to [Engi](engi.md).

### When a knockout leaves people out

Versions 2.0.0 to 2.8.0 could draw a **Pools + Knockout** competition that uses **Oversized send +1** with some pool winners missing from the knockout. Updating the app does not change a draw that is already saved. The competition's **Overview** then shows a notice such as "9 pool winners have no place in this knockout" and says who they are: by name once their pool is finished, or by pool until then. The competition's card on the dashboard says how many, and tapping the card opens the Overview. Only organisers see either one.

If the app cannot check, because the connection is down for example, the Overview says so and offers **Try again**.

**Rebuild the knockout** lays the knockout out again from the pools, with a place for everyone who qualified:

- Every pool and every pool result stays as it is, and the qualifiers of finished pools take their places.
- The knockout looks different from one you have already printed or posted. Who meets whom, the shiai-jo and the times are worked out again, so print it again.
- A team's lineup for a knockout match moves with the team.
- The old knockout is kept in the competition's folder, as `bracket.json.replaced-` and the date and time.

Once the first knockout match starts, the knockout can no longer be rebuilt, so the app asks first, on every screen that can start or score one. **Don't start** leaves the match in the queue, so you can rebuild the knockout. **Start anyway** starts it, and the same device does not ask again for that competition. With **Finish + Start Next**, the finished match is saved either way. A device that is offline asks too, and the start is sent when the link is back.

A knockout that leaves people out is not printed while it can still be rebuilt. The downloads on **Export & print**, and every PDF that shows the knockout, ask you to rebuild it first. After **Rebuild the knockout**, look at the new one, then download again. **Cancel** downloads nothing. Tags, name sheets and registration sheets show no knockout, so they always print.

In a [self-run](operating-modes.md#self-run-mode) tournament, participants start their own matches, so the public score sheet asks them the same question. It tells them how many are missing, never who. Only you can rebuild the knockout, so check the dashboard before its first match.

Once a knockout match has started, the notice still names the people who are missing, but the knockout can no longer be rebuilt. The workbooks and PDFs then print it with a note on the knockout pages. The note names the pools, never a person: "This knockout was drawn without 9 pool winners: Pool H, I, J, K, L, M, N, O and P".

## Results and awards

The public viewer shows a competition's podium when it finishes, and a provisional ranking while it is still in progress.

How a competition finishes depends on its format:

- A knockout or pools-then-knockout competition finishes when you tap **Complete competition** on its page. The button appears once every bracket match, the bronze match included when there is one, has been played. Completing cannot be undone.
- A league finishes by itself after its last match and any tie-breakers (refer to [Ties in a league](team-tournaments.md#ties-in-a-league)). A finished league can still be corrected, and the app warns first. If the correction leaves a new tie that needs a tie-breaker, the league goes back to match play.
- A Swiss competition has no **Complete competition** button. After its last round, its organiser page shows a **Competition complete** notice and a link to the final standings. The public viewer also shows those standings.

The **Award two joint 3rd places** setting is on the competition's Settings tab. It controls whether a competition awards two joint 3rd places or decides a single one with a bronze match. It is on by default (the standard kendo convention). It applies to knockout, pools-then-knockout, and league competitions. It is not shown for Swiss, which has no bracket and no bronze match. Naginata competitions default the setting off (a single 3rd, decided by a bronze match). You can turn it back on for a naginata competition too. You can also turn it off for a kendo competition that needs a single 3rd, for example a selection event with one bronze medal. Refer to [Naginata](naginata.md#third-place-match) for the bronze match itself.

- **Knockout** (default: joint 3rds on): 1st place, 2nd place, and two equal 3rd places. There is no bronze match; both semi-final losers share third.
- **Knockout with joint 3rds off**: a single 3rd place is decided by a bronze match.
- **Pools + Knockout** (still in its pool phase): the viewer shows a provisional cross-pool ranking until the knockout decides the final places.

Operators see an all-competition winners view from the dashboard. You can also record optional **fighting-spirit** (敢闘賞) awards as free text. These appear on the viewer for all spectators. Saving awards is an organiser action, so it needs the admin password in self-run mode too. Refer to [Operating modes](operating-modes.md#self-run-mode). If the awards were saved on another device after you opened them, your save is refused:

- If the list is still open, it says "Not saved: the awards changed somewhere else after you opened this list (another screen or device). Reload to see the current awards, then make your change again." It keeps what you typed, and **Reload** shows the current awards.
- If the list is closed by the time a held save is refused, an alert says "The fighting-spirit awards were not saved: they were changed on another device. Open them and save again."

**League competitions** derive the podium from final standings. Of the podium places, only 3rd can be shared. A tie for 1st or 2nd place is always settled by a tie-breaker with a winner. A tie for 3rd place follows **Award two joint 3rd places**. In an individual league the app schedules the ippon-shobu tie-breaker itself. In a team league you run it from the League tab. Refer to [Ties in a league](team-tournaments.md#ties-in-a-league) for the full rule and for lots, and to [Ties between competitors](engi.md#ties-between-competitors) for Engi.

Set the **Award two joint 3rd places** option during setup, before you generate the draw. Once the draw exists, the option is locked. Discard the draw to change it.

## Export and print

### Excel

Two Excel downloads are available from the competition's **Export & print** tab:

- **Download blank template (.xlsx)**: always offered. An empty bracket workbook with linked formulas for hand scoring at events without a network connection. Once the draw is generated, it holds that draw, the same one Export PDFs prints. Checking someone in or out never changes a draw already generated.
- **Download results (.xlsx)**: shown once a result is recorded, meaning a match is running or finished. A bye the draw resolved by itself does not count. A workbook with played scores, pool standings, winners, and decisions filled in. Covers pools, league, and knockout formats. Swiss competitions have no static bracket; follow the current standings instead.

The results workbook keeps the scores and decisions as values. The pool standings (wins, losses, ties and points, or the team columns), the Rank column and the Ranking lists stay live formulas over those scores. You can therefore check the sheet against the app. Where the sheet's own rank would differ from the app's, the workbook writes the app's rank and ranking as values instead. A note beside the Ranking says why. That can happen in three cases:

- A chusen, a tie-break bout or a representative bout decided the pool's order.
- Competitors are level on every count.
- A match was decided by kiken, fusenpai, fusensho or hantei, which the formulas can count differently from the app.

The wins, losses, ties and points always stay what the formulas count. A match decided in one of those ways can change them without changing the rank, and then there is no note. Check every pool with such a match against the app.

Every Names to Print sheet opens with one page of three tags holding the competition's name. This holds in both workbooks and in the name sheets of Export PDFs. The tags are to cut out and glue on the scoreboard, one for each side. The competitors' name tags follow from the next page. A shiai-jo may have no Names to Print sheet, because nobody on it has a name to print (a shiai-jo that runs only knockout bouts). It gets no tags, and the blank template has none either.

#### Before the draw

A competition with no draw yet can still be downloaded. The tab says so, and the template it gives is blank. It holds only empty places, with no names, seeds or numbers. The places are in the layout the draw would print for that many entrants (the competition's pool size, qualifiers and courts, or the knockout bracket for knockout only). The number of places is the larger of two counts:

- The [**Expected participants**](#expected-participants-and-the-estimate-on-a-new-competition) set in the competition's Settings.
- Everyone registered, whether or not they are checked in.

Type names into the workbook's data sheet and they flow through every sheet. The template is a layout to print or hand-fill, so it can differ from the draw you generate later. The draw may have a different number of competitors. It also places seeds and spreads dojos, which the blank layout cannot know.

![The Export & print tab of a competition with no draw: a notice that only a blank template exists until the draw is generated, a warning that the list was never shuffled, and the Download blank template button.](../../screenshots/mobile-export-before-draw.png)

The tab warns when the competitor list was never shuffled with **Shuffle unseeded**, as long as at least two competitors are unseeded. It warns in setup and while the draw is ready to start. The draw places competitors in the order of the list, so the order they were entered in decides who meets whom. Shuffle the list before you generate the draw. If the draw already exists, discard it, shuffle, and generate it again. A list shuffled before the app recorded shuffles shows the warning too.

There may be nothing to size the template from: fewer than two places (no expected number of participants and fewer than two registered). The download is then refused with a sentence that names the fix. Set the expected number of participants in the competition's Settings, or add participants. A pools-and-knockout competition whose settings cannot form a draw for that many places is refused in the same way, with its reason.

### PDF

PDF exports (registration sheets, name sheets, competitor tags, pool and match sheets, and bracket trees) are available to admins only. To see what each one looks like before you print, open the [sample printouts](sample-printouts.md). Rendering requires LibreOffice:

- Use the `ghcr.io/gitrgoliveira/bracket-creator-mobile-pdf:latest` container image, which includes LibreOffice.
- Or install LibreOffice on the host. On Windows and macOS the standard install is found by itself; on Linux, make sure `soffice` is on the system path.

The lean container image omits LibreOffice and returns a clear message when a PDF is requested.

**Export PDFs** prints a competition with no draw yet the same way as the blank template. It prints empty places, sized from the larger of the expected number of participants and everyone registered. Some competitions are left out of the booklet:

- One with no draw and fewer than two places to print.
- One whose settings cannot form a draw.

The dialog's warning box and the `SKIPPED-COMPETITIONS.txt` file in the download name it with the fix. An example fix is setting the expected number of participants in its Settings. Every other competition still prints.

When the **Public URL** is set and competitors have assigned numbers, each printed tag includes a QR code, unless you untick **Print QR codes on the tags** (refer to [Tags without QR codes](#tags-without-qr-codes)). The code opens the viewer and adds that competitor to the scanner's watchlist. Refer to [Hosting](../install/hosting.md) for guidance on setting the public URL.

In a competition whose names are hidden with **a link per person**, a competitor's tag carries that competitor's own link in place of the watchlist link. Scanning it follows the competitor and shows their name on that phone. Competitors on a competition with another choice keep the watchlist code. The **Participants** tab also offers **Reveal link** next to a name. It shows that competitor's link as a QR code on screen for them to scan. Refer to [Hide competitor names from the public](hide-competitor-names.md#hand-out-the-links).

--8<-- "qr-address-warning.md"

#### Tags without QR codes

**QR codes on tags** holds the **Print QR codes on the tags** tick box. **Export PDFs** shows it under the list of downloads. A competition's **Export & print** tab shows it under **Download blank template (.xlsx)**, once the Public URL is set. It shows only where the tags can carry codes: a competition with a draw whose competitors have numbers, and not Swiss. **Export PDFs** also leaves team competitions out, as the **Tags** PDF does.

- The box is ticked whenever the Public URL is set, each time you open the screen: the app does not remember an untick.
- Untick it to print the tags with no QR code. The group then says "The tags will print without QR codes.", and in **Export PDFs** the **Tags** and **All** rows say **Without QR codes**. Nothing is recorded for tags printed this way.
- In **Export PDFs**, while the Public URL is blank, the box is unticked and switched off, with "Set the Public URL in Edit details to print QR codes."
- In a competition whose names are hidden with **a link per person**, unticking the box shows a note: those competitors then get their link from the **Reveal link** button on the **Participants** tab.

The [`print`](../commands/print.md) command's `--no-qr` flag prints tags without QR codes in the same way.

<figure class="bc-fig" markdown="span">
  ![The Export PDFs dialog: the All and Tags rows say QR codes open http://192.168.1.40:8080, and under the list the group QR codes on tags holds the address line, the phone test and the ticked box Print QR codes on the tags.](../../screenshots/qr-export-pdfs.png)
  <figcaption>Export PDFs with the box ticked: the tags carry QR codes, and the rows name the address.</figcaption>
</figure>

<figure class="bc-fig" markdown="span">
  ![The Export PDFs dialog with the box Print QR codes on the tags unticked: the All and Tags rows say Without QR codes, and the group says the tags will print without QR codes.](../../screenshots/qr-export-pdfs-off.png)
  <figcaption>The same dialog with the box unticked: the tags print with no QR code.</figcaption>
</figure>

## Data format

Tournament state is stored as plain files inside the data folder you specified with `--folder`. You can hand-edit these files between rounds when a correction is needed. Take a [backup](#backup-and-restore) first, so a wrong edit can be restored:

- `tournament.md`: YAML front-matter with the tournament name, date, venue, court count, and the admin password.
- `competitions/<id>/config.md`: YAML front-matter with competition kind, format, pool settings, and courts.
- `competitions/<id>/participants.csv`: one participant per line with name, optional display name (zekken), dojo, and optional dan grade.

Do not hand-edit the match logs, during play or between rounds. `competitions/<id>/events/` holds one append-only score log per match. The log holds every tap and every finish or correction made to the match. The app replays that log to work out the match's score. A line changed by hand can therefore change a score. A line the app cannot read makes it refuse taps for that match until the file is repaired. `competitions/<id>/history/` holds the audit trail of each match, which the **History** button in the score editors shows. Both are written together with the match. Both go with their competition when it is deleted or its draw is discarded.

The `backups/` folder holds the app's own backup copies, and `.restore/` is used while a restore runs. Leave both to the app, and manage the copies from the **Backup and restore** page.

Refer to [Data model](../../architecture/data-model.md) for every file in the folder and what each holds.

!!! warning
    Edit data files only between rounds, not while the server is actively processing match results. Concurrent writes can produce inconsistent state.

## Tournament schedule

Open **Tournament schedule** from the dashboard to configure timing for each competition:

1. Set start times and the time per match, typed as minutes and seconds (for example `2:30`).
2. Click **Auto-schedule competition** to give the competition's matches new times, one after another on each assigned shiai-jo, from that start time.

**Auto-schedule competition** only spaces the matches by the match length. It does not look at [pauses](#pauses), at other competitions on the same shiai-jo, or at the matches that feed a knockout match. Only matches whose two competitors are known get a time. To re-time a drawn competition around pauses, [move it](#moving-a-competition-on-the-calendar) instead.

The view shows an estimated end time per court based on match duration and the number of assigned matches.

Each competition can also set its own pool and knockout match durations on its **Settings** page:

- Type them as minutes and seconds, for example `2:30`. A whole number on its own is read as minutes, so `3` means three minutes.
- Leave a duration blank to use the default of 3:00. Clearing a duration you had set resets it to that default.
- Durations must fall between 1:00 and 60:00. A value outside that range is refused rather than quietly adjusted, because match duration drives the whole schedule.

A competition created before durations were measured in seconds is converted the first time it is opened, and its saved value carries over unchanged. Only a value above 60:00 is capped, which no realistic match setting reaches.

Changing a match duration never invalidates a generated draw. Pools, brackets and seedings are unaffected, so you can retime a competition after generating its draw without regenerating anything.

### The estimate on the competition Overview

The competition **Overview** has an **Est. duration** tile, for example *about 4h 08m*, with *Finishes about 13:38* under it. A strip below the tiles lists:

- the time for each shiai-jo
- the [pauses](#pauses) the estimate worked around, with the shiai-jo of one that holds only some of the competition's shiai-jo, for example *Lunch 12:00 to 13:00 (Shiaijo B only)*
- a pause the schedule skips, because it has no start time or no length yet, with the reason
- a pause that names only a shiai-jo the tournament no longer has, when this competition is still assigned to that shiai-jo, for example *Lunch: Shiaijo D is no longer in the tournament, matches will not stop*. Refer to [a pause for a shiai-jo that is gone](#a-pause-for-a-shiai-jo-that-is-gone).
- a pause that matches go on through
- when no pause falls on the competition's shiai-jo, a line that reads *No pauses that day*, or *No pauses on its shiaijo that day* when a pause that stops matches falls that day on other shiai-jo only

If the finish falls after midnight, the tile says so.

The tile also says which count the estimate uses:

- While the competition is in setup, the estimate uses the [expected number](#expected-participants-and-the-estimate-on-a-new-competition) until more people have registered than that. The tile says so, for example *For 40 expected participants (12 registered)*. When the competition uses check-in, that line counts people who have checked in. It then says *checked in* instead of *registered*.
- A competition in setup with no expected number, or with at least as many registrations as expected, shows no count. If nobody has registered either, the estimate assumes 10 entries until someone does.
- Once the draw is made, the finish comes from the match times the draw gave. The tile then reads *For the 18 participants in the draw*.

![The Overview of a competition in setup: the Est. duration tile reads about 1h 50m, finishes about 11:20, for 24 expected participants (0 registered), and the strip below lists the time for each shiai-jo and the opening ceremony and lunch pauses.](../../screenshots/mobile-overview-estimate.png)

For a kachinuki (winner stays on) competition the number of bouts is not fixed, so the estimate is a range rather than a single figure. The tile is headed **Average est. duration**. A line under it reads, for example, *Best 2h 09m to worst 4h 28m*. The figures mean:

- Best is a clean sweep where one fighter wins every bout.
- Worst is the longest run, where each bout retires one fighter.
- The average sits between them.

Use the worst figure for planning the day and the average for a realistic finish time.

![The competition Overview for a kachinuki competition: the Average est. duration tile with the best to worst range and the finish time under it, and the strip of per-shiai-jo times and pauses below.](../../screenshots/kachinuki-estimate-range.png)

### How an estimate is made

An estimate for a competition that is not drawn yet is worked out by laying out the matches of an empty draw of the same size. It uses the same rules as the real draw: the shiai-jo the competition has, the match lengths, the competition's seeds if it has any, and the pauses that stop matches on each shiai-jo. The finish is therefore the finish the draw will give when no other competition holds those shiai-jo, plus a small allowance for the slowest shiai-jo, which the tournament's timing settings set. A kachinuki competition is the exception: its estimate uses the average number of bouts, while the draw plans the fewest, so the drawn finish is earlier. An estimate does not read the other competitions on a shared shiai-jo, so a draw that has to wait for them can start and finish later. The Overview, Settings, the **Add competition** form and both calendars all use this one method.

Two rules of the plan decide when a match can start:

- **A knockout match waits for the matches that feed it.** It never starts before them, wherever they are fought. In pools and knockout it also waits for the last match of each pool its competitors come from, even when that pool is on another shiai-jo.
- **A league is dealt so nobody fights twice at once or twice in a row.** A small league on several shiai-jo can therefore take longer than an even share of the matches, with or without a pause.

These rules can make a competition that is not drawn yet show a later finish than an earlier version of the app did, with nothing changed by you. A day that was tight can then show an overlap. A competition that is already drawn keeps its times.

Three kinds share the matches evenly between the shiai-jo, because laying them out is not possible or not worth the time:

- A Swiss competition, because each round is paired only after the one before it.
- A league of more than 32 entrants.
- A competition whose settings cannot form a draw.

Each shiai-jo still skips only its own pauses there. How an estimate is made does not change the number of matches shown beside it.

### Pauses

A pause is a time when no matches are fought, such as lunch or an opening or closing ceremony. You add and change pauses on the [competition calendar](#competition-calendar), which draws each one as a band across its day. A tournament can have up to 20 pauses.

- **To add one**, click **+ Add a pause** above the calendar. You can also click an empty time on a day and choose **Add a pause at** that time, which fills it in.
- **To change or remove one**, click its band. Change the fields and click **Save pause**, or click **Remove**.

A pause stops matches on every shiai-jo, or only on the shiai-jo you choose. Each pause has:

- **Pause name**, for example `Lunch` or `Closing ceremony`.
- **Starts at**, a clock time such as `12:00`. An opening or closing ceremony is a pause too, with a start time of its own. Give a closing ceremony the time you expect the last match to end. A pause with no start time is saved, but matches will not stop for it until you give it one.
- **Length**, how long the pause lasts.
- **On**, which day it applies to, or **Every day**. This choice appears only for a tournament that lasts more than one day, or for a pause on a day the tournament no longer has. A new or changed pause must be on a day the tournament has. Saving one past the last day is refused with a message naming the pause. A pause can be left on a day the tournament no longer has, because you shortened it. It stays as it was, and matches do not stop for it.
- **Shiaijo**, a box for **All** and one for each of the tournament's shiai-jo. It shows when the tournament has more than one shiai-jo, and when the pause names a shiai-jo the tournament no longer has. A new pause starts with every box ticked. Untick a shiai-jo and matches go on there. Unticking one clears **All**, and ticking the last box again ticks **All**. With no box ticked, **Save pause** is off and the form says *Choose at least one shiaijo.* A pause saved with every box ticked is a pause for all, so a shiai-jo you add to the tournament later is held by it too.
- **Matches stop for this pause**, ticked for a new pause. Untick it for a pause that the matches go on through, for example a grading held in another hall while the matches carry on. The calendar still draws that pause on its day, lighter and marked *matches go on*. Match times, estimates and calendar moves do not work around it.

![The form of the Lunch pause, at 12:30 for 1h, with only A ticked under Shiaijo, so All and B are clear. Its Matches stop for this pause box is ticked, above the line Matches stop 12:30 to 13:30 on Shiaijo A, and the Remove, Cancel and Save pause buttons.](../../screenshots/mobile-pause-editor.png)

Every estimate and every new schedule works around the pauses whose **Matches stop for this pause** box is ticked:

- A match whose start time falls inside a pause on its shiai-jo moves to the end of that pause. Matches on the other shiai-jo are not affected.
- A match that starts just before a pause is not shortened or moved, so it may run into the pause.
- Pauses that overlap count as one longer pause on a shiai-jo they both hold. The form says so, and names the shiai-jo unless both pauses are for all of them. A pause on A and a pause on B at the same time are not joined.

A pause that ends after midnight is marked as such. The form of a pause the schedule skips says why, for example *Matches will not stop for this pause: give it a start time.* A competition that is already drawn keeps its match times when you add or change a pause. The form names the drawn competitions on a shiai-jo the pause had or now has, under *Already drawn, keeps its times*.

To give a drawn competition times that follow a changed pause, [move it](#moving-a-competition-on-the-calendar) to another start time, or change its **Start time** in **Settings**. Either one re-times its matches by the current pauses, but a drawn league keeps its order and its shiai-jo, so its other shiai-jo may wait during a pause on one of them ([see Staggered lunch](#staggered-lunch)). To keep the same start time, move the competition to another start time and then back to its start. You can also discard the draw and draw again. **Auto-schedule competition** is not a way to do this, because it does not look at pauses.

A tournament saved by an earlier version is converted when the server starts. A restored backup that still carries the old settings is converted as the restore finishes. The old settings become pauses:

- The lunch break becomes a **Lunch** pause at 12:00 on every day.
- The opening ceremony becomes an **Opening ceremony** pause on each day that has a competition. That pause starts at the earliest start time of that day's competitions (09:00 for a competition with no start time).
- The closing ceremony becomes a **Closing ceremony** pause with no start time. The schedule ignores it until you give it one on the calendar.
- A length the app cannot read, such as `45 min`, gives a pause with no length. The pause is named with what you typed, for example *Opening ceremony (45 min)*. Matches do not stop for it until you give it a length such as `45m` on the calendar, and you can rename it then.

Competitions that are already drawn keep their match times. An estimate counts a closing ceremony only once that pause has a time. Every competition that starts during the opening ceremony waits for it to end.

If the settings of one of the competitions cannot be read, the conversion waits:

- The lunch pause still applies.
- The opening and closing ceremonies are not on the calendar, and no match waits for them.
- The [competition calendar](#competition-calendar) names that competition.

Repair its `config.md` file, then restart the server, and the conversion runs again.

#### A pause on the day

On the day, a shiai-jo can reach a pause early or late. The [projected start times](#when-a-shiai-jo-runs-ahead-or-behind) follow these rules for every pause that stops matches:

- **A pause is always expected to last its full length.** The matches planned before it on a shiai-jo are played first, then the whole pause, then the rest. If the morning matches are expected to end 20 minutes after lunch is due to start, lunch is expected 20 minutes late. So are the matches after it, until free time in the plan makes up the delay. A morning that ends in time leaves the afternoon on time.
- **A plan that runs into a pause moves the times after it, even when nobody is late.** A match that starts just before a pause keeps its full length. If the last match before lunch is planned to end 20 minutes into it, the matches after lunch are expected 20 minutes late in the same way. To avoid that, plan that last match earlier, or start the pause later and shorten it by the same amount.
- **Starting a match during a pause can end it early, on that shiai-jo only.** A match planned after the pause ends it just by starting. A match planned before it ends it only if the operator says the pause is over. The matches that follow then show earlier times on every screen. Other shiai-jo keep their pause, and the saved pause does not change.

The court console and the score editors ask the operator before a start ends a pause. Refer to [Starting a match during a pause](../court-operators/scoring-a-match.md#starting-a-match-during-a-pause). In a self-run tournament, a competitor who starts their own match planned after the pause ends it too, with no question.

A kiken, fusenpai or fusensho recorded for a match that was never started does not end a pause. Any other result entered for such a match can end the pause on that shiai-jo, without asking, when the match was planned after the pause.

#### Staggered lunch

To let the shiai-jo break for lunch one group after another, add one pause for each group. Untick the other shiai-jo in each. For example, give `Lunch` at 12:00 for 1h to **A** and **B**, and a second `Lunch` at 13:00 for 1h to **C** and **D**. Matches go on at C and D while A and B eat, and the reverse after.

Pools, Swiss rounds and knockouts follow it. A league does too: while some of its shiai-jo are paused, the others keep fighting. Nobody is put in two matches at the same time or two in a row, and every pairing is still fought once. If all of a league's shiai-jo are paused, it waits for the first one to open.

That holds for a league drawn after the pause was set. A drawn league you move keeps its order and its shiai-jo, so its other shiai-jo can wait during the pause too. Discard the draw and draw it again to have them keep fighting.

A knockout match never starts before the matches that feed it have ended, wherever they are fought. Take a knockout of 16 on A and B with each match planned at 5 minutes (what the default 3:00 gives), starting at 11:30 with lunch at 12:00 for 1h on B only. The semi-final on B waits for lunch to end and starts at 13:00, and the final waits for both semi-finals and starts at 13:05. The Bracket page shows it, and a final never comes before a semi-final that feeds it. A knockout match also waits for the last match of every pool its competitors come from, even on another shiai-jo.

Setting a match's time by hand is not checked against these rules. They apply when the app works out times: a draw and a move of a drawn competition give a match a time by them again. A knockout match that pool bouts now run into, because a bout was added or moved, is only pushed later, and keeps any later time you set by hand. A shiai-jo whose knockout has already started is left alone, and no match is pushed past 23:59. **Rebuild the knockout** gives the new matches times by the same rules, and none starts earlier than the old knockout did on its shiai-jo.

#### A pause for a shiai-jo that is gone

If you lower the number of shiai-jo, a pause that names a shiai-jo the tournament no longer has is kept. It holds nothing there. A pause that names only missing shiai-jo stops no match anywhere, and is never read as a pause for all. A pause that names some missing and some present shiai-jo keeps its band on those present.

A line above the [calendar](#competition-calendar) names the pause and the missing shiai-jo, for example *Matches will not stop for Lunch 12:00 to 13:00 on Shiaijo D: it is no longer in the tournament.* **Change it** opens the pause. Its form shows the missing shiai-jo ticked, marked *no longer in the tournament*. Untick it before you save any other change to the pause, and **Save pause** stays off until you do. Unticking only the missing shiai-jo keeps the pause for the shiai-jo it still names. The exception is a pause that names every shiai-jo the tournament has: unticking the missing one then ticks **All**, and the pause is saved for every shiai-jo, including any you add later. If the pause names only missing shiai-jo, tick the ones it should hold as well, or click **Remove**. Pressing **All** instead makes it a pause for every shiai-jo, including any you add later, so use it only if that is what you want.

A pause never stops you lowering the number of shiai-jo. Add the shiai-jo back and the pause applies there again. Spectators do not see the line above the calendar.

### Expected participants and the estimate on a new competition

The **Add competition** form has an **Expected participants** field (**Expected teams** for a team competition). Enter how many you expect to register, so you can plan the day before the entries are in. It accepts a whole number from 0 to 1024. Every estimate uses your number until more people than that have registered. If fewer register, it still uses your number, so lower it to use the registrations. When the competition uses check-in, the estimate compares your number with the people who have checked in. The number is kept with the competition, and you can change it in the competition's **Settings**. A line under the field there says which count the estimates use now. If you leave the field empty, the calendar and the competition's Overview assume 10 entries until someone registers. Once the draw is made, the estimate uses the participants in the draw and your number no longer matters.

While you fill in the form, a live estimate below the fields shows about how long the competition will take and when it finishes. It uses the format, the shiai-jo you ticked, the match durations and the tournament's pauses. A pause that holds only other shiai-jo is left out, so with lunch on A only, a competition on C is estimated with no lunch. The pauses listed under the estimate say *No pauses on these shiaijo that day.* when none falls on yours. It appears once the form has an expected number above 0 and a start time, and updates as you change the fields. If the finish falls after midnight, the estimate says so and suggests an earlier start or more shiai-jo. Once the draw is made, the finish comes from the draw itself and no longer from the estimate.

If you pick more shiai-jo than the entry can use at once, a warning says so. An example is *With 2 participants only 1 match can run at a time, so a second shiaijo would stand empty. Use 1 shiaijo.* Its **Change shiaijo** button takes you to the shiai-jo field. The warning does not stop you creating the competition. If the estimate cannot be worked out, the form says why and that you can still create the competition. An example is *Could not work out an estimate right now. You can still create the competition.*, with a **Try again** button.

![The bottom of the Add competition form: Expected participants set to 24, and the live estimate below it reading Finishes about 14:10, about 2h 50m, 24 pool matches and 15 knockout matches, the time for each shiai-jo, and the pauses that day.](../../screenshots/mobile-create-estimate.png)

A kachinuki team competition shows the range it could end in. The past-midnight warning appears when the latest finish in that range is after midnight.

![The live estimate for a kachinuki team competition starting at 19:00: Finishes about 23:53, and below it the warning Could end 22:28 to 01:17, after midnight. Start it earlier or give it more shiaijo.](../../screenshots/kachinuki-create-past-midnight.png)

### Competition calendar

Open **Competition calendar** from the dashboard to see every competition on its day and shiai-jo, from its start time to its planned finish. A competition that is already drawn takes its times from the draw. One that is not drawn yet uses the estimate. Click a competition to open it.

Each day runs from 07:00 to 21:00, or longer when a competition or a pause needs it. You can open the calendar before you add any competition: the **Open the calendar** button is on the dashboard of a new tournament.

To add a competition, click an empty time on a day and choose **Add competition here**. The form opens with that day, start time and shiai-jo filled in. The start time is the half hour you clicked, or the end of a pause that holds the shiai-jo you clicked. **+ Add competition** above the calendar opens the form without them. Both bring you back to the calendar once the competition is created. The same click also offers a [pause](#pauses).

If the server cannot be reached, the calendar opens from the copy this tablet saved. You can look at it, but you cannot add or move a competition, change a pause, or publish the calendar, until the connection is back.

Until the tournament has a date, the calendar shows *Set the tournament date first.* in place of the days. Click **Edit tournament** and fill in **Start date (Day 1)** and **Duration in days**.

![The competition calendar of a two-day tournament with shiai-jo A and B. A line at the top says it is not published, and Publish calendar sits beside Add a pause and Add competition. The opening ceremony is a band across each day. Lunch is staggered: a band over shiai-jo A from 12:30 and one over shiai-jo B from 13:00. A drawn competition has its times from the draw, and two dashed estimate blocks say how many entries they expect.](../../screenshots/mobile-calendar.png)

When two competitions on the same shiai-jo overlap, both are marked. An overlap on a day that is not on screen is listed above the calendar, with a button to show that day.

![Kids Individual and Ladies Individual, both starting at 10:00 on shiai-jo C: Ladies Individual is drawn over the right half of Kids Individual, and each block says it overlaps the other on shiai-jo C.](../../screenshots/mobile-calendar-overlap.png)

On the day, the calendar also says when a drawn competition is now expected to finish, if that is 5 minutes or more off its plan. Its block reads, for example, *Now expected to finish ~13:50*. Where a block is short of room, it says *Now ~13:50*, or only *~13:50* after a narrow one-line block's name.

A competition expected to finish late also has a striped tail from its planned finish down to a dashed line at the expected one. The day's heading explains it as *Expected to finish late*. If another competition starts on that shiai-jo first, the tail stops there, without the dashed line. If it starts straight after the planned finish, there is no tail. The time in words is always the expected finish. A competition expected to finish early has the words but no tail. The planned times do not change.

The expected finish follows the results, the clock and the [pauses](#a-pause-on-the-day). A competition that is not drawn yet, or has finished, shows its plan alone. While the server cannot be reached, the saved copy of the calendar shows the plans alone too. A Swiss competition is judged on the rounds drawn so far.

![The competition calendar with Men's Individual on shiai-jo A reading Now expected to finish ~14:19, a striped tail from its planned end into the Lunch band, and Women's Individual after Lunch reading ~16:29. The two competitions on shiai-jo B show their planned times only.](../../screenshots/mobile-calendar-late.png)

The calendar can also show the following:

- **Not on the calendar**, a tray of competitions that cannot be placed yet. For example, one needs a start time or a date, or its date is outside the tournament. Each one names the reason, so open the competition's **Settings** to fix it. A line above the calendar tells you how many there are. It has a **Show them** button that scrolls to the tray.
- **A competition of unknown length.** With nobody registered and no expected number, the calendar plans a competition for 10 entries. If its settings give no estimate for 10, for example because it needs at least 12 in a pool, it is drawn as a dotted block with a **?** and the words *No participants yet: length unknown*. The tray counts these too. Set **Expected participants** in its **Settings** to give it a length.
- **Settings that could not be read.** A competition whose settings file cannot be read is left off the calendar. The notice gives its id, so you can check that competition's `config.md` file rather than think it was never created.
- **A pause the schedule skips**, in a line such as *Matches will not stop for Lunch: it has no start time.* The other reasons are that it has no length, that its start time could not be read, that its day is outside the tournament, or that it names a [shiai-jo the tournament no longer has](#a-pause-for-a-shiai-jo-that-is-gone). **Change it** opens that pause so you can correct it.
- **A pause hidden behind competitions or another pause**, in a line such as *Lunch 12:00 to 13:00 is behind the competitions on Shiaijo B.* or *Staff drinks 18:00 to 18:30 is behind Closing party on Shiaijo A and B.* **Change it** opens that pause, so you can still reach a pause no band shows.

### Show the calendar to spectators

Spectators have a calendar of their own, on the public **Schedule** page. They can read it but not change it. It shows each competition's name, shiai-jo, start and finish, and the pauses. A line at the top of your calendar says what they can see now.

**Before you publish the calendar**, a competition joins the spectators' calendar when you [publish its draw](#keep-the-draw-from-the-public-until-it-is-ready) or when it starts. The pauses show with it. Until a first competition joins, spectators have no calendar, and the Schedule page shows only the list of matches. Your calendar reads "Not published. Spectators see only competitions whose draw is published or that have started."

**Click Publish calendar** to show the whole plan at once: every competition that has a start time and a date on one of the tournament's days, drawn or not, and every pause. You can do this weeks ahead, before any draw is made. It asks nothing first. Your calendar then reads "Published. Spectators can see this calendar on the Schedule page. Changes you make show there at once." **Open the Schedule page** beside it opens the public page in a new tab, so you can check what spectators see.

**Click Unpublish** to take the plan back. Spectators then see only the competitions whose draw is published or that have started. The app says "Calendar unpublished. Anyone who looked still has what they saw.", so tell people if the plan changes.

Good to know:

- Publishing the calendar does not publish a draw. Pools, brackets and matches stay hidden until you publish that draw or start the competition.
- Once the calendar is published, a competition whose draw is made but hidden shows at the times its draw plans, the same window your calendar shows. The timetable on a computer draws it with a dashed edge, as an estimate. The list on a phone does not mark it. Who fights whom stays hidden. When you make the draw, the times can change and each shiai-jo can get its own finish time. Someone looking closely could therefore tell that there is a draw.
- A competition with nobody registered yet shows a finish time too, estimated for your expected number, or for 10 entries when you set none. If no estimate can be made, it shows its start and says its finish time is not known yet.
- Every new competition has a start time. A competition saved without one in an earlier version waits under **Not on the calendar** until you give it a time.
- A public page that is already open follows by itself when you publish, unpublish, move a competition or change a pause.
- On the day, spectators also see when a competition running late or early is [now expected to finish](#competition-calendar). An open page can be about a minute behind the latest result. A competition whose draw is hidden shows no expected finish.
- A [pause the schedule skips](#competition-calendar), for example one with no start time, does not show.
- In a self-run tournament, a competition joins the spectators' calendar as soon as its draw is made. **Publish calendar** works the same way there, and only the organiser can use it. Before you publish, the calendar there reads "Not published. Spectators see only competitions whose draw is made."

![The public Schedule page on a computer, open on its Calendar tab beside Every match: two days side by side with shiai-jo A and B, and each competition with its start and finish. The opening ceremony is a band across each day, and each shiai-jo's lunch a band over its own column.](../../screenshots/public-calendar.png)

While competitions run late, the same page shows the expected finish:

![The public calendar on a computer on a late day: Men's Individual and Women's Individual on shiai-jo A each read Now expected to finish, with a striped tail under the block, and the competitions on shiai-jo B show their planned times only.](../../screenshots/public-calendar-late.png)

Refer to [The Schedule page](../spectators/following.md#the-schedule-page) for how spectators use it.

### Moving a competition on the calendar

Drag a competition's block to another day, start time or shiai-jo. An outline on the calendar shows where it would land. Hold the block near the edge of the window to scroll to a time that is not on screen. Press **Esc** to put it back. When you drag a block, its start snaps to 5 minutes. A start that falls inside a pause on every shiai-jo the competition would use moves to the first time one of them is open. If any of them is open at that start, the start stays. Each kind of device adds its own way:

- On a touch screen, press and hold the block first, then drag. Let go without dragging and the Move dialog opens.
- On a computer or a tablet you can also use the block's **Move** button, or press **M** while the block is focused.
- A phone shows no Move buttons: tap a block to open its competition.

Every block starts at its real start time, and its height follows its length. One of under about 20 minutes is drawn a little taller, so you can read its name. Where a pause needs room for its words, that time is drawn taller across the whole day. The clock, lines, blocks and drag snapping follow, so a short pause can look taller than a longer match. A short block shows only its name and start. On the day, its [expected finish](#competition-calendar) can follow the start or replace it. On a touch screen a short block may show only its name. On a tablet, a block too short for its Move button has none. A move that makes two competitions overlap on a shiai-jo is warned about, not refused. A competition that is running or completed cannot be moved, and its block says so. A drawn competition also cannot move to a start that would carry matches past midnight.

Pause times are drawn as bands across each day, over the columns of the shiai-jo the pause holds. A pause for shiai-jo that are not neighbours, such as A and C, is drawn as one band for each run of neighbours, and a click on any of them opens that pause. A click on an empty time beside a band, on a shiai-jo with no pause, offers to add a competition or a pause there, not the pause. A competition's block shows a pause only where the pause holds one of that competition's shiai-jo. A pause that the matches go on through is drawn lighter and marked *matches go on*. The time span in a block reads, for example, *09:30 to about 13:38* for an estimate or *14:15 to 16:02* for a draw. A block built from an expected number says so (*Estimate for 24 expected*).

![The calendar on a phone: buttons for Day 1 and Day 2, the first day's shiai-jo A and B, and the Men's Individual block, with no Move button.](../../screenshots/mobile-calendar-phone.png)

The Move dialog lets you pick the day, the start time and the shiai-jo. It keeps the start you type, even inside a pause, and the matches still wait for the pause.

![The Move dialog for Women's Individual: the day, a start time of 11:00, shiai-jo A and B chosen, and the line Runs 11:00 to about 12:34, with Cancel and Move.](../../screenshots/mobile-calendar-move.png)

A competition that is already drawn moves by day and start time only, and keeps its shiai-jo. Its matches move with it. Each match gets the time the draw would give it at the new day and start, in the same order. A league keeps its order and its shiai-jo, so with a pause on only some of its shiai-jo its times can be later than a new draw's. The message does not warn about that ([see Staggered lunch](#staggered-lunch)). Nothing else about the pools, the bracket or the competitor numbers changes. Before you confirm, the message shows each shiai-jo's old and new times. Its matches at their new times may overlap another competition on a shared shiai-jo. The Move dialog then names that competition and the shiai-jo, as it does for a competition not drawn yet. You can still move it. Some matches may no longer have the times a fresh draw would give them. The cause can be one of these:

- A time you set by hand.
- A pause you added or changed.
- Another competition you moved.
- A draw made by an earlier version of the app.

The message then says so, and those matches get new times too. If no match would change its time, the move is saved without asking. The competition and its matches are saved together, or not at all. Changing the **Date** or **Start time** in the competition's **Settings** does the same, with the same message before you save.

A drawn competition's move also waits for match time changes still held on this device, so none lands on the old day. Dragging a block on the calendar does not wait. It says "Not moved yet: 2 time changes made on this device are still being sent. Open Move to wait for them, or to move it now anyway." The **Move** dialog offers the wait. In the dialog, a screen titled "Waiting before the move" reads, for example, "Waiting for 2 time changes to be sent. The move is made once they arrive.", with **Cancel** and **Move now anyway**. The move is made on its own when the last one arrives. **Move now anyway** asks you to confirm first, because a time changed before the move may land on the old day.

A drawn competition cannot move, on the calendar or from its **Settings**, in these cases:

- Some of its matches would run past midnight at the new start, because a match time cannot show the next day. The message says *At that start some matches would run past midnight, which a match time cannot show. Choose an earlier start. Nothing was changed.*
- Another competition plans a shared shiai-jo until after midnight on the new day. The message names that shiai-jo and competition.
- It is a league with a match that has a side with no competitor recorded. Its match order cannot be read back, and the message says so. A league with a match you moved to another shiai-jo can be moved, and the match stays on the shiai-jo you gave it.

In each case nothing is moved.

![The Move dialog for the drawn Men's Individual moved to 14:00: the line Overlaps Women's Individual on Shiaijo A and B. You can still move it, and below it the message that its 19 matches move, with each shiai-jo's new and old times.](../../screenshots/mobile-calendar-move-drawn-clash.png)

After a move, a message names where the competition moved from and to. A line saying it was moved just now, with an **Undo** button, stays above the calendar. It stays until you move something else or leave the page. Undo puts the settings back. For a drawn competition, it also puts every match back to its exact earlier time. If anything changed in the meantime, such as a match time you edited, Undo says *Changed since the move; Undo not applied.* and changes nothing.

![The calendar after the move: the line Moved Women's Individual just now, Undo puts it back where it was, and its Undo button, and the block in its new place, from 11:00 to about 12:34.](../../screenshots/mobile-calendar-moved.png)

Someone else may have changed the competition after the calendar loaded (another screen, another device or its **Settings** page). The move is then refused with *This competition changed, reload it.* and nothing is moved. The **Settings** page does the same. If the competition changed somewhere else after you opened it, **Save** is refused, and the message lists what you had changed. Click **Reload** to see the current settings and make your change again.

### Sharing a shiai-jo between competitions

Several competitions may be assigned the same shiai-jo. By default they run one after another, not on top of each other. When you draw a competition, its first match on a shared shiai-jo is placed no earlier than the planned end of the last match there of the competitions below. This counts every other competition on the same day that is already drawn there and starts at the same time or earlier. If two competitions have the same start time, the one drawn second goes after the one drawn first. Only competitions on the same day count. A tie-break or representative bout added later, and a later Swiss round, go after the competition's own matches. They are placed after the planned end of the last match the competition already has on that shiai-jo (a match you moved to a later time included). They therefore do not land on top of it or of the other competition.

Scheduled times are clock times within one day. Another competition on a shared shiai-jo may be planned to run until midnight or later. The draw is then refused with a message naming the shiai-jo and that competition. Move this competition to another shiai-jo or day, or [move the other one](#moving-a-competition-on-the-calendar) to another start time.

The **Add competition** form fills in the start time for you. It is set to the latest planned end of the other same-day competitions that share one of the shiai-jo you pick. That uses the plan of the ones already drawn, and an estimate for those not yet drawn. If none shares a shiai-jo, it stays at 09:00. Change the start time yourself and your value stays. A start time filled in from a click on the competition calendar stays too. Changing the shiai-jo or date before you touch the start time recalculates it. The hint under the shiai-jo field repeats this. Competitions on the same shiai-jo run one after another, and the start time is filled in that way until you change it.

A few limits apply:

- A competition drawn before an earlier-starting one is not moved.
- A later phase (for example the knockout after the pools) is only placed after competitions that start no later than its own. Take an earlier-starting competition whose knockout is drawn after a later competition has taken the shiai-jo. Its knockout follows its own pool phase and can overlap the later one.
- A start time you set by hand can still overlap another competition. The schedule warns about an overlap when you create or save settings.

To give a competition's matches new times by hand, use **Auto-schedule competition** on the **Tournament schedule**. It is not held back by the other competitions. Use it after drawing in an unusual order, or to interleave competitions on one shiai-jo on purpose. It spaces that competition's matches on each of its shiai-jo from the start time you give it, and it ignores pauses and the matches that feed a knockout match. To re-time a drawn competition by the rules of a draw, pauses included, [move it](#moving-a-competition-on-the-calendar) instead.

On the spectator views, there is [one "Next up" bout per shiai-jo](../spectators/following.md#next-up-on-each-shiai-jo) across all competitions sharing that court. The public home page shows it as **Next**, with **Get ready** and **Go to court** behind it. Refer to [Now, Next, Get ready and Go to court](../spectators/following.md#now-next-get-ready-and-go-to-court).

At the table, note what happens after a match finishes. The court console stays on the competition you are scoring, and it never switches competition or court by itself. Its **Next** card follows the court's one queue, so it may name a match from another competition sharing the shiai-jo, as the public screens do. **Finish** then starts nothing, and the operator taps **Start match** on that **Next** card, which switches the console to its competition. This is rare by default because shared shiai-jo are staggered. It happens when you interleave on purpose with Auto-schedule.

### When a shiai-jo runs ahead or behind

A delay never changes the planned start times stored for matches. A shiai-jo can drift 5 or more minutes ahead of or behind its plan. Public screens, the court console, and TV boards then display a projected start time like "~10:52". The court console's **Upcoming** and **Later** rows show it beside the planned time. Refer to [Projected start times](../spectators/following.md#projected-start-times) for details on where these times appear.

On the **Tournament schedule**, the **Court pace** panel tracks today's drift for every shiai-jo across all competitions running on it. It is the same estimate the public screens show. It shows whether each court is "On track" or "N m behind/ahead", along with the first waiting bout's projected start time. When a match is 5 or more minutes off, the schedule rows and the **Scores** tab show both times, such as "13:00 ~13:20". The planned time stays the one you edit. To change the plan itself, use **Auto-schedule competition** or edit individual match times on the schedule.

Pauses are part of these times. A shiai-jo that is late when lunch comes is expected to take the whole lunch later, so the matches after it move too. Refer to [A pause on the day](#a-pause-on-the-day).

![The Tournament schedule with the Court pace panel showing Shiaijo A 19m behind and Shiaijo B on track. Below it, the waiting matches on shiai-jo A show the planned time and then the expected one, such as 15:00 ~15:19 after Lunch, while those on shiai-jo B show the planned time alone.](../../screenshots/projected-times-pause.png)

The projected time has a few practical limits:

- It is an estimate, not a promise.
- Correcting the shiai-jo's last finished bout re-stamps that bout and can move the estimate.
- A bout counts from when it was started in the app. If **Start match** is tapped some minutes after the bout really began, the later times read that much too late until it ends.
- A bout that cannot be fought because a competitor withdrew keeps its planned time and does not move the estimate for the bouts after it.
- It takes the time from the tournament server, so it relies only on each device being set to the venue's time zone. The server's own time zone matters too: refer to [Time zone](../install/hosting.md#time-zone).

### Moving matches between shiai-jo

A match can be moved to another shiai-jo from these places:

- The schedule page, by using its court picker, or by dragging the match to another court's column.
- The **Scores** tab row's court picker.
- The **Bracket** tab's running-match panel picker.
- The court console, which has no court picker for the match running there.

Moving a running match asks for confirmation first. What a move does depends on the match:

- A running match, once confirmed, stops running and keeps its score. It goes first in the new shiai-jo's queue, ready to be started again there.
- A waiting match is placed last in that shiai-jo's queue.
- A finished match keeps its result and time and only changes shiai-jo.

The place is set through the match's scheduled time:

- For first, that is one minute before the earliest waiting match there (or the same time, when that is 00:00).
- For last, it is one minute after the latest (or the same time, when that is 23:59).

A match whose own time is already ahead of, or behind, all of them keeps it. Only waiting matches whose two competitors are known count: a knockout match still waiting for the matches that feed it does not. A pool bout always stays ahead of its own competition's knockout. The knockout moves later to follow the pools, though never past 23:59. Sometimes none of the waiting matches on that shiai-jo has a time. A waiting match moved there then loses its time and joins them at the end of the queue. A running match keeps its time and goes ahead of them. A waiting match that is moved back is placed last on the old shiai-jo rather than returning to its previous slot. To reorder it, use the up and down arrows on the court console, or edit the match's time on the schedule page. A running match moved by mistake can be started again on the new shiai-jo. You can also move it back (it is waiting by then, so it goes last) and start it from the queue. A move that reaches the server after the match was started on another device is refused with the reason. [Score a match](../court-operators/scoring-a-match.md) covers the refusals and the History line a move leaves.
