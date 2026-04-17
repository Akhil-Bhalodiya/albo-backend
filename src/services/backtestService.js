const zerodha = require('./zerodhaService');
const { calculateEMA, calculateEMAAngle, detectCrossover } = require('./strategyEngine');
const { runORBStrategy, buildORBLevels } = require('./orbStrategy');
const { v4: uuidv4 } = require('uuid');

const knownTokens = { 'NIFTY 50': 256265, 'NIFTY BANK': 260105 };

// ── Shared helpers ────────────────────────────────────────────────

function estimateOptionPrice(spot, strike, type) {
  const intrinsic = type === 'CE' ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0);
  return Math.max(intrinsic + spot * 0.004, 0.5);
}

function calculateStats(trades, candles) {
  const closed  = trades.filter(t => t.status === 'closed');
  const wins    = closed.filter(t => t.pnl > 0);
  const losses  = closed.filter(t => t.pnl <= 0);
  const totalPnl = closed.reduce((s, t) => s + (t.pnl || 0), 0);
  const winPnl   = wins.reduce((s, t) => s + t.pnl, 0);
  const lossPnl  = losses.reduce((s, t) => s + t.pnl, 0);

  // Daily PnL grouping (key = date of entryTime)
  const dailyPnl = {};
  closed.forEach(t => {
    const day = t.entryTime?.split('T')[0];
    if (!dailyPnl[day]) dailyPnl[day] = { pnl: 0, trades: 0, wins: 0 };
    dailyPnl[day].pnl += t.pnl || 0;
    dailyPnl[day].trades++;
    if (t.pnl > 0) dailyPnl[day].wins++;
  });

  // Max drawdown
  let peak = 0, maxDrawdown = 0, running = 0;
  closed.forEach(t => {
    running += t.pnl || 0;
    if (running > peak) peak = running;
    const dd = peak - running;
    if (dd > maxDrawdown) maxDrawdown = dd;
  });

  return {
    totalTrades:  closed.length,
    wins:         wins.length,
    losses:       losses.length,
    totalPnl:     totalPnl.toFixed(2),
    winRate:      closed.length ? ((wins.length / closed.length) * 100).toFixed(2) : '0',
    avgWin:       wins.length   ? (winPnl / wins.length).toFixed(2)   : '0',
    avgLoss:      losses.length ? (lossPnl / losses.length).toFixed(2) : '0',
    maxDrawdown:  maxDrawdown.toFixed(2),
    profitFactor: lossPnl !== 0 ? Math.abs(winPnl / lossPnl).toFixed(2) : '∞',
    dailyPnl
  };
}

// ── Strategy: EMA 9/15 Crossover ─────────────────────────────────

function runEMAStrategy(candles, { underlying, emaShort, emaLong, emaAngleThreshold, lots, lotSize }) {
  const closes     = candles.map(c => c.c);
  const emaShortArr = calculateEMA(closes, emaShort);
  const emaLongArr  = calculateEMA(closes, emaLong);
  const trades     = [];
  let openTrade    = null;

  for (let i = emaLong + 5; i < candles.length; i++) {
    const shortSlice = emaShortArr.slice(0, i + 1).filter(v => v !== undefined);
    const longSlice  = emaLongArr.slice(0, i + 1).filter(v => v !== undefined);
    const candle     = candles[i];
    const prevCandle = candles[i - 1];

    if (openTrade) {
      const close = candle.c;
      let shouldExit = false, exitReason = '';
      if (openTrade.type === 'CE' && close < openTrade.stopLossPrice) { shouldExit = true; exitReason = 'STOP_LOSS'; }
      if (openTrade.type === 'PE' && close > openTrade.stopLossPrice) { shouldExit = true; exitReason = 'STOP_LOSS'; }
      if (openTrade.type === 'CE' && close >= openTrade.targetSpot)   { shouldExit = true; exitReason = 'TARGET'; }
      if (openTrade.type === 'PE' && close <= openTrade.targetSpot)   { shouldExit = true; exitReason = 'TARGET'; }

      if (shouldExit) {
        const spotMove = close - openTrade.entrySpot;
        const optMove  = openTrade.type === 'CE' ? spotMove * 0.5 : -spotMove * 0.5;
        openTrade.exitPrice  = parseFloat(Math.max(openTrade.entryPrice + optMove, 0.05).toFixed(2));
        openTrade.exitSpot   = close;
        openTrade.exitTime   = new Date(candle.t).toISOString();
        openTrade.exitReason = exitReason;
        openTrade.pnl        = (openTrade.exitPrice - openTrade.entryPrice) * lots * lotSize;
        openTrade.status     = 'closed';
        trades.push({ ...openTrade });
        openTrade = null;
      }
      continue;
    }

    const crossover = detectCrossover(shortSlice, longSlice);
    if (!crossover) continue;

    const angle    = calculateEMAAngle(longSlice, 5);
    if (Math.abs(angle) < emaAngleThreshold) continue;

    const spot      = candle.c;
    const interval  = underlying.includes('BANK') ? 100 : 50;
    const strike    = Math.round(spot / interval) * interval;
    const type      = crossover === 'bullish' ? 'CE' : 'PE';
    const entryOpt  = estimateOptionPrice(spot, strike, type);
    const slSpot    = prevCandle.c;
    const riskSpot  = Math.abs(spot - slSpot);
    const targetSpot = type === 'CE' ? spot + 2 * riskSpot : spot - 2 * riskSpot;

    openTrade = {
      id: uuidv4(), type, underlying, strikePrice: strike, lots, lotSize,
      entryPrice: parseFloat(entryOpt.toFixed(2)), entrySpot: spot,
      entryTime: new Date(candle.t).toISOString(),
      stopLossPrice: slSpot, targetSpot,
      signal: `EMA${emaShort} crossed ${crossover === 'bullish' ? 'above' : 'below'} EMA${emaLong} | Angle: ${angle.toFixed(1)}°`,
      status: 'open'
    };
  }

  // Close open trade at end
  if (openTrade) {
    const last     = candles[candles.length - 1];
    const spotMove = last.c - openTrade.entrySpot;
    const optMove  = openTrade.type === 'CE' ? spotMove * 0.5 : -spotMove * 0.5;
    openTrade.exitPrice  = parseFloat(Math.max(openTrade.entryPrice + optMove, 0.05).toFixed(2));
    openTrade.exitSpot   = last.c;
    openTrade.exitTime   = new Date(last.t).toISOString();
    openTrade.exitReason = 'PERIOD_END';
    openTrade.pnl        = (openTrade.exitPrice - openTrade.entryPrice) * lots * lotSize;
    openTrade.status     = 'closed';
    trades.push(openTrade);
  }

  return trades;
}

// ── Main runBacktest entry ────────────────────────────────────────

async function runBacktest(params) {
  const {
    underlying = 'NIFTY 50',
    fromDate, toDate,
    strategy = 'EMA_CROSSOVER',   // 'EMA_CROSSOVER' | 'ORB_15MIN'
    timeframe = '5',
    emaShort = 9, emaLong = 15, emaAngleThreshold = 30,
    lots = 1, lotSize = 50,
    allowCE = true, allowPE = true
  } = params;

  const token = knownTokens[underlying];
  if (!token) return { success: false, error: 'Unknown instrument' };

  // ORB strategy always needs 15-min candles for ORB levels + chosen timeframe for entries
  // We fetch the chosen timeframe candles (15min for ORB, user's choice for EMA)
  const fetchTimeframe = strategy === 'ORB_15MIN' ? '15' : timeframe;
  const interval       = zerodha.getKiteInterval(fetchTimeframe);

  const rawCandles = await zerodha.getHistoricalData(token, interval, fromDate, toDate);
  if (!rawCandles.length) {
    return { success: false, error: 'No historical data returned. Check credentials and date range.' };
  }

  const candles = rawCandles.map(c => ({
    t: new Date(c[0]).getTime(), o: c[1], h: c[2], l: c[3], c: c[4], v: c[5]
  }));

  let trades = [];
  let extra  = {};

  if (strategy === 'ORB_15MIN') {
    trades = runORBStrategy(candles, { underlying, lots, lotSize, allowCE, allowPE });
    extra.orbLevels = buildORBLevels(candles);
    extra.strategyName = '15-Min ORB Breakout';
  } else {
    trades = runEMAStrategy(candles, { underlying, emaShort, emaLong, emaAngleThreshold, lots, lotSize });
    extra.strategyName = `EMA ${emaShort}/${emaLong} Crossover`;
  }

  const summary = calculateStats(trades, candles);

  return {
    success: true,
    strategy,
    trades,
    summary,
    candles: candles.slice(-300),
    ...extra
  };
}

module.exports = { runBacktest };