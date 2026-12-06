# netfault: a slow, lossy venue link for the tournament app

`lag.py` is a TCP proxy that puts a bad radio link between the browsers and the
app server: one-way latency, jitter, lost segments (each costs a
retransmission timeout) and connection resets. The mode is read from a file on
every chunk, so the link can be changed while the test runs. Use it as the
bench for any end-to-end check of the app on a slow link, such as the court
console on a 15 s link.

## Modes

Write one line to the mode file:

| Mode | Link |
|---|---|
| `ok` | no delay |
| `lag:B[:J[:L[:R]]]` | each chunk, each way, arrives `B` + uniform(0, `J`) seconds late, in order; with probability `L` it is lost and waits one more retransmission timeout (2B+J, doubling on each further loss); with probability `R` per chunk the connection is reset |
| `down` | new connections are refused and live ones are cut |

A harsh example: `lag:15:10:0.05:0.01` (15 s one way, up to 10 s of
jitter, 5% loss, 1% resets).

## Run it

The proxy and the server each run in the foreground, so give each its own
terminal, and run these from the repository root. Build the binary first:

```bash
make go/build
```

Then write the mode file, so the link begins as `ok`:

```bash
echo ok > /tmp/netfault-mode
```

Start the app server on port 8091. Delete `/tmp/netfault-data` first if an
earlier run left one, so the seed below starts from an empty tournament:

```bash
TOURNAMENT_DATA_DIR=/tmp/netfault-data PORT=8091 ./bin/bracket-creator mobile-app
```

Start the proxy. Its arguments are the port it listens on (8090), the app's
port (8091) and the mode file:

```bash
python3 -I scripts/netfault/lag.py 8090 8091 /tmp/netfault-mode
```

Browsers open `http://localhost:8090`. Each tablet gets its own origin, so its
own storage and outbox, through a `.localhost` name on the proxy port:
`http://court-a.localhost:8090/admin/shiaijo/A`,
`http://court-b.localhost:8090/admin/shiaijo/B`.

`seed.sh` needs a tournament that already exists, run by an organiser (the
default mode) with the admin password `testpassword` and the three shiaijo A, B
and C. With the server running, create it once on the server's own port (8091,
not through the proxy). The first tournament needs no password header:

```bash
curl -sf -X POST http://localhost:8091/api/tournament \
  -H 'Content-Type: application/json' \
  -d '{"name":"Netfault bench","date":"30-11-2026","courts":["A","B","C"],"password":"testpassword"}'
```

Then `bash scripts/netfault/seed.sh` creates two scenarios on the same port: a
mixed competition on one court (A) and one on two courts (B and C), each drawn,
published and started. It exits with an error if the tournament is missing or
the password differs.

## Rules the bench follows

- Load the pages with the mode at `ok`, then switch to `lag`: loading the UI is
  not part of the test.
- Never reload a tablet to make it catch up; an operator does not. What a
  reload shows is not evidence.
- Read the result from the server (port 8091) at the end, not only from the
  tablets.

## Measuring how the app loads: `measure-load.mjs`

`measure-load.mjs` answers "how long until a first screen, and how many requests
does that cost, on a slow link?" with numbers from a script rather than by hand.
It drives Chromium (the one `make e2e/deps` installs under `scripts/e2e`)
through `lag.py` against a binary you name, over HTTP/1.1 and over HTTP/2.

It needs no terminals of its own: it starts the app on a fresh data folder,
seeds the same two scenarios as `seed.sh` (it makes them through the API, on its
own ports, so the bench above can stay up), starts the proxies and stops
everything when it ends. For HTTP/2 it also starts a small local TLS front that
speaks HTTP/2 to the browser and HTTP/1.1 to the app, with the latency between
the browser and the front, as a real reverse proxy would sit. The self-signed
certificate is trusted by its key hash, because a page that got past a
certificate error is kept out of the browser's cache and would make every warm
HTTP/2 load look cold. A run fails if the protocol the browser reports is not
the one the cell is labelled with.

### Run it

Build the binary of each side you compare (`make go/build` in each checkout),
then measure each and compare:

```bash
node scripts/netfault/measure-load.mjs --label main   --bin /path/to/main/bin/bracket-creator --out /tmp/load-main.json
node scripts/netfault/measure-load.mjs --label branch --bin ./bin/bracket-creator              --out /tmp/load-branch.json
node scripts/netfault/measure-load.mjs --compare /tmp/load-main.json /tmp/load-branch.json
```

The script is run from the checkout whose `scripts/` you want to use, so the
same measurement runs against both binaries. `--help` lists every option. The
ones worth knowing:

| Option | Meaning |
|---|---|
| `--lag lag:B:J:L:R` | the link for every measured load, a `lag.py` mode (default `lag:0.5:0.2:0:0`, one way, so a round trip of about a second) |
| `--runs N` | loads per cell; the median is reported (default 3) |
| `--protocols h1,h2` | which protocols to measure (default both) |
| `--surfaces home,court,operator` | which pages (default all three) |
| `--taps N` | score taps the viewer watches (default 3) |
| `--base-port N` | first of the four ports a run uses (default 8190, so it never meets the bench's 8090 and 8091) |

### What it prints

For each protocol and each surface, a cold and a warm load. The surfaces are the
public home (`/`), a court page (`/display?court=A`) and an operator console
page (`/admin/shiaijo/A`, signed in through the page's own stored password).

- **Cold** is a new browser context: nothing cached, nothing stored. **Warm** is
  the next load in that same context, as someone coming back to the page.
- **first screen** is the time from the start of the navigation until the page
  shows its surface (the first competition card on the home, the court board,
  the console's queue), read in the page.
- **reqs by then** and **reqs** are the requests made up to the first screen and
  up to the load settling (nothing in flight and a quiet spell of a few round
  trips). **static** is the part that is not an API call: the page, the
  script, the stylesheet, the fonts, the favicon and the logo. Check the count
  of static files in a cold load against the budget of 12.
  `TestColdLoadStaticFileBudget` (`internal/mobileapp`) also holds that ceiling
  from the page and the stylesheet, so the build fails before this script is
  run. **api** is the rest. The event stream never ends, so it is left out of
  every count. A file the browser answers from its own cache does not reach the
  link and is shown in **cached**, not counted as a request.
- **per score tap** is what a viewer, sitting on the home with the event stream
  open, requests for each score tap an organiser makes: a start, then a mark for
  each side. The taps are written straight to the app, so the organiser's own
  link is not part of the number. The first tap of a match changes its status
  and can cost more than the marks after it. The figure is therefore the mean
  over the taps, and the line lists each tap with the number of events the
  viewer heard. Each protocol's taps start from the same match: it is sent back
  to the queue first.

The JSON written by `--out` also keeps every request path of each cell, so a
count that moved can be read back to the file that caused it.

### Reading the numbers fairly

- Run main and the branch back to back, on the same machine, with nothing else
  heavy running; a load that shares cores with a build is noise.
- The link is a simulation with random jitter, so use the median of several
  runs (the `samples` field of the JSON lists each run's first screen) and
  compare the counts, which do not move, before the times.
- The same rules as the bench apply: load at the link under test, never reload a
  page to make it catch up, and read the result from the server.
