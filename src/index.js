require('dotenv').config();
const express = require('express');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');
const bodyParser = require('body-parser');

const tradingRoutes = require('./routes/trading');
const backtestRoutes = require('./routes/backtest');
const papertradeRoutes = require('./routes/papertrade');
const dashboardRoutes = require('./routes/dashboard');
const settingsRoutes = require('./routes/settings');
const tokenRoutes = require('./routes/token');
const ZerodhaService = require('./services/zerodhaService');
const TradeEngine = require('./services/tradeEngine');
const store = require('./store');

const app = express();
const server = http.createServer(app);
const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:3000';

const io = new Server(server, {
  cors: {
    origin: [FRONTEND_URL, 'http://localhost:3000', 'http://127.0.0.1:3000'],
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    credentials: true
  }
});

app.use(cors({
  origin: [FRONTEND_URL, 'http://localhost:3000', 'http://127.0.0.1:3000'],
  credentials: true
}));
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// Attach io to app
app.set('io', io);
app.set('store', store);

// Routes
app.use('/api/token', tokenRoutes);
app.use('/api/trading', tradingRoutes);
app.use('/api/backtest', backtestRoutes);
app.use('/api/papertrade', papertradeRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/settings', settingsRoutes);

app.get('/api/health', (req, res) => res.json({ status: 'ok', time: new Date() }));

io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);
  // Send current store state on connect
  socket.emit('state', store.getState());
  socket.on('disconnect', () => console.log('Client disconnected:', socket.id));
});

// Attach io to store for broadcasts
store.setIO(io);

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`🚀 Zerodha Algo Trader backend running on port ${PORT}`);
});

module.exports = { app, io };