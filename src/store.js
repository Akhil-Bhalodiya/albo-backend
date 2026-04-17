// In-memory store (in production use Redis/MongoDB)
let io = null;

const state = {
  credentials: {
    apiKey: process.env.ZERODHA_API_KEY || '',
    accessToken: process.env.ZERODHA_ACCESS_TOKEN || '',
    connected: false
  },
  strategy: {
    enabled: false,
    mode: 'live',       // 'live' | 'paper'
    timeframe: '5',     // '1','3','5','15'
    lots: 1,
    emaShort: 9,
    emaLong: 15,
    emaAngleThreshold: 30,
    instruments: ['NIFTY 50'],
    maxTradesPerDay: 5
  },
  candles: {},          // symbol -> [{o,h,l,c,v,t}]
  liveTrades: [],       // open positions
  closedTrades: [],     // completed trades
  paperTrades: [],      // paper trading
  paperOpenTrades: [],
  tickData: {},         // symbol -> last tick
  signals: [],          // recent signals
  stats: {
    today: { trades: 0, pnl: 0, wins: 0, losses: 0 },
    week: { trades: 0, pnl: 0, wins: 0, losses: 0 },
    month: { trades: 0, pnl: 0, wins: 0, losses: 0 }
  }
};

function setIO(ioInstance) {
  io = ioInstance;
}

function broadcast(event, data) {
  if (io) io.emit(event, data);
}

function getState() {
  return JSON.parse(JSON.stringify(state));
}

function updateCredentials(creds) {
  Object.assign(state.credentials, creds);
  broadcast('state', getState());
}

function updateStrategy(s) {
  Object.assign(state.strategy, s);
  broadcast('strategy', state.strategy);
}

function addCandle(symbol, candle) {
  if (!state.candles[symbol]) state.candles[symbol] = [];
  state.candles[symbol].push(candle);
  // Keep last 500 candles
  if (state.candles[symbol].length > 500) state.candles[symbol].shift();
  broadcast('candle', { symbol, candle });
}

function setCandles(symbol, candles) {
  state.candles[symbol] = candles;
}

function getCandles(symbol) {
  return state.candles[symbol] || [];
}

function addTick(symbol, tick) {
  state.tickData[symbol] = tick;
  broadcast('tick', { symbol, tick });
}

function addSignal(signal) {
  state.signals.unshift(signal);
  if (state.signals.length > 100) state.signals.pop();
  broadcast('signal', signal);
}

function addLiveTrade(trade) {
  state.liveTrades.push(trade);
  broadcast('trade_opened', trade);
}

function closeLiveTrade(tradeId, exitPrice, exitReason) {
  const idx = state.liveTrades.findIndex(t => t.id === tradeId);
  if (idx === -1) return null;
  const trade = state.liveTrades.splice(idx, 1)[0];
  trade.exitPrice = exitPrice;
  trade.exitTime = new Date().toISOString();
  trade.exitReason = exitReason;
  trade.pnl = (trade.type === 'CE')
    ? (exitPrice - trade.entryPrice) * trade.lots * 50
    : (trade.entryPrice - exitPrice) * trade.lots * 50;
  trade.status = 'closed';
  state.closedTrades.push(trade);
  updateStats(trade);
  broadcast('trade_closed', trade);
  return trade;
}

function addPaperTrade(trade) {
  state.paperOpenTrades.push(trade);
  broadcast('paper_trade_opened', trade);
}

function closePaperTrade(tradeId, exitPrice, exitReason) {
  const idx = state.paperOpenTrades.findIndex(t => t.id === tradeId);
  if (idx === -1) return null;
  const trade = state.paperOpenTrades.splice(idx, 1)[0];
  trade.exitPrice = exitPrice;
  trade.exitTime = new Date().toISOString();
  trade.exitReason = exitReason;
  trade.pnl = (trade.type === 'CE')
    ? (exitPrice - trade.entryPrice) * trade.lots * 50
    : (trade.entryPrice - exitPrice) * trade.lots * 50;
  trade.status = 'closed';
  state.paperTrades.push(trade);
  broadcast('paper_trade_closed', trade);
  return trade;
}

function updateStats(trade) {
  const now = new Date();
  const tradeDate = new Date(trade.exitTime);
  const isToday = tradeDate.toDateString() === now.toDateString();
  const isThisWeek = (now - tradeDate) < 7 * 24 * 60 * 60 * 1000;
  const isThisMonth = tradeDate.getMonth() === now.getMonth() && tradeDate.getFullYear() === now.getFullYear();

  function update(bucket) {
    bucket.trades++;
    bucket.pnl += trade.pnl;
    if (trade.pnl > 0) bucket.wins++; else bucket.losses++;
  }
  if (isToday) update(state.stats.today);
  if (isThisWeek) update(state.stats.week);
  if (isThisMonth) update(state.stats.month);
  broadcast('stats', state.stats);
}

function recalcStats() {
  state.stats = { today: { trades:0,pnl:0,wins:0,losses:0 }, week: { trades:0,pnl:0,wins:0,losses:0 }, month: { trades:0,pnl:0,wins:0,losses:0 } };
  state.closedTrades.forEach(updateStats);
}

module.exports = {
  state, setIO, broadcast, getState,
  updateCredentials, updateStrategy,
  addCandle, setCandles, getCandles,
  addTick, addSignal,
  addLiveTrade, closeLiveTrade,
  addPaperTrade, closePaperTrade,
  updateStats, recalcStats
};
