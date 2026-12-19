# mobile-app

Starts the tournament management server (Preact UI + REST/SSE backend). Used **on the day of the tournament** for drawing pools, recording scores, and pushing real-time updates to spectator screens.

```
bracket-creator mobile-app [flags]
bracket-creator mobile-app backup [flags]
bracket-creator mobile-app restore FILE [flags]
```

Typed with no command, `bracket-creator` starts [launch mode](launch.md) instead, with its folder page, which is what a double-click opens.

Refer to the [Tournament app guide](../organisers/run-tournament.md) for a full walkthrough of the UI, and [Backup and restore](../organisers/backup-and-restore.md) for operational routines and recovery procedures.

## Flags

| Flag | Short | Default | Description |
|------|-------|---------|-------------|
| `--folder` | `-f` | `.` (or `$TOURNAMENT_DATA_DIR`) | Folder containing `tournament.md` and `competitions/`. Created at startup if it does not exist. |
| `--port` | `-p` | `8080` (or `$PORT`) | Port to listen on |
| `--bind` | `-b` | `localhost` (or `$BIND_ADDRESS`) | Address to bind to. Use `0.0.0.0` to reach the server from other devices on the LAN. |
| `--lock-password` | (none) | unset (or `$LOCK_PASSWORD=true`) | Switch to locked mode. Requires `TOURNAMENT_PASSWORD_HASH`. Refer to [Authentication](#authentication). |
| `--no-update-check` | (none) | unset (or `$NO_UPDATE_CHECK=true`) | Never ask GitHub whether a newer release exists. Refer to [Check for updates](../install/update-check.md). |

## Environment variables

| Variable | Used by | Description |
|----------|---------|-------------|
| `PORT` | `--port` default | Initial value for `--port` if the flag isn't set. |
| `BIND_ADDRESS` | `--bind` default | Initial value for `--bind` if the flag isn't set. |
| `LOCK_PASSWORD` | `--lock-password` default | `true` enables locked mode without passing the flag. |
| `TOURNAMENT_PASSWORD_HASH` | locked mode auth | Bcrypt hash of the admin password. Required when `--lock-password` is set. Generate with [`hash-password`](hash-password.md). |
| `TRUSTED_PROXIES` | client address | Comma-separated IP addresses and CIDR ranges of the reverse proxies or load balancers in front of the server, for example `172.30.42.2` or `10.0.0.0/24`. Only a request arriving directly from one of them may name the visitor's address in `X-Forwarded-For` or `X-Real-IP`. Unset, no proxy is trusted and the connection's own address is used. An entry that is not an address or range stops the server at startup. Refer to [Behind a proxy or load balancer](#behind-a-proxy-or-load-balancer). |
| `NO_UPDATE_CHECK` | `--no-update-check` default | `true` switches the check for a newer release off without passing the flag. Either one is enough. A value that is not `true` or `false` (or `1`, `0`, `t`, `f`) stops the server at startup. |
| `TOURNAMENT_ADMIN_PASSWORD_HASH` | nothing | Ignored. When it is set, the server logs a line at startup saying so. The admin password above covers every action. Refer to [Upgrading from an earlier release](../organisers/operating-modes.md#upgrading-from-an-earlier-release). |

## Behind a proxy or load balancer

The server limits how many requests each visitor's address may send. A hosted tournament behind a reverse proxy or load balancer must set `TRUSTED_PROXIES` to the address or range the proxy connects from. Without it every visitor arrives from the proxy's one address, and the limit counts them all as one visitor.

Only the proxies listed are believed. A device that connects directly and sends its own `X-Forwarded-For` header is still counted by its real address. The Docker and cloud deployment templates give their Compose network a fixed subnet and set `TRUSTED_PROXIES` to it.

## Authentication

The server has two authentication modes for the admin console; viewer routes are always public.

### File mode (default)

The admin password is stored plaintext in `tournament-data/tournament.md` and compared by exact-string match. Set the password during the in-app **Create tournament** flow, or edit `tournament.md` directly.

- `POST /api/tournament/reset` needs no password. It answers only a request from the machine running the server (a loopback address) that is addressed to a loopback name: `localhost`, `127.0.0.1` or `[::1]`. Any other request, from another machine or addressed by another name, gets `403` with the code `reset_local_only`. If you've forgotten the current password, browse to `http://localhost:<port>/reset` on the machine running the server to set a new one. In a Docker container run with `-p`, a browser on the host reaches the server through the container network, not loopback. The reset is refused there too, so edit `tournament.md` in the mounted data folder instead.
- `GET /api/auth-config` returns `{"mode": "file", "resetEnabled": true}`.

### Locked mode (`--lock-password`)

The on-disk password is ignored. Authentication compares the `X-Tournament-Password` header against a bcrypt hash from the `TOURNAMENT_PASSWORD_HASH` environment variable.

Generate the hash, piping the secret in rather than typing it (refer to [hash-password](hash-password.md) for the input rules):

```bash
printf '%s' "$MY_ADMIN_SECRET" | bracket-creator hash-password
```

Start the server with the hash:

```bash
TOURNAMENT_PASSWORD_HASH='$2a$10$...' \
  bracket-creator mobile-app --lock-password -f ./tournament-data
```

- `POST /api/tournament/reset` returns 404. The `/reset` SPA route still serves the embedded page, but renders an "operator-disabled" message instead of the form. The AuthModal also hides the "Forgot password?" link.
- `GET /api/auth-config` returns `{"mode": "locked", "resetEnabled": false}`.
- The server **refuses to start** if the env var is empty or malformed (fail-closed; no silent fallback to file mode).
- Rotation requires restarting with a new hash. The hash is read once at startup.

Recommended for any deployment reachable over the internet. The plaintext-in-file pattern of file mode is intended for trusted-network use only.

#### Operational caveats

- **`POST /api/tournament/reset` is limited to the machine running the server.** It is judged on the connection's peer address and on the request's `Host`, which must be a loopback name. `X-Forwarded-For` and similar headers are not consulted. The `Host` rule means a web page whose domain was rebound to `127.0.0.1` in a browser on the server machine is refused. Behind a reverse proxy on the same machine, every request arrives from the proxy's loopback address. The reset is then reachable by whoever the proxy exposes it to. Block that path at the proxy, or run with `--lock-password` (which 404s `POST /api/tournament/reset`).
- **Locked mode has no bcrypt brute-force protection.** The server runs a full bcrypt comparison (`bcrypt.DefaultCost` approx 50-100 ms) on every `X-Tournament-Password` header, but does not throttle repeated failed attempts. For internet-exposed locked-mode deployments, add a reverse proxy that rate-limits authenticated routes (for example, nginx's `limit_req`).
- **Mode switching preserves the stored password.** Switching from file mode to locked mode does NOT erase `tournament.md`'s `password` field; auth stops consulting it. A later switch back to file mode resurrects the original password. This is a deliberate rollback feature, but anyone with filesystem access can still read the value. To fully retire a file-mode credential before going locked, `POST /api/tournament/reset` it to a one-time throwaway first.

## Competition configuration

A competition's pool and knockout settings are stored in its `competitions/<id>/config.md` YAML front matter, and are exposed by the API in JSON. Key names differ between the two:

| `config.md` key | JSON API key | Values | Default | Description |
|---|---|---|---|---|
| `extra_qualifiers` | `extraQualifiers` | `""`, `"larger-pools"`, `"fill-bracket"` | `""` (standard) | How many finishers each pool sends to the knockout. Only meaningful for a Mixed competition with a minimum-players-per-pool size; either non-default value requires `pool_winners` (`poolWinners` in JSON) of 1 or 2. Refer to [How many qualify from each pool](../organisers/knockout-draw.md#how-many-qualify-from-each-pool). When updating a competition through the API, leaving the JSON key out keeps whatever is already stored; send the key with an empty string to set a competition back to standard. |

## Subcommands

The `mobile-app` command provides subcommands for offline maintenance and disaster recovery when the web server is stopped.

!!! warning "Stop the server first"
    Always stop the running `mobile-app` server before invoking `backup` or `restore`. The command-line tool operates directly on tournament files on disk. If a server has the folder open, the command stops with "This folder is already open in another Bracket Creator on this computer" and changes nothing. If a competition has a pending write in the transaction log (`.wal/`) that cannot be finished, the command refuses. Free disk space or fix the data folder's permissions, then run the command again. Restarting the app does not help. If that does not clear it, a folder the change names may have been removed outside the app. Restore that folder, or set aside the log named in the lines the command prints above the refusal. Set it aside by renaming it so it no longer ends in `.json`, as [Write guarantees](../../architecture/data-model.md#5-write-guarantees) explains.

### mobile-app backup

Creates a zip archive backup of tournament data or a single competition.

```
bracket-creator mobile-app backup [flags]
```

| Flag | Short | Default | Description |
|---|---|---|---|
| `--folder` | `-f` | `.` (or `$TOURNAMENT_DATA_DIR`) | Folder storing tournament data |
| `--out` | (none) | (required) | Output backup zip file path |
| `--competition` | (none) | `""` | Competition ID to back up (leave it out to back up the whole tournament) |

The backup command works in three steps:

1. It reads all competition files and tournament settings.
2. It strips the admin password from `tournament.md`.
3. It writes the zip archive to `--out`.

### mobile-app restore

Restores tournament data from a backup zip archive.

```
bracket-creator mobile-app restore FILE [flags]
```

| Flag | Short | Default | Description |
|---|---|---|---|
| `--folder` | `-f` | `.` (or `$TOURNAMENT_DATA_DIR`) | Folder storing tournament data |
| `--only` | (none) | `""` | Restore only this competition ID from the archive |
| `--replace` | (none) | (none) | Competition ID to replace (can be specified multiple times) |
| `--copy` | (none) | (none) | Competition ID and new name to copy: `ID=NAME` (can be specified multiple times) |
| `--keep` | (none) | (none) | Competition ID to leave as the folder has it (can be specified multiple times). In a whole-tournament restore it also answers a competition the backup holds: one you already have is not replaced, and one only the backup holds is not added |
| `--remove` | (none) | (none) | Competition ID to remove (can be specified multiple times) |
| `--undo` | (none) | `false` | Undo a previous restore using its safety copy |
| `--password` | (none) | `""` | Admin password for the restored tournament (file mode only). When given, it replaces the folder's current admin password; leave it out to keep the current one |
| `--lock-password` | (none) | `false` (or `$LOCK_PASSWORD=true`) | Handle the restored password as in locked mode: password comes from `TOURNAMENT_PASSWORD_HASH`, so `--password` is not needed |
| `--allow-running` | (none) | `false` | Restore even when matches are running in a competition the restore replaces or removes |

In file mode, a whole-tournament restore needs `--password` in either of these cases:

- The folder has no `tournament.md` yet.
- The folder's `tournament.md` has no admin password.

The password lets you sign in to the restored tournament. `--lock-password` waives that requirement: the server you then start with `--lock-password` takes its password from `TOURNAMENT_PASSWORD_HASH`, which the restore command itself never reads. A folder with no `tournament.md` accepts only a whole-tournament archive: a competition archive, or `--only`, is refused until a tournament exists.

The command refuses a backup in each of these cases, and changes nothing:

- It was made by a later version of the app than the one running.
- It was made by a version the command cannot be compared with.
- It was made by a version older than the command can bring up to date.

A backup is restored only with the version that made it or a later one, safety copies included. Refer to [Which version can restore a backup](../organisers/backup-and-restore.md#which-version-can-restore-a-backup).

Each competition ID may appear in only one of `--replace`, `--copy`, `--keep`, and `--remove`. `--undo` cannot be combined with `--only` or with any of those four flags, and it refuses an archive that is not a `before-restore` safety copy.

Before applying changes, the command evaluates a dry run plan. A competition may require a decision:

- An existing competition can be replaced, copied or kept.
- A competition missing from the backup can be kept or removed.

If any competition does, the command refuses and prints the choices for each, for example `mens-individual ("Mens Individual"): choose replace, copy or keep`. A competition only the backup holds needs no flag: it is added unless you pass `--keep` for it. With `--only`, or for a competition archive, `--keep` is not a choice for the competition restored, since keeping it would restore nothing.

After a restore, the command lists what it did with each competition: `Created:`, `Replaced:`, `Copied:`, `Kept:`, `Left out:` (a competition only the backup held, not added) and `Removed:`.

Just before swapping files on disk, the restore command automatically saves a `before-restore` safety copy in the `backups/` folder. You can reverse a restore by passing the safety copy file with the `--undo` flag.

Refer to the [Backup and restore guide](../organisers/backup-and-restore.md) for detailed workflows, safety copy rules, and offline device synchronization.

## Examples

Local LAN, file mode, default port:

```bash
bracket-creator mobile-app -f ./tournament-data
```

Bind to all interfaces on a custom port:

```bash
bracket-creator mobile-app -f ./tournament-data -b 0.0.0.0 -p 8082
```

Locked mode for a public deployment, with the hash generated as shown under [Locked mode](#locked-mode-lock-password):

```bash
HASH=$(printf '%s' "$MY_ADMIN_SECRET" | bracket-creator hash-password)
TOURNAMENT_PASSWORD_HASH="$HASH" \
  bracket-creator mobile-app --lock-password -f /var/lib/bracket-creator -b 0.0.0.0
```

### Backup and restore examples

Back up the entire tournament:

```bash
bracket-creator mobile-app backup -f ./tournament-data --out ./backups/event-round1.zip
```

Back up a single competition:

```bash
bracket-creator mobile-app backup -f ./tournament-data --competition mens-individual --out ./mens.zip
```

Restore with explicit decisions for existing and missing competitions:

```bash
bracket-creator mobile-app restore ./backups/event-round1.zip \
  -f ./tournament-data \
  --replace mens-individual \
  --copy juniors-individual="Juniors Individual (Copy)" \
  --keep open-championship
```

Restore into a fresh directory in file mode, setting the admin password:

```bash
bracket-creator mobile-app restore ./backups/event-round1.zip \
  -f ./tournament-data \
  --password "<admin-password>"
```

Undo a previous restore using its safety copy:

```bash
bracket-creator mobile-app restore ./tournament-data/backups/20261104T031552Z-before-restore-tournament.zip \
  -f ./tournament-data \
  --undo
```
