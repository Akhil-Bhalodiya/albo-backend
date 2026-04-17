const express = require('express');
const router = express.Router();
const store = require('../store');

router.get('/trades/open', (req, res) => {
  res.json({ trades: store.state.paperOpenTrades });
});

router.get('/trades/closed', (req, res) => {
  let trades = store.state.paperTrades;
  const { from, to } = req.query;
  if (from) trades = trades.filter(t => t.exitTime >= from);
  if (to) trades = trades.filter(t => t.exitTime <= to);
  res.json({ trades });
});

router.post('/close-trade/:id', (req, res) => {
  const { id } = req.params;
  const { exitPrice } = req.body;
  const result = store.closePaperTrade(id, exitPrice, 'MANUAL');
  if (result) res.json({ success: true, trade: result });
  else res.json({ success: false, error: 'Trade not found' });
});

router.delete('/reset', (req, res) => {
  store.state.paperTrades = [];
  store.state.paperOpenTrades = [];
  store.broadcast('state', store.getState());
  res.json({ success: true });
});

module.exports = router;
