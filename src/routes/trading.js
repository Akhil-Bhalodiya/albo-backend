const express = require('express');
const router = express.Router();
const store = require('../store');
const zerodha = require('../services/zerodhaService');
const tradeEngine = require('../services/tradeEngine');

// Connect to Zerodha
router.post('/connect', async (req, res) => {
  const { apiKey, accessToken } = req.body;
  if (!apiKey || !accessToken) return res.json({ success: false, error: 'API key and access token required' });
  store.updateCredentials({ apiKey, accessToken, connected: false });
  const result = await zerodha.validateSession();
  console.log('Zerodha connection result:', result);
  res.json(result);
});

// Start live trading
router.post('/start', async (req, res) => {
  if (!store.state.credentials.connected) return res.json({ success: false, error: 'Not connected to Zerodha' });
  const result = await tradeEngine.start('live');
  res.json(result);
});

// Start paper trading
router.post('/start-paper', async (req, res) => {
  const result = await tradeEngine.start('paper');
  res.json(result);
});

// Stop trading
router.post('/stop', async (req, res) => {
  await tradeEngine.stop();
  res.json({ success: true });
});

// Get current state
router.get('/state', (req, res) => {
  res.json(store.getState());
});

// Manual close trade
router.post('/close-trade/:id', async (req, res) => {
  const { id } = req.params;
  const { exitPrice } = req.body;
  const result = store.closeLiveTrade(id, exitPrice, 'MANUAL');
  if (result) res.json({ success: true, trade: result });
  else res.json({ success: false, error: 'Trade not found' });
});

// Get open trades
router.get('/trades/open', (req, res) => {
  res.json({ trades: store.state.liveTrades });
});

// Get closed trades
router.get('/trades/closed', (req, res) => {
  const { from, to, limit } = req.query;
  let trades = store.state.closedTrades;
  if (from) trades = trades.filter(t => t.exitTime >= from);
  if (to) trades = trades.filter(t => t.exitTime <= to);
  if (limit) trades = trades.slice(-parseInt(limit));
  res.json({ trades });
});

// Get signals
router.get('/signals', (req, res) => {
  res.json({ signals: store.state.signals.slice(0, 50) });
});

module.exports = router;
