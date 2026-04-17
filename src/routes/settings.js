const express = require('express');
const router = express.Router();
const store = require('../store');

router.get('/', (req, res) => {
  res.json({ strategy: store.state.strategy, credentials: { connected: store.state.credentials.connected, apiKey: store.state.credentials.apiKey ? '***' : '' } });
});

router.post('/strategy', (req, res) => {
  const { timeframe, lots, emaShort, emaLong, emaAngleThreshold, instruments, maxTradesPerDay } = req.body;
  store.updateStrategy({ timeframe, lots, emaShort, emaLong, emaAngleThreshold, instruments, maxTradesPerDay });
  res.json({ success: true, strategy: store.state.strategy });
});

module.exports = router;
