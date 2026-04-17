// Simulated market price feed for paper trading
// Generates realistic NIFTY-like price movement using random walk + mean reversion
const store = require('../store');
const { analyzeCandles } = require('./strategyEngine');
const { v4: uuidv4 } = require('uuid');

class SimulatedFeed {
  constructor() {
    this.running = false;
    this.tickInterval = null;
    this.candleInterval = null;
    this.currentPrice = 24500;  // starting NIFTY price
    this.currentCandle = null;
    this.candleStartTime = null;
    this.tickCallbacks = [];
    this.volatility = 0.0008;   // per tick volatility
    this.drift = 0;
    this.trendStrength = 0;
    this.trendDuration = 0;
    this.trendCounter = 0;
  }

  start(startPrice = 24500) {
    if (this.running) return;
    this.running = true;
    this.currentPrice = startPrice;
    console.log(`[SimFeed] Starting simulated feed at ₹${startPrice}`);

    // Generate trend changes every ~50 ticks
    this.changeTrend();

    // Emit a tick every 500ms (simulates real-time)
    this.tickInterval = setInterval(() => {
      this.generateTick();
    }, 500);
  }

  stop() {
    this.running = false;
    if (this.tickInterval) clearInterval(this.tickInterval);
    if (this.candleInterval) clearInterval(this.candleInterval);
    this.tickInterval = null;
    this.currentCandle = null;
    console.log('[SimFeed] Stopped');
  }

  changeTrend() {
    // Randomly change market trend
    const rand = Math.random();
    if (rand < 0.33) {
      this.drift = 0.0003;     // uptrend
      this.trendStrength = 1;
    } else if (rand < 0.66) {
      this.drift = -0.0003;    // downtrend
      this.trendStrength = -1;
    } else {
      this.drift = 0;           // sideways
      this.trendStrength = 0;
    }
    this.trendDuration = 40 + Math.floor(Math.random() * 80); // 40-120 ticks per trend
    this.trendCounter = 0;
  }

  generateTick() {
    if (!this.running) return;

    // Count ticks in current trend
    this.trendCounter++;
    if (this.trendCounter >= this.trendDuration) {
      this.changeTrend();
    }

    // Random walk with drift and mean reversion
    const noise = (Math.random() - 0.5) * 2 * this.volatility;
    const meanReversion = (24500 - this.currentPrice) * 0.00005; // gentle pull to center
    const change = this.drift + noise + meanReversion;

    this.currentPrice = Math.max(this.currentPrice * (1 + change), 100);
    this.currentPrice = Math.round(this.currentPrice * 20) / 20; // round to 0.05

    const tick = {
      instrument_token: 256265, // NIFTY 50 token
      last_price: this.currentPrice,
      timestamp: Date.now(),
      simulated: true
    };

    // Build candle from ticks
    this.updateCandle(tick);

    // Broadcast tick to store
    store.addTick('NIFTY 50', tick);

    // Call registered callbacks
    this.tickCallbacks.forEach(cb => cb(tick));
  }

  updateCandle(tick) {
    const timeframe = parseInt(store.state.strategy.timeframe) || 5;
    const intervalMs = timeframe * 60 * 1000;

    // Use accelerated time for simulation: 1 real second = timeframe minutes
    // So each candle completes in `timeframe` seconds of real time
    const simIntervalMs = timeframe * 1000; // timeframe seconds per candle

    const now = Date.now();
    const candleStart = Math.floor(now / simIntervalMs) * simIntervalMs;

    if (!this.currentCandle || this.candleStartTime !== candleStart) {
      // New candle — save previous and start fresh
      if (this.currentCandle) {
        const closedCandle = { ...this.currentCandle };
        store.addCandle('NIFTY 50', closedCandle);
        console.log(`[SimFeed] Candle closed: O:${closedCandle.o} H:${closedCandle.h} L:${closedCandle.l} C:${closedCandle.c}`);

        // Trigger strategy analysis on closed candle
        this.tickCallbacks.forEach(cb => cb({ ...tick, candleClosed: true }));
      }

      this.candleStartTime = candleStart;
      this.currentCandle = {
        t: candleStart,
        o: tick.last_price,
        h: tick.last_price,
        l: tick.last_price,
        c: tick.last_price,
        v: Math.floor(Math.random() * 50000) + 10000
      };
    } else {
      // Update current candle
      this.currentCandle.h = Math.max(this.currentCandle.h, tick.last_price);
      this.currentCandle.l = Math.min(this.currentCandle.l, tick.last_price);
      this.currentCandle.c = tick.last_price;
      this.currentCandle.v += Math.floor(Math.random() * 1000);
    }
  }

  onTick(callback) {
    this.tickCallbacks.push(callback);
  }

  getCurrentPrice() {
    return this.currentPrice;
  }

  // Pre-warm with synthetic historical candles so EMA has enough data immediately
  prewarm(numCandles = 50) {
    const timeframe = parseInt(store.state.strategy.timeframe) || 5;
    const intervalMs = timeframe * 1000;
    const now = Date.now();
    let price = this.currentPrice;
    const candles = [];

    for (let i = numCandles; i >= 1; i--) {
      const t = now - i * intervalMs;
      const o = price;
      const change = (Math.random() - 0.5) * 0.004;
      const c = price * (1 + change);
      const h = Math.max(o, c) * (1 + Math.random() * 0.001);
      const l = Math.min(o, c) * (1 - Math.random() * 0.001);
      candles.push({ t, o: Math.round(o*20)/20, h: Math.round(h*20)/20, l: Math.round(l*20)/20, c: Math.round(c*20)/20, v: 50000 });
      price = c;
    }

    this.currentPrice = price;
    store.setCandles('NIFTY 50', candles);
    console.log(`[SimFeed] Pre-warmed with ${numCandles} synthetic candles. Last price: ₹${price.toFixed(2)}`);
    return candles;
  }
}

module.exports = new SimulatedFeed();
