# print

Renders bracket Excel workbooks into grouped, print-ready **PDFs** (competitor tags, name sheets, bracket trees, and more) using **LibreOffice**.

```
bracket-creator print --type <type> (--input <dir> | --tournament-data <dir>) [flags]
```

This is the command-line counterpart of the tournament app's **Export PDFs** button. Both share the same rendering engine. Use the CLI when you want PDFs without running the server, or when you want to generate them on a separate, LibreOffice-equipped machine. Refer to [When to use the CLI](#when-to-use-the-cli). The [sample printouts](../organisers/sample-printouts.md) show a page of each PDF it writes.

## Input modes

Provide **exactly one**:

| Flag | What it reads |
|------|---------------|
| `--input <dir>` | A directory of pre-existing bracket `.xlsx` files (for example, output from [`create-pools`](create-pools.md) or [`create-knockout`](create-knockout.md)). |
| `--tournament-data <dir>` | A [tournament app](../organisers/run-tournament.md) data directory; the workbooks are generated on the fly from competition state. |

!!! note "Some competitions can be left out of the booklet"

    With `--tournament-data`, a competition is skipped, rather than aborting
    the whole booklet, when it has nothing renderable:

    - A Swiss competition has no pools and no fixed bracket, so there is
      nothing to lay out on a printed sheet yet. To follow a Swiss
      competition on the day, use the live standings view in the tournament
      app instead.
    - A competition with no draw yet and fewer than two places to print (no
      expected number of participants and fewer than two registered). The
      same applies to a competition with no draw yet whose settings cannot form a draw for
      the places it would print. The
      warning names the fix, for example setting its expected number of
      participants. A competition with no draw that can be sized prints as
      empty places instead, with no names, seeds or numbers.

    Each skipped competition is named in a warning on the console. Every
    other competition still prints as usual. By default the command still exits successfully, even if every competition was skipped. Pass
    `--fail-on-skip-all` to make a scripted run detect that case.

!!! note "A knockout that leaves people out must be rebuilt first"
    Versions 2.0.0 to 2.8.0 could save a knockout with [some pool winners missing](../organisers/run-tournament.md#when-a-knockout-leaves-people-out). With `--tournament-data`, every type that shows the knockout then stops with an error that names the competition, and no PDF is made. Rebuild the knockout in the tournament app, then run the command again. Once a knockout match has started, it prints with a note that names the pools.

## Types

`--type` selects which sheets to render (required):

| Type | Output |
|------|--------|
| `registration` | The data sheet from every workbook |
| `names` | The "Names to Print" sheets, A3 landscape, with title pages. Each sheet also opens with a page of three competition tags. A workbook from `create-pools` or `create-knockout` has them only when it was made with a title prefix; a workbook built from `--tournament-data` has them on every sheet it prints |
| `tags` | The competitor "Tags" sheets, with title pages (team workbooks excluded). Tags carry a [QR code](../organisers/run-tournament.md#export-and-print) when the tournament's public URL is set, unless you pass `--no-qr`. |
| `pools-trees` | Pool Draw + Tree sheets (a participant booklet), page-numbered |
| `full-bracket` | Pool Draw + Pool/Elimination Matches + Trees, page-numbered |
| `all` | Every type, written into `--output-dir` |

## Other flags

| Flag | Short | Default | Description |
|------|-------|---------|-------------|
| `--output` | `-o` | (none) | Output PDF path for a single `--type`. Mutually exclusive with `--output-dir`. |
| `--output-dir` | | (none) | Output directory. Required for `--type=all`; for a single `--type`, give this or `--output`. |
| `--team-file` | | any filename containing `team` | An `.xlsx` basename to treat as a team workbook (excluded from tags). Repeatable. |
| `--no-qr` | | off | Print the tags without QR codes, as if the tournament had no public URL. Works with `--tournament-data` only: combined with `--input` it is refused with an error and no PDF is made, because a workbook read with `--input` already has its tags printed in it. |
| `--fail-on-skip-all` | | off | Exit with a non-zero status if every competition was skipped, so a scripted run can detect that no booklet was produced. Refer to [Some competitions can be left out of the booklet](#input-modes). |

An output target is always required:

- For a single `--type`, provide exactly one of `--output` or `--output-dir`.
- `--type=all` requires `--output-dir` and rejects `--output`.

## Tags with QR codes are recorded

With `--tournament-data`, printing tags that carry QR codes (`--type=tags` or `--type=all`) records them in the data directory, with the address the codes point at.
The tournament app then lists those tags for reprinting if the public URL changes, under **Printed with another address** (refer to [Printouts made with another address](../organisers/run-tournament.md#printouts-made-with-another-address)).
If the record cannot be written, the PDFs are still made and the console shows a warning.
If the tournament app is running on that folder, reload its pages to see the new records in the list, because the command cannot tell the running app.
Tags printed with `--no-qr`, team workbooks and `--input` workbooks are not recorded.

The command prints whatever public URL the data directory holds, and does not check that phones can reach it. Test the address first with the tournament app's [**Test with your phone**](../organisers/run-tournament.md#test-with-your-phone).

--8<-- "qr-address-warning.md"

## Usage

Generate every PDF group from a folder of bracket workbooks:

```bash
bracket-creator print --type=all --input=./xlsx/ --output-dir=./pdfs
```

Generate everything from a tournament-data directory:

```bash
bracket-creator print --type=all --tournament-data=tournament-data/ --output-dir=./pdfs
```

Competitor tags without QR codes, from a tournament-data directory:

```bash
bracket-creator print --type=tags --tournament-data=tournament-data/ --no-qr -o ./tags.pdf
```

Competitor tags only, to a single file:

```bash
bracket-creator print --type=tags --input=./xlsx/ -o ./tags.pdf
```

## When to use the CLI

The tournament app's in-app export needs LibreOffice **in the running server**. The CLI lets you keep the server on the lean default image (no LibreOffice) and render PDFs elsewhere:

- **Offline / CLI-only events**: you built brackets with `create-pools` or the [Legacy Web UI](../organisers/web-ui.md) and never ran the tournament app. Only the CLI can render those into PDFs (`--input`).
- **Out-of-band generation**: run `print --tournament-data ...` on a LibreOffice-equipped machine instead of bundling LibreOffice into every deployment.
- **Batch or scripted** PDF generation.

## LibreOffice requirement

`print` renders through **LibreOffice** (`soffice`). Provide it in one of two ways:

- Install LibreOffice the usual way for your system. On Windows and macOS the standard install is found by itself; on Linux, install it with your package manager so `soffice` is on `PATH`.
- Set `$LIBREOFFICE_PATH` to the `soffice` binary.

If LibreOffice is not found, the command exits with installation instructions. The published [`bracket-creator-mobile-pdf`](../install/hosting.md) image bundles it.
