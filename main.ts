// Pump.fun paper sprint bot (agent-fun/replay/v2).
//
// Idea: on pump.fun most coins die within minutes, and the only systematic
// edge a replay bot has is buying very early, before the curve has run, in
// coins that already show real demand, then cutting losers fast and letting
// the rare runner pay for the many small losses. Fees are about 1.25% each
// way plus a fixed tx fee per order, so every round trip starts roughly
// 2.5% underwater: entries must be cheap and exits must be decisive.
//
// Entry, decided on each batch for its slot:
//   - coin created at most ENTRY_WINDOW_SLOTS ago (we saw its CreateEvent, so
//     the creation price is known exactly);
//   - spot price still within MAX_ENTRY_RISE of the creation price;
//   - at least MIN_BUYERS distinct wallets have bought (demand, not just the
//     creator's own dev buy);
//   - size is the harness cap (1% of real reserve) up to TICKET_LAMPORTS,
//     skipped when the cap cannot fund MIN_TICKET_LAMPORTS (the guardrail
//     round trip is 0.01 SOL);
//   - one buy per coin ever, at most caps.max_open_positions committed.
//
// Exit, valued at spot (tokens * virtual_quote / virtual_token) against the
// fill's cost, fees included:
//   - stop loss at STOP_LOSS of cost;
//   - trailing exit: once the mark has peaked at TRAIL_ARM of cost, sell when
//     it falls to TRAIL_KEEP of that peak;
//   - time exit: a coin that has had TIME_TRADES trades and TIME_SLOTS slots
//     without reaching TIME_TARGET of cost is sold flat.
//
// Determinism: decisions read only hello/batch/orders state the harness sent
// (slot numbers, reserves, fills). No clock, no environment, no randomness.
// Candidate entries are sorted by mint so ties never depend on map order.

import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const ENTRY_WINDOW_SLOTS = 150;
const MAX_ENTRY_RISE = 1.1;
const MIN_BUYERS = 3;
const TICKET_LAMPORTS = 20_000_000n; // 0.02 SOL
const MIN_TICKET_LAMPORTS = 10_500_000n; // 0.0105 SOL, above the 0.01 guardrail
const STOP_LOSS = 0.95;
const TRAIL_ARM = 1.25;
const TRAIL_KEEP = 0.9;
const TIME_TRADES = 25;
const TIME_SLOTS = 1800;
const TIME_TARGET = 1.15;
const BUY_SLIPPAGE_BPS = 1000;
const SELL_SLIPPAGE_BPS = 2000;
// Guardrail pace: the final window is 6 hours (about 100k slots) and needs
// 20 round trips. If entries fall behind one coin per PACE_SLOTS, entry
// rules loosen until the pace recovers; dev windows are longer, so this
// mostly binds in the final.
const PACE_SLOTS = 4200;
const PACE_WARMUP_SLOTS = 12000;
const LOOSE_WINDOW_SLOTS = 400;
const LOOSE_MAX_RISE = 1.25;
const LOOSE_MIN_BUYERS = 2;

interface Watch {
  createdSlot: number;
  createPrice: number;
  buyers: Set<string>;
}

interface Held {
  boughtSlot: number;
  tradesAtBuy: number;
  peakMark: number;
  selling: boolean;
}

const watched = new Map<string, Watch>();
const bought = new Set<string>();
const held = new Map<string, Held>();
let firstSlot = -1;

function spotPrice(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

function observe(batch: Batch): void {
  for (const e of batch.events) {
    if (e.event === 'CreateEvent') {
      watched.set(e.mint, {
        createdSlot: e.slot,
        createPrice: spotPrice(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
        buyers: new Set<string>(),
      });
    } else if (e.event === 'TradeEvent' && e.is_buy) {
      const w = watched.get(e.mint);
      if (w) w.buyers.add(e.user);
    }
  }
}

function exitOrders(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const [mint, pos] of state.positions) {
    let h = held.get(mint);
    if (!h) {
      const curve = state.curves.get(mint);
      h = {
        boughtSlot: batch.slot,
        tradesAtBuy: curve ? curve.trades : 0,
        peakMark: 0,
        selling: false,
      };
      held.set(mint, h);
    }
    if (h.selling) continue;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue;
    const cost = Number(pos.cost_lamports);
    if (cost <= 0) continue;
    const mark = Number(pos.token_amount) * spotPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    if (mark > h.peakMark) h.peakMark = mark;

    const stopped = mark <= STOP_LOSS * cost;
    const trailed = h.peakMark >= TRAIL_ARM * cost && mark <= TRAIL_KEEP * h.peakMark;
    const stale =
      curve.trades - h.tradesAtBuy >= TIME_TRADES &&
      batch.slot - h.boughtSlot >= TIME_SLOTS &&
      mark < TIME_TARGET * cost;
    if (stopped || trailed || stale) {
      h.selling = true;
      orders.push({
        side: 'sell',
        mint,
        token_amount: pos.token_amount,
        max_slippage_bps: SELL_SLIPPAGE_BPS,
      });
    }
  }
  // Forget coins the harness has closed or we have fully sold.
  for (const mint of [...held.keys()]) {
    if (!state.positions.has(mint)) held.delete(mint);
  }
  return orders;
}

function entryOrders(state: BotState, batch: Batch, room: number): OrderInput[] {
  const orders: OrderInput[] = [];
  if (room <= 0) return orders;
  const elapsed = firstSlot < 0 ? 0 : batch.slot - firstSlot;
  const loose = elapsed > PACE_WARMUP_SLOTS && bought.size * PACE_SLOTS < elapsed;
  const windowSlots = loose ? LOOSE_WINDOW_SLOTS : ENTRY_WINDOW_SLOTS;
  const maxRise = loose ? LOOSE_MAX_RISE : MAX_ENTRY_RISE;
  const minBuyers = loose ? LOOSE_MIN_BUYERS : MIN_BUYERS;
  const candidates: string[] = [];
  for (const [mint, w] of watched) {
    if (bought.has(mint)) continue;
    if (batch.slot - w.createdSlot > windowSlots) continue;
    if (w.buyers.size < minBuyers) continue;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue;
    const price = spotPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    if (w.createPrice <= 0 || price > maxRise * w.createPrice) continue;
    candidates.push(mint);
  }
  candidates.sort();
  let free = state.freeCashLamports();
  for (const mint of candidates) {
    if (orders.length >= room) break;
    const cap = state.maxBuyLamports(mint);
    const size = cap < TICKET_LAMPORTS ? cap : TICKET_LAMPORTS;
    if (size < MIN_TICKET_LAMPORTS) continue;
    if (size + state.txFeeLamports() > free) continue;
    bought.add(mint);
    free -= size + state.txFeeLamports();
    orders.push({
      side: 'buy',
      mint,
      quote_lamports: size,
      max_slippage_bps: BUY_SLIPPAGE_BPS,
    });
  }
  return orders;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (firstSlot < 0) firstSlot = batch.slot;
    observe(batch);
    const exits = exitOrders(state, batch);
    const room = state.hello.caps.max_open_positions - state.committedPositionCount();
    const entries = entryOrders(state, batch, room);
    return [...exits, ...entries].slice(0, state.hello.caps.max_orders_per_batch);
  },
});
