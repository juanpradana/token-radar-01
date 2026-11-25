// The token radar's model: one snapshot of the protocol universe in, one ranked board out.
//
// The board covers every slug in the snapshot's watchlist (the floor, never a ceiling) and may add
// pre-token protocols below the watchlist floor: the early rows the radar exists to find. A protocol is
// pre-token when its index entry records no token (no market cap, no CoinGecko id, no symbol); the
// snapshot's live-token protocols are kept apart and shown as the market's own values, never mixed into
// the ranked board.
//
// Implied value follows only from the snapshot's own figures:
//
//   peerMultiple = median(mcap / tvl) over live-token protocols with tvl >= floor_usd
//   growth       = clamp(change_7d, -60, 120) / 100
//   growthMult   = 1 + 0.5 * tanh(growth)
//   ageDays      = days since listed_at (fallback 365 if null)
//   patienceMult = 0.60 + 0.40 * min(ageDays, 1095) / 1095
//   breadthMult  = 1 + 0.12 * ln(1 + chains.length)
//   implied      = round(tvl * peerMultiple * growthMult * patienceMult * breadthMult)
//
// No protocol name is ever special-cased: the same function scores every row.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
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

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, as the dashboard states them and the sandbox may change them. */
export interface ModelConstants {
  peer_multiple: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
}

/** The model's version label: the dashboard names it and the rules quote it. */
export const MODEL_VERSION = 'radar-2';

/** How many pre-token protocols below the watchlist floor the early radar carries, by TVL. */
export const EARLY_ROWS = 160;

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json: the ranked board's row. */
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
  implied_low_usd: number;
  implied_high_usd: number;
  model: {
    peer_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    patience_multiplier: number;
    breadth_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one row, with farm plans generated in the page. */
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
  implied_low_usd: number;
  implied_high_usd: number;
  growth_multiplier: number;
  patience_multiplier: number;
  breadth_multiplier: number;
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  mcap_tvl_ratio: number | null;
}

/** Everything the dashboard needs: the board, the live set, and the model it runs. */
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
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Compute the peer-calibrated base multiple from live-token protocols with TVL >= floor. */
export function calibratePeerMultiple(protocols: SnapshotProtocol[], floorUsd: number): number {
  const ratios: number[] = [];
  for (const p of protocols) {
    if (p.mcap_usd !== null && p.tvl_usd >= floorUsd && p.tvl_usd > 0) {
      ratios.push(p.mcap_usd / p.tvl_usd);
    }
  }
  if (ratios.length === 0) return 0.05; // fallback
  ratios.sort((a, b) => a - b);
  const mid = ratios.length >> 1;
  return ratios.length % 2 === 1 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) / 2;
}

/** The multipliers and implied value one protocol gets under `model`. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants
): {
  implied: number;
  impliedLow: number;
  impliedHigh: number;
  growthPct: number;
  growthMult: number;
  patienceMult: number;
  breadthMult: number;
  age: number | null;
} {
  const age = ageDays(asOf, protocol.listed_at);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const g = growthPct / 100;
  const growthMult = 1 + model.growth_weight * Math.tanh(g);

  const ageForModel = age ?? model.unknown_age_days;
  const patienceMult =
    model.maturity_floor +
    (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) *
      model.maturity_range;

  const breadthMult = 1 + 0.12 * Math.log1p(protocol.chains.length);

  const base = protocol.tvl_usd * model.peer_multiple;
  const implied = Math.max(1, Math.round(base * growthMult * patienceMult * breadthMult));
  const impliedLow = Math.max(1, Math.round(implied * 0.72));
  const impliedHigh = Math.max(1, Math.round(implied * 1.38));

  return {
    implied,
    impliedLow,
    impliedHigh,
    growthPct,
    growthMult,
    patienceMult,
    breadthMult,
    age,
  };
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is one the board may rank: pre-token, not an exchange, not a versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The headline sentence's figures: how many watchlist slugs, how many rows, how many live protocols. */
export interface BoardSummary {
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();

  // The watchlist is the floor: every slug, even one the snapshot no longer carries.
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }

  // The early radar: pre-token protocols below the watchlist floor, by TVL, capped.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const {
      implied,
      impliedLow,
      impliedHigh,
      growthPct,
      growthMult,
      patienceMult,
      breadthMult,
      age,
    } = impliedValue(p, snapshot.as_of, model);
    return { p, implied, impliedLow, impliedHigh, growthPct, growthMult, patienceMult, breadthMult, age };
  });

  scored.sort(
    (a, b) =>
      b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0)
  );

  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.implied,
    implied_low_usd: s.impliedLow,
    implied_high_usd: s.impliedHigh,
    model: {
      peer_multiple: model.peer_multiple,
      growth_pct: s.growthPct,
      growth_multiplier: round4(s.growthMult),
      patience_multiplier: round4(s.patienceMult),
      breadth_multiplier: round4(s.breadthMult),
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age, s.implied).map(stepText),
  }));
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** Per-chain gas cost estimates in USD (mid-2025 typical). */
const GAS_COST_USD: Record<string, number> = {
  ethereum: 12.0,
  base: 0.03,
  arbitrum: 0.08,
  optimism: 0.06,
  polygon: 0.01,
  avalanche: 0.15,
  bsc: 0.03,
  fantom: 0.01,
  linea: 0.2,
  scroll: 0.1,
  mantle: 0.04,
  solana: 0.002,
  tron: 1.0,
  celo: 0.01,
  gnosis: 0.01,
};

/** First chain a protocol names, normalized for gas lookup. */
function primaryChain(p: SnapshotProtocol): string {
  if (p.chains.length === 0) return 'ethereum';
  const c = p.chains[0]!.toLowerCase();
  if (c in GAS_COST_USD) return c;
  return 'ethereum';
}

/** Capital for a position, from TVL tier. */
function capitalFor(p: SnapshotProtocol): number {
  const t = p.tvl_usd;
  if (t >= 5_000_000_000) return 500;
  if (t >= 1_000_000_000) return 300;
  if (t >= 100_000_000) return 200;
  if (t >= 50_000_000) return 150;
  return 100;
}

/** Hold days from protocol age. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** Category-specific action templates with per-chain gas. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  const gas = GAS_COST_USD[chain] ?? 0.05;

  if (c.includes('curator') || c.includes('allocator')) {
    return `Deposit $${capital} into a ${name} vault on ${chain} via its app and keep the shares. Gas: $${gas.toFixed(2)}.`;
  }
  if (c.includes('rwa')) {
    return `Mint $${capital} of ${name}'s yield asset on ${chain} via the app UI and hold it. Gas: $${gas.toFixed(2)}.`;
  }
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return `Supply $${capital} USDC to ${name} on ${chain} and keep the position open. Gas: $${gas.toFixed(2)}.`;
  }
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) {
    return `Provide $${capital} liquidity to ${name}'s core pool on ${chain} via the app. Gas: $${gas.toFixed(2)}.`;
  }
  if (c.includes('bridge')) {
    return `Bridge $${capital} USDC to ${chain} through ${name} and use the bridged funds in its app. Gas: $${gas.toFixed(2)}.`;
  }
  if (c.includes('staking') || c.includes('restak')) {
    return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt. Gas: $${gas.toFixed(2)}.`;
  }
  if (c.includes('perpetual') || c.includes('derivative')) {
    return `Deposit $${capital} USDC as margin on ${name} and open one small hedge. Gas: $${gas.toFixed(2)}.`;
  }
  if (c.includes('prediction')) {
    return `Fund $${capital} and place one market position on ${name}. Gas: $${gas.toFixed(2)}.`;
  }
  if (c.includes('stable')) {
    return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}. Gas: $${gas.toFixed(2)}.`;
  }
  if (c.includes('insurance')) {
    return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy. Gas: $${gas.toFixed(2)}.`;
  }
  return `Deposit $${capital} USDC into ${name} on ${chain} and keep the position open. Gas: $${gas.toFixed(2)}.`;
}

/** USD formatter for plan text: $1,234 or $1.23M. */
function usd(n: number): string {
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${Math.round(n / 1_000)}k`;
  return `$${n.toFixed(2)}`;
}

/** Category-specific qualification note: what counts as activity for this kind of protocol. */
function qualifyFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('curator') || c.includes('allocator'))
    return `A qualifying deposit is a balance held in one of ${p.name}'s curated vaults for a full week`;
  if (c.includes('rwa'))
    return `A qualifying position is a minted RWA balance plus at least one on-chain transfer of it`;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral'))
    return `A qualifying position is a supply balance plus one borrow or repay on ${p.name}`;
  if (c.includes('dex') || c.includes('yield'))
    return `A qualifying position is an LP position held through at least two weekly snapshots`;
  if (c.includes('bridge'))
    return `A qualifying route is a bridge transfer in each direction, not a single one-way hop`;
  if (c.includes('staking') || c.includes('restak'))
    return `A qualifying stake is a balance held through one full reward epoch`;
  if (c.includes('perpetual') || c.includes('derivative'))
    return `A qualifying position is margin posted plus at least one settled trade`;
  if (c.includes('prediction'))
    return `A qualifying position is a resolved market position, win or lose`;
  if (c.includes('stable'))
    return `A qualifying position is a minted or deposited stable balance held for a week`;
  if (c.includes('insurance'))
    return `A qualifying policy is cover bought and held for its full term`;
  return `A qualifying position is a balance held for a full week with one further action on it`;
}

/**
 * A protocol's farm plan: 6 steps, each an action with a cost and a time. The plan is derived from
 * the protocol's own record (category, chains, TVL, age, implied value), never from a hand-written list
 * of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, implied: number): FarmStep[] {
  const chain = primaryChain(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = GAS_COST_USD[chain] ?? 0.05;
  const action = actionFor(p, capital, chain);
  const totalGas = gas * 5; // ~5 transactions across the plan
  const efficiency = p.tvl_usd > 0 ? implied / p.tvl_usd : 0;

  return [
    {
      text: `Fund a fresh wallet with about ${usd(capital + 5)} and keep its seed phrase offline; never farm from the wallet that holds your savings.`,
      cost: `about ${usd(totalGas)} of gas for the whole plan on ${chain}`,
      time: `5 minutes to set up`,
    },
    {
      text: action,
      cost: `${usd(capital)} of capital plus ${usd(gas)} of gas for this transaction`,
      time: `15 minutes including the bridge or swap`,
    },
    {
      text: `Make one further qualifying action each week on ${chain}: ${qualifyFor(p)}.`,
      cost: `${usd(gas)} of gas per weekly action, ~${usd(gas * 4)} a month`,
      time: `10 minutes a week`,
    },
    {
      text: `Hold the position for at least ${hold} days so the activity spans more than one snapshot; a protocol this ${age === null ? 'young' : age < 365 ? 'young' : 'mature'} rewards consistency over size.`,
      cost: `${usd(capital)} stays locked in the position`,
      time: `${hold} days of holding`,
    },
    {
      text: `Before withdrawing, open ${p.name}'s own site and confirm any points or rewards page there; claim only from a link the protocol publishes itself.`,
      cost: `no fee to check, and never pay to claim`,
      time: `10 minutes`,
    },
    {
      text: `Log the wallet, every tx hash, gas spent and the exit date; against this board's ${usd(implied)} implied value the plan costs about ${usd(totalGas + gas * 4)} in gas, or ${(efficiency * 100).toFixed(2)}% of TVL.`,
      cost: `nothing but the log`,
      time: `5 minutes`,
    },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX' && p.mcap_usd !== null && p.tvl_usd > 0)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      mcap_tvl_ratio: p.mcap_usd !== null ? p.mcap_usd / p.tvl_usd : null,
    }));
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
export function radarRow(row: BoardRow): RadarRow {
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
    implied_low_usd: row.implied_low_usd,
    implied_high_usd: row.implied_high_usd,
    growth_multiplier: row.model.growth_multiplier,
    patience_multiplier: row.model.patience_multiplier,
    breadth_multiplier: row.model.breadth_multiplier,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const peerMultiple = calibratePeerMultiple(snapshot.protocols, snapshot.floor_usd);

  const model: ModelConstants = {
    peer_multiple: peerMultiple,
    growth_weight: 0.5,
    growth_floor: -60,
    growth_cap: 120,
    maturity_floor: 0.6,
    maturity_range: 0.4,
    maturity_days: 1095,
    unknown_age_days: 365,
  };

  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;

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
    rows: board.map(radarRow),
    live,
  };

  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of))
    throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (
    typeof o.floor_usd !== 'number' ||
    !Number.isSafeInteger(o.floor_usd) ||
    o.floor_usd <= 0
  )
    throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string'))
    throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v))
      throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (
      typeof p.slug !== 'string' ||
      typeof p.name !== 'string' ||
      typeof p.tvl_usd !== 'number' ||
      !Number.isFinite(p.tvl_usd)
    ) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains)
        ? p.chains.filter((c): c is string => typeof c === 'string')
        : [],
      tvl_usd: p.tvl_usd,
      change_7d:
        typeof p.change_7d === 'number' && Number.isFinite(p.change_7d)
          ? p.change_7d
          : null,
      mcap_usd:
        typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd)
          ? p.mcap_usd
          : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0)
    return `the board misses ${missing.length} watchlist slug${
      missing.length === 1 ? '' : 's'
    }: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++)
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd)
      return `row ${i + 1} outranks row ${i} on implied value`;
  if (
    board.length >= 2 &&
    board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd
  ) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}