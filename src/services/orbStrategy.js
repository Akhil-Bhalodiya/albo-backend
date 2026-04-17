/**
 * Strategy: 15-Minute Opening Range Breakout (ORB)
 *
 * Rules:
 * - Use the FIRST 15-min candle of the day (09:15–09:30 IST) to set High/Low levels
 * - If any subsequent candle CLOSES above the 15min High → BUY CE at ATM strike of that close
 * - If any subsequent candle CLOSES below the 15min Low  → BUY PE at ATM strike of that close
 * - Stop Loss for CE: any candle closes below the 15min High (breakout level)
 * - Stop Loss for PE: any candle closes above the 15min Low  (breakout level)
 * - Target: 2× risk (entry - SL = risk, target = entry + 2×risk)
 * - Only 1 trade per direction per day (1 CE + 1 PE max per day)
 * - Reset levels every new trading day
 */

const { v4: uuidv4 } = require('uuid');

// IST offset: +5:30
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function toIST(tsMs) {
  return new Date(tsMs + IST_OFFSET_MS);
}

function getISTDateStr(tsMs) {
  const d = toIST(tsMs);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
}

function getISTHHMM(tsMs) {
  const d = toIST(tsMs);
  return d.getUTCHours() * 100 + d.getUTCMinutes(); // e.g. 915 for 09:15
}

function getATMStrike(price, underlying) {
  const interval = underlying.includes('BANK') ? 100 : 50;
  return Math.round(price / interval) * interval;
}

function estimateOptionPrice(spot, strike, type) {
  const intrinsic = type === 'CE' ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0);
  const timeValue = spot * 0.004;
  return Math.max(intrinsic + timeValue, 0.5);
}

/**
 * Run ORB backtest on pre-parsed candles array
 * candles: [{t, o, h, l, c, v}] sorted ascending, t in ms UTC
 */
function runORBStrategy(candles, { underlying, lots, lotSize, allowCE = true, allowPE = true }) {
  const trades = [];
  const dailyState = {}; // date → { orbHigh, orbLow, orbSet, ceTaken, peTaken }

  for (let i = 0; i < candles.length; i++) {
    const candle  = candles[i];
    const dateStr = getISTDateStr(candle.t);
    const hhmm    = getISTHHMM(candle.t);

    // Init day state
    if (!dailyState[dateStr]) {
      dailyState[dateStr] = { orbHigh: null, orbLow: null, orbSet: false, ceTaken: false, peTaken: false };
    }
    const day = dailyState[dateStr];

    // ── Set ORB levels from the 09:15 candle ──
    // 09:15 candle in IST = first candle of day
    if (hhmm === 915) {
      day.orbHigh = candle.h;
      day.orbLow  = candle.l;
      day.orbSet  = true;
      continue; // don't trade on the ORB candle itself
    }

    if (!day.orbSet) continue;         // ORB candle not seen yet today
    if (hhmm < 930) continue;          // too early (within ORB formation window)
    if (hhmm >= 1515) continue;        // no new entries after 15:15 IST

    // ── Check exits on open trades ──
    for (let t = 0; t < trades.length; t++) {
      const trade = trades[t];
      if (trade.status !== 'open') continue;
      if (getISTDateStr(trade.entryTs) !== dateStr) {
        // Force close at market end if trade carried overnight (shouldn't happen intraday)
        if (hhmm >= 1525) {
          const exitOpt = estimateOptionPrice(candle.c, trade.strikePrice, trade.type);
          _closeTrade(trade, candle, exitOpt, 'DAY_END');
        }
        continue;
      }

      const close = candle.c;
      let shouldExit = false, exitReason = '';

      // CE: SL = close below orbHigh (breakout level)
      if (trade.type === 'CE' && close < trade.slLevel) { shouldExit = true; exitReason = 'STOP_LOSS'; }
      // PE: SL = close above orbLow
      if (trade.type === 'PE' && close > trade.slLevel) { shouldExit = true; exitReason = 'STOP_LOSS'; }
      // Target hits
      if (trade.type === 'CE' && close >= trade.targetSpot) { shouldExit = true; exitReason = 'TARGET'; }
      if (trade.type === 'PE' && close <= trade.targetSpot) { shouldExit = true; exitReason = 'TARGET'; }
      // Day end
      if (hhmm >= 1525 && trade.status === 'open') { shouldExit = true; exitReason = 'DAY_END'; }

      if (shouldExit) {
        const spotMove  = close - trade.entrySpot;
        const optMove   = trade.type === 'CE' ? spotMove * 0.5 : -spotMove * 0.5;
        const exitOpt   = Math.max(trade.entryPrice + optMove, 0.05);
        _closeTrade(trade, candle, parseFloat(exitOpt.toFixed(2)), exitReason);
      }
    }

    // ── Check for new entry signals ──
    const close = candle.c;

    // BULLISH BREAKOUT: candle closes above ORB High
    if (allowCE && !day.ceTaken && close > day.orbHigh) {
      const strike    = getATMStrike(close, underlying);
      const entryOpt  = estimateOptionPrice(close, strike, 'CE');
      const slLevel   = day.orbHigh;                          // SL = ORB High
      const riskSpot  = close - slLevel;
      const targetSpot = close + 2 * riskSpot; 
      
      const capitalRequired = entryOpt * lotSize * lots;// 2:1 R:R

      const trade = {
        id:          uuidv4(),
        type:        'CE',
        underlying,
        strikePrice: strike,
        lots,
        lotSize,
        entryPrice:  parseFloat(entryOpt.toFixed(2)),
        entrySpot:   close,
        entryTs:     candle.t,
        entryTime:   new Date(candle.t).toISOString(),
        orbHigh:     day.orbHigh,
        orbLow:      day.orbLow,
        slLevel,                                               // candle close below this = SL
        targetSpot,
        targetPrice: parseFloat((entryOpt + 2 * (entryOpt * 0.25)).toFixed(2)),
        exitPrice:   null,
        exitSpot:    null,
        exitTime:    null,
        exitReason:  null,
        pnl:         null,
        status:      'open',
        signal:      `Closed ${close.toFixed(0)} above ORB High ${day.orbHigh.toFixed(0)}`,
        capitalRequired: parseFloat(capitalRequired.toFixed(2))  // ADD THIS FIELD
      };
      trades.push(trade);
      day.ceTaken = true;
    }

    // BEARISH BREAKOUT: candle closes below ORB Low
    if (allowPE && !day.peTaken && close < day.orbLow) {
      const strike    = getATMStrike(close, underlying);
      const entryOpt  = estimateOptionPrice(close, strike, 'PE');
      const slLevel   = day.orbLow;                           // SL = ORB Low
      const riskSpot  = slLevel - close;
      const targetSpot = close - 2 * riskSpot;               // 2:1 R:R
      const capitalRequired = entryOpt * lotSize * lots;// 2:1 R:R

      const trade = {
        id:          uuidv4(),
        type:        'PE',
        underlying,
        strikePrice: strike,
        lots,
        lotSize,
        entryPrice:  parseFloat(entryOpt.toFixed(2)),
        entrySpot:   close,
        entryTs:     candle.t,
        entryTime:   new Date(candle.t).toISOString(),
        orbHigh:     day.orbHigh,
        orbLow:      day.orbLow,
        slLevel,
        targetSpot,
        targetPrice: parseFloat((entryOpt + 2 * (entryOpt * 0.25)).toFixed(2)),
        exitPrice:   null,
        exitSpot:    null,
        exitTime:    null,
        exitReason:  null,
        pnl:         null,
        status:      'open',
        signal:      `Closed ${close.toFixed(0)} below ORB Low ${day.orbLow.toFixed(0)}`,
        capitalRequired: parseFloat(capitalRequired.toFixed(2))
      };
      trades.push(trade);
      day.peTaken = true;
    }
  }

  // Close any still-open trades at last candle
  trades.filter(t => t.status === 'open').forEach(t => {
    const last    = candles[candles.length - 1];
    const spotMove = last.c - t.entrySpot;
    const optMove  = t.type === 'CE' ? spotMove * 0.5 : -spotMove * 0.5;
    _closeTrade(t, last, Math.max(t.entryPrice + optMove, 0.05), 'DAY_END');
  });

  return trades;
}

function _closeTrade(trade, candle, exitOptionPrice, exitReason) {
  trade.exitPrice  = exitOptionPrice;
  trade.exitSpot   = candle.c;
  trade.exitTime   = new Date(candle.t).toISOString();
  trade.exitReason = exitReason;
  trade.pnl        = trade.type === 'CE'
    ? (exitOptionPrice - trade.entryPrice) * trade.lots * trade.lotSize
    : (trade.entryPrice - exitOptionPrice) * trade.lots * trade.lotSize;

  // For PE: if price fell (spot moved in our favour), option gained value
  // Re-calc properly: CE gain = exit - entry (option went up), PE gain = entry - exit (we bought, so same)
  // Actually both: pnl = (exitOpt - entryOpt) * lots * lotSize
  trade.pnl   = (exitOptionPrice - trade.entryPrice) * trade.lots * trade.lotSize;
  trade.status = 'closed';
}

// Build per-day ORB levels summary for display
function buildORBLevels(candles) {
  const levels = {};
  candles.forEach(c => {
    const dateStr = getISTDateStr(c.t);
    const hhmm    = getISTHHMM(c.t);
    if (hhmm === 915) {
      levels[dateStr] = { high: c.h, low: c.l, range: +(c.h - c.l).toFixed(2) };
    }
  });
  return levels;
}

module.exports = { runORBStrategy, buildORBLevels };