const express = require('express');
const router  = express.Router();
const { runBacktest } = require('../services/backtestService');

function istDateRange(daysBack) {
  const nowIST = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const toStr  = nowIST.toISOString().split('T')[0];
  const fromDate = new Date(nowIST);
  fromDate.setUTCDate(fromDate.getUTCDate() - daysBack);
  const fromStr = fromDate.toISOString().split('T')[0];
  return { from: fromStr, to: toStr };
}

router.post('/run', async (req, res) => {
  try {
    const {
      underlying = 'NIFTY 50', fromDate, toDate,
      strategy = 'EMA_CROSSOVER', timeframe = '5',
      emaShort = 9, emaLong = 15, emaAngleThreshold = 30,
      lots = 1, lotSize = 50, allowCE = true, allowPE = true
    } = req.body;

    if (!fromDate || !toDate) return res.json({ success: false, error: 'fromDate and toDate required' });

    const result = await runBacktest({
      underlying, fromDate, toDate, strategy,
      timeframe: timeframe.toString(),
      emaShort: parseInt(emaShort), emaLong: parseInt(emaLong),
      emaAngleThreshold: parseFloat(emaAngleThreshold),
      lots: parseInt(lots), lotSize: parseInt(lotSize),
      allowCE: allowCE === true || allowCE === 'true',
      allowPE: allowPE === true || allowPE === 'true'
    });
    res.json(result);
  } catch (e) {
    console.error('Backtest error:', e);
    res.json({ success: false, error: e.message });
  }
});

function presetHandler(daysBack, label) {
  return async (req, res) => {
    const {
      underlying = 'NIFTY 50', strategy = 'EMA_CROSSOVER', timeframe = '5',
      emaShort = 9, emaLong = 15, emaAngleThreshold = 30,
      lots = 1, lotSize = 50, allowCE = 'true', allowPE = 'true'
    } = req.query;
    const { from, to } = istDateRange(daysBack);
    try {
      const result = await runBacktest({
        underlying, fromDate: `${from} 09:15:00`, toDate: `${to} 15:30:00`,
        strategy, timeframe,
        emaShort: parseInt(emaShort), emaLong: parseInt(emaLong),
        emaAngleThreshold: parseFloat(emaAngleThreshold),
        lots: parseInt(lots), lotSize: parseInt(lotSize),
        allowCE: allowCE === 'true', allowPE: allowPE === 'true'
      });
      res.json({ ...result, preset: label });
    } catch (e) {
      res.json({ success: false, error: e.message });
    }
  };
}

router.get('/today',     presetHandler(0,  'Today'));
router.get('/yesterday', presetHandler(1,  'Yesterday'));
router.get('/lastweek',  presetHandler(7,  'Last Week'));
router.get('/lastmonth', presetHandler(30, 'Last Month'));

module.exports = router;