const { v4: uuidv4 } = require('uuid');
const store = require('../store');
const zerodha = require('./zerodhaService');
const simulatedFeed = require('./simulatedFeed');
const { analyzeCandles } = require('./strategyEngine');

class TradeEngine {
  constructor() {
    this.running = false;
    this.mode = 'live';
    this.liveCandles = {};
  }

  async start(mode = 'live') {
    if (this.running) return { success: false, error: 'Engine already running' };
    this.mode = mode;
    this.running = true;
    this.liveCandles = {};
    store.state.strategy.enabled = true;
    store.state.strategy.mode = mode;
    store.broadcast('engine_status', { running: true, mode });
    console.log(`[Engine] Started in ${mode} mode`);

    if (mode === 'paper') {
      await this.startPaper();
    } else {
      await this.startLive();
    }

    return { success: true };
  }

  async stop() {
    this.running = false;
    store.state.strategy.enabled = false;

    if (this.mode === 'paper') {
      simulatedFeed.stop();
    } else {
      zerodha.disconnectWebSocket();
    }

    store.broadcast('engine_status', { running: false, mode: null });
    console.log('[Engine] Stopped');
  }

  // ─────────────────────────────────────────
  // PAPER TRADING — uses simulated price feed
  // ─────────────────────────────────────────

  async startPaper() {
    console.log('[Engine] Starting paper trading with simulated feed...');

    // Pre-warm with synthetic historical candles so EMA has enough data immediately
    simulatedFeed.prewarm(50);

    // Listen to every tick from the simulated feed
    simulatedFeed.onTick((tick) => {
      if (!this.running) return;

      // On every tick: check if any open trade needs to be exited
      this.checkPaperExits('NIFTY 50', tick.last_price);

      // When a candle closes, run the strategy
      if (tick.candleClosed) {
        this.processPaperStrategy('NIFTY 50');
      }
    });

    // Start generating ticks
    simulatedFeed.start(24500);
  }

  processPaperStrategy(underlying) {
    const candles = store.getCandles(underlying);
    const strategy = store.state.strategy;

    if (candles.length < strategy.emaLong + 5) {
      console.log(`[Paper] Waiting for candles: ${candles.length}/${strategy.emaLong + 5}`);
      return;
    }

    const signal = analyzeCandles(candles, strategy);
    if (!signal) return;

    // Angle filter: 15 EMA must be angled more than threshold
    if (!signal.angleOK) {
      store.addSignal({
        time: new Date().toISOString(), underlying,
        type: 'ANGLE_REJECTED',
        angle: signal.angle.toFixed(1),
        crossover: signal.crossover,
        message: `Angle ${signal.angle.toFixed(1)}° below ${strategy.emaAngleThreshold}° threshold`
      });
      return;
    }

    // Only 1 trade at a time per underlying
    const alreadyOpen = store.state.paperOpenTrades.some(
      t => t.underlying === underlying && t.status === 'open'
    );
    if (alreadyOpen) {
      console.log('[Paper] Already in a trade, skipping');
      return;
    }

    // Build the trade
    const candle = candles[candles.length - 1];
    const prevCandle = candles[candles.length - 2];
    const spotPrice = candle.c;
    const strikeInterval = underlying.includes('BANK') ? 100 : 50;
    const atmStrike = Math.round(spotPrice / strikeInterval) * strikeInterval;
    const optionType = signal.crossover === 'bullish' ? 'CE' : 'PE';

    // Simulated option entry price (ATM approximation)
    const entryOptionPrice = Math.round(spotPrice * 0.004 * 20) / 20; // ~0.4% of spot

    // Stop loss = previous candle close (underlying price)
    const slSpot = prevCandle.c;
    const riskSpot = Math.abs(spotPrice - slSpot);

    // Target = 2× risk on underlying
    const targetSpot = optionType === 'CE'
      ? spotPrice + 2 * riskSpot
      : spotPrice - 2 * riskSpot;

    // Estimate option SL and target using delta ~0.5 for ATM
    const riskOption = riskSpot * 0.5;
    const slOption = Math.max(entryOptionPrice - riskOption, 0.5);
    const targetOption = entryOptionPrice + 2 * riskOption;

    const trade = {
      id: uuidv4(),
      type: optionType,
      symbol: `${underlying.replace(' ', '')}${atmStrike}${optionType}`,
      underlying,
      spotPrice,
      strikePrice: atmStrike,
      lots: strategy.lots,
      lotSize: 50,
      entryPrice: entryOptionPrice,
      entrySpot: spotPrice,
      stopLossPrice: slSpot,       // underlying SL (used for exit check)
      stopLossOption: slOption,    // option SL estimate (for display)
      targetPrice: targetOption,   // option target estimate (for display)
      targetSpot,                  // underlying target (used for exit check)
      entryTime: new Date().toISOString(),
      status: 'open',
      signal: {
        crossover: signal.crossover,
        angle: parseFloat(signal.angle.toFixed(2)),
        emaShort: signal.emaShortCurrent,
        emaLong: signal.emaLongCurrent
      }
    };

    store.addPaperTrade(trade);

    store.addSignal({
      time: new Date().toISOString(), underlying,
      type: `${signal.crossover.toUpperCase()}_CROSSOVER`,
      spotPrice, atmStrike, optionType,
      angle: signal.angle.toFixed(1),
      crossover: signal.crossover,
      message: `📋 Paper trade opened: ${trade.symbol} @ ₹${entryOptionPrice} | Spot SL: ₹${slSpot.toFixed(0)} | Spot Target: ₹${targetSpot.toFixed(0)}`
    });

    console.log(`[Paper] ✅ Trade: ${trade.symbol} | Entry: ₹${entryOptionPrice} | SL spot: ₹${slSpot.toFixed(1)} | Target spot: ₹${targetSpot.toFixed(1)}`);
  }

  checkPaperExits(underlying, liveSpotPrice) {
    const openTrades = store.state.paperOpenTrades.filter(
      t => t.underlying === underlying && t.status === 'open'
    );

    for (const trade of openTrades) {
      let shouldExit = false;
      let exitReason = '';

      // CALL: exit if spot falls below SL candle close
      if (trade.type === 'CE' && liveSpotPrice < trade.stopLossPrice) {
        shouldExit = true; exitReason = 'STOP_LOSS';
      }
      // PUT: exit if spot rises above SL candle close
      if (trade.type === 'PE' && liveSpotPrice > trade.stopLossPrice) {
        shouldExit = true; exitReason = 'STOP_LOSS';
      }
      // CALL: exit if spot hits target
      if (trade.type === 'CE' && liveSpotPrice >= trade.targetSpot) {
        shouldExit = true; exitReason = 'TARGET';
      }
      // PUT: exit if spot hits target
      if (trade.type === 'PE' && liveSpotPrice <= trade.targetSpot) {
        shouldExit = true; exitReason = 'TARGET';
      }

      if (shouldExit) {
        // Estimate exit option price using delta-based approximation
        const spotMove = liveSpotPrice - trade.entrySpot;
        const optionMove = trade.type === 'CE' ? spotMove * 0.5 : -spotMove * 0.5;
        const exitOptionPrice = Math.max(trade.entryPrice + optionMove, 0.05);

        const closed = store.closePaperTrade(trade.id, parseFloat(exitOptionPrice.toFixed(2)), exitReason);
        if (closed) {
          console.log(`[Paper] ❌ Closed: ${trade.symbol} | ${exitReason} | PnL: ₹${closed.pnl?.toFixed(0)}`);
          store.addSignal({
            time: new Date().toISOString(), underlying,
            type: `TRADE_CLOSED`,
            message: `${exitReason === 'TARGET' ? '✅' : '🛑'} ${trade.symbol} closed: ${exitReason} | PnL: ₹${closed.pnl?.toFixed(0)}`,
            pnl: closed.pnl
          });
        }
      }
    }
  }

  // ─────────────────────────────────────────
  // LIVE TRADING — uses real Zerodha feed
  // ─────────────────────────────────────────

  async startLive() {
    console.log('[Engine] Starting live trading with Zerodha feed...');
    const knownTokens = { 'NIFTY 50': 256265, 'NIFTY BANK': 260105 };
    const { instruments } = store.state.strategy;
    const tokens = instruments.map(i => knownTokens[i]).filter(Boolean);

    zerodha.onTick((tick) => {
      if (!this.running) return;
      const underlying = Object.keys(knownTokens).find(k => knownTokens[k] === tick.instrument_token);
      if (!underlying) return;
      this.updateLiveCandle(underlying, tick.last_price);
      this.checkLiveExits(underlying, tick.last_price);
    });

    zerodha.connectWebSocket(tokens);
  }

  updateLiveCandle(underlying, price) {
    const timeframe = parseInt(store.state.strategy.timeframe);
    const intervalMs = timeframe * 60 * 1000;
    const now = Date.now();
    const candleStart = Math.floor(now / intervalMs) * intervalMs;

    if (!this.liveCandles[underlying] || this.liveCandles[underlying].t !== candleStart) {
      if (this.liveCandles[underlying]) {
        store.addCandle(underlying, this.liveCandles[underlying]);
        this.processLiveStrategy(underlying);
      }
      this.liveCandles[underlying] = { t: candleStart, o: price, h: price, l: price, c: price, v: 0 };
    } else {
      const c = this.liveCandles[underlying];
      c.h = Math.max(c.h, price); c.l = Math.min(c.l, price); c.c = price;
    }
  }

  processLiveStrategy(underlying) {
    const candles = store.getCandles(underlying);
    const strategy = store.state.strategy;
    const signal = analyzeCandles(candles, strategy);
    if (!signal || !signal.angleOK) return;
    if (store.state.liveTrades.some(t => t.underlying === underlying)) return;
    if (store.state.stats.today.trades >= strategy.maxTradesPerDay) return;

    const spotPrice = candles[candles.length - 1].c;
    const prevCandle = candles[candles.length - 2];
    const strikeInterval = underlying.includes('BANK') ? 100 : 50;
    const atmStrike = Math.round(spotPrice / strikeInterval) * strikeInterval;
    const optionType = signal.crossover === 'bullish' ? 'CE' : 'PE';

    store.addSignal({
      time: new Date().toISOString(), underlying,
      type: `${signal.crossover.toUpperCase()}_CROSSOVER`,
      spotPrice, atmStrike, optionType,
      angle: signal.angle.toFixed(1), crossover: signal.crossover
    });

    this.executeLiveTrade(underlying, spotPrice, atmStrike, optionType, signal, prevCandle);
  }

  async executeLiveTrade(underlying, spotPrice, atmStrike, optionType, signal, prevCandle) {
    const strategy = store.state.strategy;
    const name = underlying === 'NIFTY 50' ? 'NIFTY' : 'BANKNIFTY';
    const expiry = await zerodha.getNearestExpiry(name);
    const optionInstrument = await zerodha.getOptionInstrumentToken(name, atmStrike, optionType, expiry);
    if (!optionInstrument) { console.error('[Live] Option instrument not found'); return; }

    const ltp = await zerodha.getLTP([`NFO:${optionInstrument.tradingsymbol}`]);
    const entryPrice = ltp[`NFO:${optionInstrument.tradingsymbol}`]?.last_price || 0;
    const order = await zerodha.placeMarketOrder({
      symbol: optionInstrument.tradingsymbol, exchange: 'NFO',
      transactionType: 'BUY', quantity: strategy.lots * (optionInstrument.lot_size || 50)
    });
    if (!order.success) { console.error('[Live] Order failed:', order.error); return; }

    const slSpot = prevCandle.c;
    const riskSpot = Math.abs(spotPrice - slSpot);
    const targetSpot = optionType === 'CE' ? spotPrice + 2 * riskSpot : spotPrice - 2 * riskSpot;
    const riskOption = entryPrice * 0.25;

    store.addLiveTrade({
      id: uuidv4(), type: optionType,
      symbol: optionInstrument.tradingsymbol,
      instrumentToken: optionInstrument.instrument_token,
      underlying, spotPrice, strikePrice: atmStrike,
      lots: strategy.lots, lotSize: optionInstrument.lot_size || 50,
      entryPrice, entrySpot: spotPrice,
      stopLossPrice: slSpot, targetPrice: entryPrice + 2 * riskOption, targetSpot,
      entryTime: new Date().toISOString(), status: 'open', orderId: order.orderId,
      signal: { crossover: signal.crossover, angle: signal.angle }
    });
  }

  checkLiveExits(underlying, livePrice) {
    const openTrades = store.state.liveTrades.filter(t => t.underlying === underlying && t.status === 'open');
    for (const trade of openTrades) {
      let shouldExit = false, exitReason = '';
      if (trade.type === 'CE' && livePrice < trade.stopLossPrice) { shouldExit = true; exitReason = 'STOP_LOSS'; }
      if (trade.type === 'PE' && livePrice > trade.stopLossPrice) { shouldExit = true; exitReason = 'STOP_LOSS'; }
      if (trade.type === 'CE' && livePrice >= trade.targetSpot) { shouldExit = true; exitReason = 'TARGET'; }
      if (trade.type === 'PE' && livePrice <= trade.targetSpot) { shouldExit = true; exitReason = 'TARGET'; }
      if (shouldExit) {
        const spotMove = livePrice - trade.entrySpot;
        const optionMove = trade.type === 'CE' ? spotMove * 0.5 : -spotMove * 0.5;
        const exitOptionPrice = Math.max(trade.entryPrice + optionMove, 0.05);
        zerodha.placeMarketOrder({ symbol: trade.symbol, exchange: 'NFO', transactionType: 'SELL', quantity: trade.lots * trade.lotSize });
        store.closeLiveTrade(trade.id, parseFloat(exitOptionPrice.toFixed(2)), exitReason);
      }
    }
  }
}

module.exports = new TradeEngine();
