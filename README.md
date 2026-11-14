# Token Launch Radar — radar-2

[![make.fun bounty: token-radar-01](https://img.shields.io/badge/make.fun-token--radar--01-amber)](https://make.fun/bounty/token-radar-01)

A token launch radar for the make.fun bounty **token-radar-01**: it reads a sealed snapshot of
the protocol universe, ranks every pre-token protocol the watchlist's own rule keeps by what its
launch would be worth, and hands in a web dashboard with the board, a detail view for each
protocol, and the steps to farm it.

## The model (radar-2)

Implied value follows only from the snapshot's own figures — TVL, seven-day growth, and how long
a protocol has run with no token — with one difference from a flat multiple: the multiple is the
market's own, per category.

```
catMultiple(category) = median(mcap_usd / tvl_usd) of tokenized protocols in the same category
                        (n >= 3, else the global median), clamped to [0.05, 2.0]
growthMult           = 1 + clamp(change_7d, -60, 120) / 100 * 0.5   (change_7d null -> 0)
maturityMult         = 0.6 + min(age_days, 1095) / 1095 * 0.4        (age unknown -> 365 days)
implied              = max(1, round(tvl_usd * catMultiple * growthMult * maturityMult))
```

A tokenized comparable counts only when its recorded market cap is positive. No protocol name is
ever special-cased, and no data outside the snapshot is used. The board carries all 198 rankable
protocols (the 40 on the watchlist plus 158 below its floor); the 24 largest tokenized protocols
are shown apart, with their market caps as facts, never mixed into the ranking.

Each row carries a six-step farm plan derived from the protocol's own record (category, chains,
TVL, age): a fresh wallet, a category action on its main chain, a second concrete interaction on
the same chain, a hold of 30–60 days, a check of the protocol's own points or rewards page, and a
farm log. Every step states what it costs and how long it takes.

## The dashboard

`dashboard/` is a static page — `index.html`, `app.css`, `app.js`, no framework, no network — that
reads `window.RADAR` from `data.js`. It offers search (name, slug, category, chain), a category
filter, a chain filter, a watchlist-only toggle, Pre-token / Live token tabs, per-column sorting,
and a detail view per protocol with the full model breakdown, a recompute check, and the farm plan.
A panel explains how implied value is computed, with the comparables table and the disclaimer that
the model is an estimate, not a price or a promise.

## Run it

Node 22.18 or later, standard library only, no install:

```
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

The program reads the snapshot, writes `out/board.json` (198 rows) and `out/data.js`, copies
`dashboard/` and `screenshots/` into `out/`, and writes `out/dossier.json` with `buildDossier`
from `vendor/makefun-board.ts`. It runs twice with byte-identical output (determinism gate).

## Layout

- `main.ts` — entrypoint: read the snapshot, build the board, write the outputs
- `lib/model.ts` — the radar-2 model, the farm plans, and the snapshot parsing
- `vendor/makefun-board.ts` — make.fun's dossier library, byte for byte from the kit
- `dashboard/` — the page: `index.html`, `app.css`, `app.js`
- `screenshots/` — the board, a detail view, and a filtered view (1440x900)

## License

MIT. See `LICENSE`.
