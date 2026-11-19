// Token Launch Radar — scoring model (radar-2).
// Scores every pre-token protocol in a snapshot by the implied value its own
// figures suggest, and builds the six-step farm plan each board row carries.
// Standard library only; no imports.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface ModelConstants {
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  multiple_floor: number;
  multiple_cap: number;
  min_samples: number;
}

export const MODEL: ModelConstants = {
  growth_weight: 0.5,
  growth_floor: -60,
  growth_cap: 120,
  maturity_floor: 0.6,
  maturity_range: 0.4,
  maturity_days: 1095,
  unknown_age_days: 365,
  multiple_floor: 0.05,
  multiple_cap: 2.0,
  min_samples: 3,
};

export const MODEL_VERSION = 'radar-2';

export const LIVE_ROWS = 24;

export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

export interface CategoryMultiple {
  category: string;
  multiple: number;
  samples: number;
  fallback: boolean;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    category_multiple: number;
    category_samples: number;
    category_fallback: boolean;
    global_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  watchlist: boolean;
  category_multiple: number;
  category_samples: number;
  category_fallback: boolean;
  growth_multiplier: number;
  maturity_multiplier: number;
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  global_multiple: number;
  comparables: CategoryMultiple[];
  rows: RadarRow[];
  live: LiveRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

export interface BoardSummary {
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
}

// ---------------------------------------------------------------------------
// Small numeric helpers
// ---------------------------------------------------------------------------

// Returns the value when it is a real finite number, otherwise the fallback.
function finite(value: number | null | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return fallback;
}

// Middle value of a sorted copy; for an even count, the mean of the two middles.
function median(values: number[]): number | null {
  const count = values.length;
  if (count === 0) {
    return null;
  }
  const ordered = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(count / 2);
  if (count % 2 === 1) {
    return ordered[mid];
  }
  return (ordered[mid - 1] + ordered[mid]) / 2;
}

// Whole days from a protocol's listing date to the snapshot date, never negative.
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) {
    return null;
  }
  const asOfMs = Date.parse(asOf + 'T00:00:00Z');
  const listedMs = Date.parse(listedAt + 'T00:00:00Z');
  if (!Number.isFinite(asOfMs) || !Number.isFinite(listedMs)) {
    return null;
  }
  const spanMs = asOfMs - listedMs;
  return Math.max(0, Math.floor(spanMs / 86400000));
}

// ---------------------------------------------------------------------------
// Category multiples
// ---------------------------------------------------------------------------

// Median market-cap-to-TVL ratio per category, from the protocols that already
// trade, plus the global median as the fallback for thin categories.
export function categoryMultiples(snapshot: Snapshot, model: ModelConstants = MODEL):
  { byCategory: Map<string, CategoryMultiple>; global: number; comparables: CategoryMultiple[] } {
  const traded = snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)
    .map((p) => ({ category: p.category, ratio: (p.mcap_usd as number) / p.tvl_usd }));
  const globalMedian = median(traded.map((entry) => entry.ratio));
  const global = Math.min(
    model.multiple_cap,
    Math.max(model.multiple_floor, globalMedian === null ? 0 : globalMedian),
  );

  const buckets = new Map<string, number[]>();
  for (const entry of traded) {
    const key = entry.category === null ? 'Other' : entry.category;
    const bucket = buckets.get(key);
    if (bucket === undefined) {
      buckets.set(key, [entry.ratio]);
    } else {
      bucket.push(entry.ratio);
    }
  }

  const byCategory = new Map<string, CategoryMultiple>();
  const comparables: CategoryMultiple[] = [];
  const names = Array.from(buckets.keys()).sort();
  for (const name of names) {
    const ratios = buckets.get(name) as number[];
    if (ratios.length < model.min_samples) {
      continue;
    }
    const centre = median(ratios);
    const multiple = Math.min(
      model.multiple_cap,
      Math.max(model.multiple_floor, centre === null ? 0 : centre),
    );
    const entry: CategoryMultiple = {
      category: name,
      multiple,
      samples: ratios.length,
      fallback: false,
    };
    byCategory.set(name, entry);
    comparables.push(entry);
  }
  comparables.sort((a, b) => {
    if (a.samples !== b.samples) {
      return b.samples - a.samples;
    }
    if (a.category < b.category) return -1;
    if (a.category > b.category) return 1;
    return 0;
  });
  return { byCategory, global, comparables };
}

// The multiple for one category: its own when it has enough comparables,
// otherwise the global median, flagged as a fallback.
export function multipleFor(category: string | null,
  multiples: { byCategory: Map<string, CategoryMultiple>; global: number }): CategoryMultiple {
  const key = category === null ? 'Other' : category;
  const own = multiples.byCategory.get(key);
  if (own !== undefined) {
    return own;
  }
  return { category: key, multiple: multiples.global, samples: 0, fallback: true };
}

// ---------------------------------------------------------------------------
// Implied value
// ---------------------------------------------------------------------------

// Implied value = TVL x category multiple x growth multiplier x maturity
// multiplier, rounded to a whole dollar and never below $1.
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  multiples: { byCategory: Map<string, CategoryMultiple>; global: number },
  model: ModelConstants,
): { implied: number; catMultiple: CategoryMultiple; growthPct: number; growthMult: number;
     maturityMult: number; age: number | null } {
  const age = ageDays(asOf, protocol.listed_at);
  const catMultiple = multipleFor(protocol.category, multiples);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age === null ? model.unknown_age_days : age;
  const cappedAge = Math.min(Math.max(ageForModel, 0), model.maturity_days);
  const maturityMult = model.maturity_floor + (cappedAge / model.maturity_days) * model.maturity_range;
  const implied = Math.max(
    1,
    Math.round(protocol.tvl_usd * catMultiple.multiple * growthMult * maturityMult),
  );
  return { implied, catMultiple, growthPct, growthMult, maturityMult, age };
}

// ---------------------------------------------------------------------------
// Pre-token and rankability
// ---------------------------------------------------------------------------

// A protocol counts as pre-token when it records no token at all.
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

// Categories that never rank: bridges, liquid staking and restaking, exchanges.
const RANK_EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

// Names that belong to an exchange rather than to a farmable protocol.
const EXCHANGE_PREFIXES = [
  'Binance',
  'Coinbase',
  'Bybit',
  'Kraken',
  'Bitget',
  'OKX',
  'Bitfinex',
  'Gemini',
];

// A protocol ranks when it is pre-token, its category is farmable, and its name
// is not a versioned, wrapped, or exchange-branded variant.
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) {
    return false;
  }
  if (p.category !== null && RANK_EXCLUDED_CATEGORIES.has(p.category)) {
    return false;
  }
  if (/(?:\s[Vv]\d+|\d+\.\d+)$/.test(p.name)) {
    return false;
  }
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) {
    return false;
  }
  for (const prefix of EXCHANGE_PREFIXES) {
    if (p.name.startsWith(prefix)) {
      return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Farm plan
// ---------------------------------------------------------------------------

// Renders one farm step as a single sentence with its cost and time attached.
export function stepText(step: FarmStep): string {
  let out = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
  if (out.length > 600) {
    out = out.slice(0, 596) + '...';
  }
  if (out.length < 20) {
    out += ' Hold the position and check the protocol\'s own page.';
  }
  return out;
}

// The chain a plan runs on: the protocol's first listed chain, or a fallback.
function chainOf(p: SnapshotProtocol): string {
  if (p.chains.length > 0) {
    return p.chains[0];
  }
  return 'its main chain';
}

// The capital one farm position needs, from the protocol's own TVL.
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5000000000) {
    return 250;
  }
  if (p.tvl_usd >= 1000000000) {
    return 150;
  }
  if (p.tvl_usd >= 100000000) {
    return 100;
  }
  return 50;
}

// How long to hold, from the protocol's age in days.
function holdDaysFor(age: number | null): number {
  if (age === null) {
    return 30;
  }
  if (age < 180) {
    return 60;
  }
  if (age < 365) {
    return 45;
  }
  return 30;
}

// Estimated gas for one ordinary transaction, by chain. These are estimates,
// never quotes; chains are stored lowercase.
const GAS_TIERS: { price: string; chains: string[] }[] = [
  { price: '$0.01', chains: ['solana'] },
  { price: '$0.02', chains: ['sui', 'aptos', 'sei', 'injective', 'near'] },
  { price: '$0.05', chains: ['hyperliquid', 'polygon', 'mode'] },
  { price: '$0.10', chains: ['gnosis', 'fantom', 'cronos', 'mantle', 'fraxtal', 'berachain'] },
  { price: '$0.20', chains: ['bsc', 'linea', 'scroll', 'blast'] },
  { price: '$0.30', chains: ['arbitrum', 'optimism', 'avalanche', 'zksync'] },
  { price: '$0.50', chains: ['base', 'tron'] },
  { price: '$8', chains: ['ethereum'] },
];

const CHAIN_GAS: Map<string, string> = new Map();
for (const tier of GAS_TIERS) {
  for (const chain of tier.chains) {
    CHAIN_GAS.set(chain, tier.price);
  }
}

// Gas estimate for one transaction on a chain; unknown chains cost $1.
export function gasFor(chain: string): string {
  const price = CHAIN_GAS.get(chain.toLowerCase());
  return price === undefined ? '$1' : price;
}

// The first action of the farm plan: put the capital to work in the protocol.
// The category is tested in a fixed order and the first match wins.
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const cat = (p.category === null ? '' : p.category).toLowerCase();
  const name = p.name;
  if (cat.includes('lend') || cat.includes('cdp') || cat.includes('collateral')) {
    return `Lend $${capital} of USDC through ${name} on ${chain} and keep the loan position open.`;
  }
  if (cat.includes('dex') || cat.includes('yield') || cat.includes('leveraged farm') || cat.includes('farm')) {
    return `Add $${capital} of liquidity to ${name}'s main pool on ${chain} and leave the position open.`;
  }
  if (cat.includes('bridge')) {
    return `Bridge $${capital} of USDC over to ${chain} with ${name}, then put the bridged funds to work inside its app.`;
  }
  if (cat.includes('staking') || cat.includes('restak')) {
    return `Stake $${capital} of the chain's staking asset through ${name} and hold on to the receipt.`;
  }
  if (cat.includes('perpetual') || cat.includes('derivative') || cat.includes('option')) {
    return `Post $${capital} of USDC as margin on ${name} and open one small hedge against it.`;
  }
  if (cat.includes('prediction')) {
    return `Fund ${name} with $${capital} and take one position on a market there.`;
  }
  if (cat.includes('curator') || cat.includes('allocator')) {
    return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares you receive.`;
  }
  if (cat.includes('stable')) {
    return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  }
  if (cat.includes('rwa')) {
    return `Mint $${capital} of the protocol's yield-bearing asset on ${chain} and hold it.`;
  }
  if (cat.includes('insurance')) {
    return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy in the wallet.`;
  }
  if (cat.includes('launchpad')) {
    return `Join one allocation round on ${name} with $${capital} and hold the allocation you get.`;
  }
  if (cat.includes('payment')) {
    return `Route $${capital} of payments through ${name} on ${chain} and keep the receipts.`;
  }
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

// The second action: a different, concrete use of the same protocol on the
// same chain, so the plan records two real interactions.
function secondActionFor(p: SnapshotProtocol, capital: number, chain: string, gas: string): FarmStep {
  const cat = (p.category === null ? '' : p.category).toLowerCase();
  const name = p.name;
  const second = Math.max(10, Math.round(capital / 5));
  if (cat.includes('lend') || cat.includes('cdp') || cat.includes('collateral')) {
    return {
      text: `Borrow $${second} of USDC against the collateral you supplied on ${name}, then pay it back a week later so the position shows borrowing as well as lending.`,
      cost: `about ${gas} of gas on ${chain} for the borrow and the repay`,
      time: '10 minutes, then a week to repay',
    };
  }
  if (cat.includes('dex') || cat.includes('yield') || cat.includes('leveraged farm') || cat.includes('farm')) {
    return {
      text: `Swap $${second} through ${name}'s main pool on ${chain} and put what comes out back into the same liquidity position.`,
      cost: `about ${gas} of gas on ${chain} for the swap`,
      time: '10 minutes',
    };
  }
  if (cat.includes('bridge')) {
    return {
      text: `Bridge $${second} back through ${name} to the chain you started on, so the round trip is recorded on both ends.`,
      cost: `about ${gas} of gas on ${chain} for the return bridge`,
      time: '15 minutes',
    };
  }
  if (cat.includes('staking') || cat.includes('restak')) {
    return {
      text: `Delegate another $${second} through ${name} to a second validator or operator on ${chain} and keep both receipts.`,
      cost: `about ${gas} of gas on ${chain} for the delegation`,
      time: '10 minutes',
    };
  }
  if (cat.includes('perpetual') || cat.includes('derivative') || cat.includes('option')) {
    return {
      text: `Close the hedge on ${name} and open a second small position the other way on ${chain}, leaving the margin in the account.`,
      cost: `about ${gas} of gas on ${chain} for the two trades`,
      time: '15 minutes',
    };
  }
  if (cat.includes('prediction')) {
    return {
      text: `Take a second $${second} position on a different ${name} market, so the account ends up with two settled outcomes.`,
      cost: `about ${gas} of gas on ${chain} for the position`,
      time: '10 minutes',
    };
  }
  if (cat.includes('curator') || cat.includes('allocator')) {
    return {
      text: `Put $${second} into a second ${name} vault on ${chain} that runs a different strategy, and keep both sets of shares.`,
      cost: `about ${gas} of gas on ${chain} for the deposit`,
      time: '10 minutes',
    };
  }
  if (cat.includes('stable')) {
    return {
      text: `Redeem $${second} of the stable asset back through ${name} on ${chain}, then mint it again, so both directions are on record.`,
      cost: `about ${gas} of gas on ${chain} for the redeem and the mint`,
      time: '15 minutes',
    };
  }
  if (cat.includes('rwa')) {
    return {
      text: `Sell $${second} of the yield asset on ${chain} and buy it back through ${name}, keeping the size of the position the same.`,
      cost: `about ${gas} of gas on ${chain} for the two trades`,
      time: '15 minutes',
    };
  }
  if (cat.includes('insurance')) {
    return {
      text: `Buy a second $${second} cover from ${name} on ${chain} against a different risk, and keep both policies in the same wallet.`,
      cost: `about ${gas} of gas on ${chain} for the cover`,
      time: '10 minutes',
    };
  }
  if (cat.includes('launchpad')) {
    return {
      text: `Stake $${second} in ${name}'s allocation pool on ${chain} to lift your tier for the next round.`,
      cost: `about ${gas} of gas on ${chain} for the stake`,
      time: '10 minutes',
    };
  }
  if (cat.includes('payment')) {
    return {
      text: `Send a second $${second} payment through ${name} on ${chain} to another address you control, and keep both receipts.`,
      cost: `about ${gas} of gas on ${chain} for the payment`,
      time: '10 minutes',
    };
  }
  return {
    text: `Make a second $${second} deposit into ${name} on ${chain} a week after the first, so the activity stretches across two weeks.`,
    cost: `about ${gas} of gas on ${chain} for the deposit`,
    time: '10 minutes',
  };
}

// The six-step farm plan for one protocol: a fresh wallet, the category action,
// a second interaction, the hold, the rewards check, and the farm log.
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = gasFor(chain);
  return [
    {
      text: 'Set up a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.',
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: actionFor(p, capital, chain),
      cost: `$${capital} of capital and about ${gas} of gas on ${chain}`,
      time: '15 minutes to set up',
    },
    secondActionFor(p, capital, chain, gas),
    {
      text: `Hold the position for at least ${hold} days so the activity lands in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open ${p.name}'s own points or rewards page, check the balance there, and claim only through the link that page publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: 'Write the wallet, the dates and every transaction into a farm log, so you can repeat the position or unwind it later.',
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

// ---------------------------------------------------------------------------
// Board assembly
// ---------------------------------------------------------------------------

// Scores every protocol the board keeps: rankable protocols, plus every
// watchlist slug even when the rankability rule would leave it out. The board
// is sorted by implied value descending, ties by slug ascending, ranks 1..n.
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const multiples = categoryMultiples(snapshot, model);
  const watchlist = new Set(snapshot.watchlist);
  const scored: BoardRow[] = [];
  for (const protocol of snapshot.protocols) {
    if (!isRankable(protocol) && !watchlist.has(protocol.slug)) {
      continue;
    }
    const result = impliedValue(protocol, snapshot.as_of, multiples, model);
    const steps = farmSteps(protocol, result.age).map(stepText);
    scored.push({
      rank: 0,
      slug: protocol.slug,
      name: protocol.name,
      category: protocol.category,
      chains: protocol.chains,
      tvl_usd: protocol.tvl_usd,
      change_7d: protocol.change_7d,
      mcap_usd: protocol.mcap_usd,
      listed_at: protocol.listed_at,
      gecko_id: protocol.gecko_id,
      symbol: protocol.symbol,
      token_status: 'pre-token',
      age_days: result.age,
      implied_value_usd: result.implied,
      model: {
        category_multiple: result.catMultiple.multiple,
        category_samples: result.catMultiple.samples,
        category_fallback: result.catMultiple.fallback,
        global_multiple: multiples.global,
        growth_pct: result.growthPct,
        growth_multiplier: Math.round(result.growthMult * 1e4) / 1e4,
        maturity_multiplier: Math.round(result.maturityMult * 1e4) / 1e4,
        age_days: result.age,
      },
      farm_steps: steps,
    });
  }
  scored.sort((a, b) => {
    if (a.implied_value_usd !== b.implied_value_usd) {
      return b.implied_value_usd - a.implied_value_usd;
    }
    if (a.slug < b.slug) return -1;
    if (a.slug > b.slug) return 1;
    return 0;
  });
  for (let i = 0; i < scored.length; i++) {
    scored[i].rank = i + 1;
  }
  return scored;
}

// The live-token protocols, kept apart from the ranking: the largest by market
// cap, shown with their market caps as facts.
export function liveRows(snapshot: Snapshot): LiveRow[] {
  const live = snapshot.protocols.filter(
    (p) => !isPreToken(p) && p.category !== 'CEX',
  );
  live.sort((a, b) => {
    const capA = a.mcap_usd === null ? 0 : a.mcap_usd;
    const capB = b.mcap_usd === null ? 0 : b.mcap_usd;
    if (capA !== capB) {
      return capB - capA;
    }
    if (a.tvl_usd !== b.tvl_usd) {
      return b.tvl_usd - a.tvl_usd;
    }
    if (a.slug < b.slug) return -1;
    if (a.slug > b.slug) return 1;
    return 0;
  });
  return live.slice(0, LIVE_ROWS).map((p) => ({
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    mcap_usd: p.mcap_usd,
    change_7d: p.change_7d,
  }));
}

// Flattens one board row into the dashboard's row shape.
export function radarRow(row: BoardRow, watchlist: Set<string>): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    watchlist: watchlist.has(row.slug),
    category_multiple: row.model.category_multiple,
    category_samples: row.model.category_samples,
    category_fallback: row.model.category_fallback,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
  };
}

// Builds the board and the dashboard dataset together.
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL):
  { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const multiples = categoryMultiples(snapshot, model);
  const watchlist = new Set(snapshot.watchlist);
  const rows = board.map((row) => radarRow(row, watchlist));
  const live = liveRows(snapshot);
  const early = rows.filter((row) => !row.watchlist).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    global_multiple: multiples.global,
    comparables: multiples.comparables,
    rows,
    live,
  };
  return { board, radar };
}

// ---------------------------------------------------------------------------
// Snapshot parsing and the board gate
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

// Parses and validates a snapshot document; throws SnapshotError on bad input.
export function parseSnapshot(text: string): Snapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot is not valid JSON');
  }
  if (!isRecord(parsed)) {
    throw new SnapshotError('snapshot must be a JSON object');
  }
  if (typeof parsed.as_of !== 'string') {
    throw new SnapshotError('snapshot.as_of must be a string');
  }
  if (typeof parsed.source !== 'string') {
    throw new SnapshotError('snapshot.source must be a string');
  }
  if (typeof parsed.floor_usd !== 'number' || !Number.isFinite(parsed.floor_usd)) {
    throw new SnapshotError('snapshot.floor_usd must be a finite number');
  }
  if (!Array.isArray(parsed.protocols)) {
    throw new SnapshotError('snapshot.protocols must be an array');
  }
  if (!isStringArray(parsed.watchlist)) {
    throw new SnapshotError('snapshot.watchlist must be an array of strings');
  }
  const protocols: SnapshotProtocol[] = [];
  for (const raw of parsed.protocols) {
    if (!isRecord(raw)) {
      throw new SnapshotError('each protocol must be a JSON object');
    }
    if (typeof raw.slug !== 'string' || typeof raw.name !== 'string') {
      throw new SnapshotError('each protocol needs a string slug and name');
    }
    if (raw.category !== null && typeof raw.category !== 'string') {
      throw new SnapshotError('protocol category must be a string or null');
    }
    if (!isStringArray(raw.chains)) {
      throw new SnapshotError('protocol chains must be an array of strings');
    }
    if (typeof raw.tvl_usd !== 'number' || !Number.isFinite(raw.tvl_usd)) {
      throw new SnapshotError('protocol tvl_usd must be a finite number');
    }
    for (const field of ['change_7d', 'mcap_usd'] as const) {
      const value = raw[field];
      if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) {
        throw new SnapshotError(`protocol ${field} must be a number or null`);
      }
    }
    for (const field of ['listed_at', 'gecko_id', 'symbol'] as const) {
      const value = raw[field];
      if (value !== null && typeof value !== 'string') {
        throw new SnapshotError(`protocol ${field} must be a string or null`);
      }
    }
    protocols.push({
      slug: raw.slug,
      name: raw.name,
      category: raw.category as string | null,
      chains: raw.chains,
      tvl_usd: raw.tvl_usd,
      change_7d: raw.change_7d as number | null,
      mcap_usd: raw.mcap_usd as number | null,
      listed_at: raw.listed_at as string | null,
      gecko_id: raw.gecko_id as string | null,
      symbol: raw.symbol as string | null,
    });
  }
  return {
    as_of: parsed.as_of,
    source: parsed.source,
    floor_usd: parsed.floor_usd,
    protocols,
    watchlist: parsed.watchlist as string[],
  };
}

// The board gate: returns a reason the board is refused, or null when it passes.
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const onBoard = new Set<string>();
  for (const row of board) {
    onBoard.add(row.slug);
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd <= 0) {
      return `row ${row.slug} has an implied value that is not a positive safe integer`;
    }
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `row ${row.slug} has ${row.farm_steps.length} farm steps`;
    }
    for (const step of row.farm_steps) {
      if (step.length < 20 || step.length > 600) {
        return `row ${row.slug} has a farm step of ${step.length} characters`;
      }
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!onBoard.has(slug)) {
      return `watchlist slug ${slug} is missing from the board`;
    }
  }
  for (let i = 0; i < board.length; i++) {
    if (board[i].rank !== i + 1) {
      return 'ranks are not exactly 1..n';
    }
  }
  for (let i = 1; i < board.length; i++) {
    if (board[i].implied_value_usd > board[i - 1].implied_value_usd) {
      return `row ${board[i].slug} outranks the row above it`;
    }
  }
  if (board.length > 0 && board.every((row) => row.implied_value_usd === board[0].implied_value_usd)) {
    return 'all rows share one implied value';
  }
  return null;
}

// Serialises the dashboard dataset as one line the page can load.
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
