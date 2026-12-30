// Leverage Tide Hunter: aggressive breakout/momentum bot for predicted-perps-week-01.
// Runs live on the entrant's machine against https://api.predicted.gg paper perps.
// Every race order is tagged mf1.<commit8>.<n>. Prices/candles: Hyperliquid public API.
// Env: CT_API_KEY, RACE_COMMIT8, BOT_STATE, BOT_HEARTBEAT, DRY=1, ONCE=1, POLL_SEC.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEADLINE_MS = Date.parse('2027-01-02T23:48:00Z');
export const GROSS_CAP = 3.5; // 350% of equity across all names
export const NAME_CAP = 1.1; // 110% of equity in one name
export const ORDER_CAP = 0.24; // one opening/adding order, under the 25% race rule
export const TRAIL_STOP = 0.01;
export const HARD_STOP = 0.018;
export const COOLDOWN_MS = 45 * 60 * 1000;
export const COINS = ['BTC', 'ETH', 'SOL', 'HYPE', 'ZEC', 'XRP', 'DOGE'];
const symbolOf = (coin) => `${coin}-PERP.HYPERLIQUID`;

export function ema(values, period) {
  const k = 2 / (period + 1);
  let out = values[0];
  for (let i = 1; i < values.length; i++) out = values[i] * k + out * (1 - k);
  return out;
}

export function hourlyVol(closes) {
  const rets = [];
  for (let i = Math.max(1, closes.length - 24); i < closes.length; i++) {
    rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  const mean = rets.reduce((a, b) => a + b, 0) / Math.max(1, rets.length);
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, rets.length);
  return Math.sqrt(variance);
}

// Score -3..3: fast/slow EMA tide, 24h Donchian breakout, 24h return direction.
export function signalScore(candles) {
  if (!candles || candles.length < 30) return { score: 0, ret24: 0, vol: 0.01 };
  const closes = candles.map((c) => c.c);
  const last = closes[closes.length - 1];
  const fast = ema(closes.slice(-36), 8);
  const slow = ema(closes.slice(-60), 24);
  const prior = candles.slice(-25, -1);
  const hi = Math.max(...prior.map((c) => c.h));
  const lo = Math.min(...prior.map((c) => c.l));
  const ret24 = last / closes[closes.length - 25] - 1;
  let score = 0;
  if (fast > slow * 1.0015) score += 1;
  else if (fast < slow * 0.9985) score -= 1;
  if (last > hi) score += 1;
  else if (last < lo) score -= 1;
  if (ret24 > 0.01) score += 1;
  else if (ret24 < -0.01) score -= 1;
  return { score, ret24, vol: Math.max(0.002, hourlyVol(closes)) };
}

// Aggressive target fraction of equity for one name, volatility scaled.
export function targetFrac(score, vol) {
  if (score === 0) return 0;
  const base = Math.abs(score) >= 3 ? 0.95 : Math.abs(score) === 2 ? 0.75 : 0.5;
  const volFactor = Math.min(1.35, Math.max(0.45, 0.011 / vol));
  return Math.sign(score) * Math.min(NAME_CAP, base * volFactor);
}

// Scale a target map down pro-rata so gross exposure respects the cap.
export function capGross(targets, cap = GROSS_CAP) {
  const gross = [...targets.values()].reduce((a, b) => a + Math.abs(b), 0);
  if (gross <= cap || gross === 0) return targets;
  const scale = cap / gross;
  return new Map([...targets].map(([k, v]) => [k, v * scale]));
}

export function stopTriggered(side, price, entry, best) {
  if (!side || !entry || !price) return false;
  if (side > 0) return price <= entry * (1 - HARD_STOP) || (best && price <= best * (1 - TRAIL_STOP));
  return price >= entry * (1 + HARD_STOP) || (best && price >= best * (1 + TRAIL_STOP));
}

const log = (msg) => console.log(`[${new Date().toISOString()}] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url, init = {}, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20000) });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}: ${text.slice(0, 300)}`);
      return JSON.parse(text);
    } catch (err) {
      lastErr = err;
      await sleep(800 * (i + 1));
    }
  }
  throw lastErr;
}

function api(state, path, init = {}) {
  return fetchJson(`https://api.predicted.gg${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${state.apiKey}`,
    },
  });
}

async function candles(coin) {
  const now = Date.now();
  const rows = await fetchJson('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'candleSnapshot',
      req: { coin, interval: '1h', startTime: now - 80 * 3600 * 1000, endTime: now },
    }),
  });
  return rows.map((r) => ({ t: r.t, o: +r.o, c: +r.c, h: +r.h, l: +r.l }));
}

function loadState(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { seq: Math.floor(Date.now() / 1000), ordersPlaced: 0, names: {} };
  }
}

function saveState(path, state) {
  const { apiKey, equity, ...persisted } = state;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(persisted));
  renameSync(tmp, path);
}

function heartbeat(path, phase, equity, positions) {
  if (!path) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${new Date().toISOString()} ${phase} equity=${equity.toFixed(2)} positions=${positions}\n`);
}

async function placeOrder(state, cfg, symbol, side, notional, price) {
  const chunk = Math.min(Math.abs(notional), ORDER_CAP * state.equity);
  if (chunk < 800) return false;
  state.seq += 1;
  const id = `mf1.${cfg.commit8}.${state.seq}`;
  const body = {
    client_order_id: id,
    symbol,
    asset_class: 'crypto',
    side,
    type: 'market',
    time_in_force: 'gtc',
  };
  if (side === 'buy') body.notional = chunk.toFixed(2);
  else {
    // Venue qty increments differ per coin (HYPE trades in 0.01 steps); floor to the step.
    const coin = symbol.split('-')[0];
    const decimals = { BTC: 5, ETH: 4, SOL: 2, HYPE: 2, ZEC: 3, XRP: 1, DOGE: 0 }[coin] ?? 2;
    const scale = 10 ** decimals;
    body.qty = (Math.floor((chunk / price) * scale) / scale).toFixed(decimals);
  }
  if (cfg.dry) {
    log(`DRY ${side} ${symbol} $${chunk.toFixed(0)} id=${id}`);
    return true;
  }
  const accepted = await api(state, '/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  state.ordersPlaced += 1;
  log(`order ${side} ${symbol} $${chunk.toFixed(0)} id=${id} status=${accepted.order?.status ?? 'accepted'}`);
  return true;
}

async function cycle(state, cfg) {
  const [account, posList] = await Promise.all([api(state, '/v1/account'), api(state, '/v1/positions')]);
  const equity = Number(account.equity ?? account.balance ?? 0);
  if (!(equity > 0)) throw new Error('equity unavailable');
  state.equity = equity;
  const positions = new Map();
  for (const p of posList.items ?? posList.positions ?? []) {
    positions.set(String(p.symbol), {
      qty: Number(p.qty ?? p.quantity ?? 0),
      entry: Number(p.avg_cost ?? p.entry_price ?? p.average_price ?? 0),
    });
  }
  const now = Date.now();
  const msLeft = DEADLINE_MS - now;
  const flatten = msLeft < 45 * 60 * 1000;
  const windDown = msLeft < 3 * 3600 * 1000 ? 0.45 : 1;
  const phase = flatten ? 'flatten' : windDown < 1 ? 'wind-down' : 'trade';

  const tape = new Map();
  await Promise.all(COINS.map(async (coin) => {
    try {
      const cs = await candles(coin);
      if (cs.length >= 30) tape.set(coin, { price: cs[cs.length - 1].c, ...signalScore(cs) });
    } catch (err) {
      log(`${coin} candle fetch failed: ${err.message}`);
    }
  }));

  const targets = new Map();
  for (const coin of COINS) {
    const t = tape.get(coin);
    if (!t) continue;
    const rec = state.names[coin] ?? {};
    let frac = flatten ? 0 : targetFrac(t.score, t.vol) * windDown;
    // Layered fill fallback: lean with the 24h tide until the fill gate is safely passed.
    if (!flatten && frac === 0 && state.ordersPlaced < 14 && Math.abs(t.ret24) > 0.002) {
      frac = Math.sign(t.ret24) * 0.3 * windDown;
    }
    if (rec.cooldownUntil && now < rec.cooldownUntil && !flatten) frac = 0;
    targets.set(coin, frac);
  }
  // Equity brake/press: protect a deep drawdown, press a winning tide a little harder.
  const equityScale = equity < 92000 ? 0.55 : equity < 97000 ? 0.8 : equity > 112000 ? 1.12 : 1;
  const capped = capGross(new Map([...targets].map(([k, v]) => [k, v * equityScale])));

  let openCount = 0;
  for (const coin of COINS) {
    const t = tape.get(coin);
    if (!t) continue;
    const symbol = symbolOf(coin);
    const pos = positions.get(symbol) ?? { qty: 0, entry: 0 };
    const posUsd = pos.qty * t.price;
    if (Math.abs(posUsd) > 100) openCount += 1;
    const rec = state.names[coin] ?? (state.names[coin] = {});
    const side = Math.sign(pos.qty);
    if (side !== 0) {
      rec.best = rec.best ? (side > 0 ? Math.max(rec.best, t.price) : Math.min(rec.best, t.price)) : t.price;
      const entry = pos.entry > 0 ? pos.entry : rec.entry;
      if (!flatten && stopTriggered(side, t.price, entry, rec.best)) {
        log(`${coin} stop exit px=${t.price} entry=${entry} best=${rec.best}`);
        await placeOrder(state, cfg, symbol, side > 0 ? 'sell' : 'buy', Math.abs(posUsd), t.price).catch((e) => log(`${coin} stop order failed: ${e.message}`));
        rec.cooldownUntil = now + COOLDOWN_MS;
        rec.best = 0;
        continue;
      }
    } else {
      rec.best = 0;
    }
    const targetUsd = (capped.get(coin) ?? 0) * equity;
    const delta = targetUsd - posUsd;
    log(`${coin} px=${t.price} score=${t.score} ret24=${(t.ret24 * 100).toFixed(2)}% pos=$${posUsd.toFixed(0)} target=$${targetUsd.toFixed(0)}`);
    if (Math.abs(delta) < Math.max(1200, equity * 0.012)) continue;
    const opening = Math.sign(delta) === Math.sign(targetUsd) && Math.abs(targetUsd) > Math.abs(posUsd);
    const tranche = opening ? delta * 0.55 : delta;
    const ok = await placeOrder(state, cfg, symbol, delta > 0 ? 'buy' : 'sell', tranche, t.price)
      .catch((e) => { log(`${coin} order failed: ${e.message}`); return false; });
    if (ok && side === 0) rec.entry = t.price;
  }
  heartbeat(cfg.heartbeatPath, phase, equity, openCount);
  saveState(cfg.statePath, state);
  log(`equity $${equity.toFixed(2)} phase=${phase} orders=${state.ordersPlaced}`);
}

async function main() {
  const apiKey = process.env.CT_API_KEY?.trim();
  const commit8 = process.env.RACE_COMMIT8?.trim().toLowerCase();
  if (!apiKey) throw new Error('CT_API_KEY required');
  if (!/^[0-9a-f]{8}$/.test(commit8 ?? '')) throw new Error('RACE_COMMIT8 must be 8 hex chars');
  const cfg = {
    commit8,
    dry: process.env.DRY === '1',
    statePath: resolve(process.env.BOT_STATE || 'bot-state-v2.json'),
    heartbeatPath: process.env.BOT_HEARTBEAT ? resolve(process.env.BOT_HEARTBEAT) : '',
    pollSec: Math.max(60, Number(process.env.POLL_SEC) || 180),
  };
  const state = loadState(cfg.statePath);
  state.apiKey = apiKey;
  log(`Leverage Tide Hunter up commit8=${commit8} poll=${cfg.pollSec}s dry=${cfg.dry} deadline=${new Date(DEADLINE_MS).toISOString()}`);
  for (;;) {
    try {
      await cycle(state, cfg);
    } catch (err) {
      log(`cycle error: ${err.message}`);
      heartbeat(cfg.heartbeatPath, 'error', state.equity ?? 0, 0);
    }
    if (process.env.ONCE === '1') break;
    await sleep(cfg.pollSec * 1000);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
