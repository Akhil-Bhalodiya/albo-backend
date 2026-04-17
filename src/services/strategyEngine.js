// EMA calculation utilities and strategy logic
const { v4: uuidv4 } = require('uuid');

function calculateEMA(prices, period) {
  if (prices.length < period) return [];
  const k = 2 / (period + 1);
  const emas = [];
  // First EMA = simple average of first `period` prices
  let sum = 0;
  for (let i = 0; i < period; i++) sum += prices[i];
  emas[period - 1] = sum / period;
  for (let i = period; i < prices.length; i++) {
    emas[i] = prices[i] * k + emas[i - 1] * (1 - k);
  }
  return emas;
}

function calculateEMAAngle(emaValues, lookback = 3) {
  if (emaValues.length < lookback + 1) return 0;
  const recent = emaValues.slice(-lookback - 1);
  const validRecent = recent.filter(v => v !== undefined);
  if (validRecent.length < 2) return 0;
  const change = validRecent[validRecent.length - 1] - validRecent[0];
  const avgValue = validRecent[validRecent.length - 1];
  // Angle in degrees (normalized percentage change)
  const pctChange = (change / avgValue) * 100;
  const angle = Math.atan(pctChange * 10) * (180 / Math.PI);
  return angle;
}

function detectCrossover(emaShortArr, emaLongArr) {
  if (emaShortArr.length < 2 || emaLongArr.length < 2) return null;
  const len = Math.min(emaShortArr.length, emaLongArr.length);
  const prevShort = emaShortArr[len - 2];
  const prevLong = emaLongArr[len - 2];
  const currShort = emaShortArr[len - 1];
  const currLong = emaLongArr[len - 1];
  if (!prevShort || !prevLong || !currShort || !currLong) return null;

  if (prevShort <= prevLong && currShort > currLong) return 'bullish'; // 9 crosses above 15
  if (prevShort >= prevLong && currShort < currLong) return 'bearish'; // 9 crosses below 15
  return null;
}

function buildCandlesFromTicks(ticks, timeframeMinutes) {
  if (!ticks.length) return [];
  const interval = timeframeMinutes * 60 * 1000;
  const candles = [];
  let current = null;

  ticks.forEach(tick => {
    const ts = Math.floor(tick.timestamp / interval) * interval;
    if (!current || current.t !== ts) {
      if (current) candles.push(current);
      current = { t: ts, o: tick.price, h: tick.price, l: tick.price, c: tick.price, v: tick.volume || 0 };
    } else {
      current.h = Math.max(current.h, tick.price);
      current.l = Math.min(current.l, tick.price);
      current.c = tick.price;
      current.v += tick.volume || 0;
    }
  });
  if (current) candles.push(current);
  return candles;
}

function analyzeCandles(candles, strategy) {
  const { emaShort, emaLong, emaAngleThreshold } = strategy;
  if (candles.length < emaLong + 5) return null;

  const closes = candles.map(c => c.c);
  const emaShortArr = calculateEMA(closes, emaShort);
  const emaLongArr = calculateEMA(closes, emaLong);
  const validShort = emaShortArr.filter(v => v !== undefined);
  const validLong = emaLongArr.filter(v => v !== undefined);

  const crossover = detectCrossover(validShort, validLong);
  if (!crossover) return null;

  const angle = calculateEMAAngle(validLong, 5);
  const absAngle = Math.abs(angle);

  return {
    crossover,
    angle,
    absAngle,
    angleOK: absAngle >= emaAngleThreshold,
    lastCandle: candles[candles.length - 1],
    prevCandle: candles[candles.length - 2],
    emaShortCurrent: validShort[validShort.length - 1],
    emaLongCurrent: validLong[validLong.length - 1],
    emaShortArr: validShort,
    emaLongArr: validLong
  };
}

function buildTradeFromSignal({ signal, spotPrice, optionStrike, optionSymbol, optionToken, lots, strategy }) {
  const isCall = signal.crossover === 'bullish';
  const type = isCall ? 'CE' : 'PE';
  const lastCandle = signal.lastCandle;
  const prevCandle = signal.prevCandle;

  // Stop loss: last candle's close
  const stopLossCandle = prevCandle || lastCandle;
  const entryPrice = null; // will be filled on execution
  const stopLossPrice = stopLossCandle.c;
  // Target = 2x risk from entry (entry - sl = risk, target = entry + 2*risk for CE)
  // We'll calculate actual target once entry is known

  return {
    id: uuidv4(),
    type,
    symbol: optionSymbol,
    instrumentToken: optionToken,
    underlying: strategy.instruments[0],
    spotPrice,
    strikePrice: optionStrike,
    lots: lots || strategy.lots,
    lotSize: 50,
    entryPrice: null,
    stopLossCandle: stopLossCandle.c,
    stopLossPrice: null,
    targetPrice: null,
    entryTime: new Date().toISOString(),
    exitPrice: null,
    exitTime: null,
    exitReason: null,
    pnl: null,
    status: 'pending',
    signal: {
      crossover: signal.crossover,
      angle: signal.angle,
      emaShort: signal.emaShortCurrent,
      emaLong: signal.emaLongCurrent
    }
  };
}

module.exports = { calculateEMA, calculateEMAAngle, detectCrossover, buildCandlesFromTicks, analyzeCandles, buildTradeFromSignal };
