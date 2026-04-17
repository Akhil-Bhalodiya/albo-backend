const express = require('express');
const router = express.Router();
const store = require('../store');
const moment = require('moment');

router.get('/stats', (req, res) => {
  store.recalcStats();
  res.json({ stats: store.state.stats });
});

router.get('/summary', (req, res) => {
  const allTrades = [...store.state.closedTrades];
  const now = moment();

  const todayTrades = allTrades.filter(t => moment(t.exitTime).isSame(now, 'day'));
  const weekTrades = allTrades.filter(t => moment(t.exitTime).isSame(now, 'week'));
  const monthTrades = allTrades.filter(t => moment(t.exitTime).isSame(now, 'month'));

  function summarize(trades) {
    const wins = trades.filter(t => t.pnl > 0);
    const losses = trades.filter(t => t.pnl <= 0);
    return {
      total: trades.length,
      wins: wins.length,
      losses: losses.length,
      pnl: trades.reduce((s, t) => s + (t.pnl || 0), 0),
      winRate: trades.length ? ((wins.length / trades.length) * 100).toFixed(1) : 0,
      avgPnl: trades.length ? (trades.reduce((s, t) => s + (t.pnl || 0), 0) / trades.length).toFixed(2) : 0
    };
  }

  res.json({
    today: summarize(todayTrades),
    week: summarize(weekTrades),
    month: summarize(monthTrades),
    all: summarize(allTrades),
    openTrades: store.state.liveTrades.length,
    paperOpenTrades: store.state.paperOpenTrades.length
  });
});

router.get('/pnl-chart', (req, res) => {
  const { period = 'month' } = req.query;
  const allTrades = [...store.state.closedTrades];
  const now = moment();
  let trades = allTrades;

  if (period === 'today') trades = allTrades.filter(t => moment(t.exitTime).isSame(now, 'day'));
  else if (period === 'week') trades = allTrades.filter(t => moment(t.exitTime).isSame(now, 'week'));
  else if (period === 'month') trades = allTrades.filter(t => moment(t.exitTime).isSame(now, 'month'));

  // Group by day
  const daily = {};
  trades.forEach(t => {
    const day = moment(t.exitTime).format('YYYY-MM-DD');
    if (!daily[day]) daily[day] = { date: day, pnl: 0, trades: 0, cumPnl: 0 };
    daily[day].pnl += t.pnl || 0;
    daily[day].trades++;
  });

  const sorted = Object.values(daily).sort((a, b) => a.date.localeCompare(b.date));
  let cum = 0;
  sorted.forEach(d => { cum += d.pnl; d.cumPnl = cum; });

  res.json({ data: sorted });
});

router.get('/trades-chart', (req, res) => {
  const allTrades = [...store.state.closedTrades];
  const winsByType = { CE: 0, PE: 0 };
  const lossesByType = { CE: 0, PE: 0 };

  allTrades.forEach(t => {
    if (t.pnl > 0) winsByType[t.type] = (winsByType[t.type] || 0) + 1;
    else lossesByType[t.type] = (lossesByType[t.type] || 0) + 1;
  });

  res.json({
    byType: [
      { name: 'CALL (CE)', wins: winsByType.CE || 0, losses: lossesByType.CE || 0 },
      { name: 'PUT (PE)', wins: winsByType.PE || 0, losses: lossesByType.PE || 0 }
    ]
  });
});

module.exports = router;
