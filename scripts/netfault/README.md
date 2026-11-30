# netfault: a slow, lossy venue link for the tournament app

`lag.py` is a TCP proxy that puts a bad radio link between the browsers and the
app server: one-way latency, jitter, lost segments (each costs a
retransmission timeout) and connection resets. The mode is read from a file on
every chunk, so the link can be changed while the test runs. It was built to
test the court console on a 15 s link (bc-ofln) and is the bench for running
any end-to-end check on a slow link.

## Modes

Write one line to the mode file:

| Mode | Link |
|---|---|
| `ok` | no delay |
| `lag:B[:J[:L[:R]]]` | each chunk, each way, arrives `B` + uniform(0, `J`) seconds late, in order; with probability `L` it is lost and waits one more retransmission timeout (2B+J, doubling on each further loss); with probability `R` per chunk the connection is reset |
| `down` | new connections are refused and live ones are cut |

The bench used for bc-ofln: `lag:15:10:0.05:0.01` (15 s one way, up to 10 s of
jitter, 5% loss, 1% resets).

## Run it

```bash
python3 -I scripts/netfault/lag.py 8090 8091 /tmp/netfault-mode
```

```bash
echo ok > /tmp/netfault-mode
```

```bash
TOURNAMENT_DATA_DIR=/tmp/netfault-data PORT=8091 ./bin/bracket-creator mobile-app
```

Browsers open `http://localhost:8090`. Each tablet gets its own origin, so its
own storage and outbox, through a `.localhost` name on the proxy port:
`http://court-a.localhost:8090/admin/shiaijo/A`,
`http://court-b.localhost:8090/admin/shiaijo/B`.

`seed.sh` makes the two bc-ofln scenarios on the server's own port (8091, not
through the proxy): a mixed competition on one court (A) and one on two courts
(B and C), drawn, published and started.

## Rules the bench follows

- Load the pages with the mode at `ok`, then switch to `lag`: loading the UI is
  not part of the test.
- Never reload a tablet to make it catch up; an operator does not. What a
  reload shows is not evidence.
- Read the result from the server (port 8091) at the end, not only from the
  tablets.
