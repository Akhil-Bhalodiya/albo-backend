const axios = require('axios');
const WebSocket = require('ws');
const store = require('../store');

const KITE_BASE_URL = 'https://api.kite.trade';
const KITE_WS_URL = 'wss://ws.kite.trade';

class ZerodhaService {
  constructor() {
    this.ws = null;
    this.subscribedTokens = new Map(); // symbol -> instrumentToken
    this.reconnectTimer = null;
    this.isConnected = false;
    this.tickCallbacks = [];
    this.messageBuffer = Buffer.alloc(0);
  }

  getHeaders() {
    const { apiKey, accessToken } = store.state.credentials;
    return {
      'X-Kite-Version': '3',
      'Authorization': `token ${apiKey}:${accessToken}`
    };
  }

  async validateSession() {
    try {
      const res = await axios.get(`${KITE_BASE_URL}/user/profile`, { headers: this.getHeaders() });
      store.updateCredentials({ connected: true });
      return { success: true, data: res.data.data };
    } catch (e) {
      store.updateCredentials({ connected: false });
      return { success: false, error: e.response?.data?.message || e.message };
    }
  }

  async getInstruments(exchange = 'NFO') {
    try {
      const res = await axios.get(`${KITE_BASE_URL}/instruments/${exchange}`, { headers: this.getHeaders() });
      return res.data;
    } catch (e) {
      console.error('Error fetching instruments:', e.message);
      return [];
    }
  }

  async getOptionInstrumentToken(underlying, strikePrice, optionType, expiry) {
    // Fetch NFO instruments and find matching option
    try {
      const instruments = await this.getInstruments('NFO');
      const match = instruments.find(i =>
        i.name === underlying &&
        i.strike === strikePrice &&
        i.instrument_type === optionType &&
        (!expiry || i.expiry === expiry)
      );
      return match || null;
    } catch (e) {
      console.error('Error getting option instrument:', e.message);
      return null;
    }
  }

  async getNearestExpiry(underlying) {
    try {
      const instruments = await this.getInstruments('NFO');
      const options = instruments
        .filter(i => i.name === underlying && i.instrument_type === 'CE')
        .sort((a, b) => new Date(a.expiry) - new Date(b.expiry));
      return options.length ? options[0].expiry : null;
    } catch (e) {
      return null;
    }
  }

  async getATMStrike(underlying, spotPrice) {
    // Round to nearest 50 for NIFTY, 100 for BANKNIFTY
    const strikeInterval = underlying.includes('BANK') ? 100 : 50;
    return Math.round(spotPrice / strikeInterval) * strikeInterval;
  }

  async getHistoricalData(instrumentToken, interval, fromDate, toDate) {
    console.log(instrumentToken, interval, fromDate, toDate, "historical data params main 11111111111111111")
    try {
      const from = fromDate;
      const to = toDate;
      console.log(from, to, "historical data params")
      const url = `${KITE_BASE_URL}/instruments/historical/${instrumentToken}/${interval}?from=${from}&to=${to}`;
      console.log(url,"'url")
      const res = await axios.get(url, { headers: this.getHeaders() });
      console.log(res, "res")
      return res.data.data?.candles || [];
    } catch (e) {
      console.error('Historical data error:', e.response?.data || e.message);
      return [];
    }
  }

  // Convert timeframe string to Kite interval
  getKiteInterval(timeframe) {
    const map = { '1': 'minute', '3': '3minute', '5': '5minute', '15': '15minute', '60': '60minute', 'day': 'day' };
    return map[timeframe] || '5minute';
  }

  async getLTP(tokens) {
    try {
      const q = tokens.map(t => `i=${t}`).join('&');
      const res = await axios.get(`${KITE_BASE_URL}/quote/ltp?${q}`, { headers: this.getHeaders() });
      return res.data.data;
    } catch (e) {
      console.error('LTP error:', e.message);
      return {};
    }
  }

  async placeOrder(params) {
    try {
      const res = await axios.post(`${KITE_BASE_URL}/orders/regular`, params, { headers: this.getHeaders() });
      return { success: true, orderId: res.data.data?.order_id };
    } catch (e) {
      console.error('Order error:', e.response?.data || e.message);
      return { success: false, error: e.response?.data?.message || e.message };
    }
  }

  async placeMarketOrder({ symbol, exchange, transactionType, quantity, product = 'MIS', orderType = 'MARKET' }) {
    return this.placeOrder({
      tradingsymbol: symbol,
      exchange,
      transaction_type: transactionType,
      quantity,
      product,
      order_type: orderType
    });
  }

  // WebSocket connection for live ticks
  connectWebSocket(instrumentTokens) {
    if (this.ws) {
      this.ws.close();
    }
    const { apiKey, accessToken } = store.state.credentials;
    const wsUrl = `${KITE_WS_URL}?api_key=${apiKey}&access_token=${accessToken}`;

    this.ws = new WebSocket(wsUrl);

    this.ws.on('open', () => {
      console.log('Zerodha WS connected');
      this.isConnected = true;
      store.broadcast('ws_status', { connected: true });
      // Subscribe to tokens
      this.subscribeTokens(instrumentTokens);
    });

    this.ws.on('message', (data) => {
      this.handleWSMessage(data);
    });

    this.ws.on('close', () => {
      console.log('Zerodha WS disconnected');
      this.isConnected = false;
      store.broadcast('ws_status', { connected: false });
      // Reconnect after 3s
      this.reconnectTimer = setTimeout(() => {
        if (store.state.strategy.enabled) {
          this.connectWebSocket(instrumentTokens);
        }
      }, 3000);
    });

    this.ws.on('error', (err) => {
      console.error('WS error:', err.message);
    });
  }

  subscribeTokens(tokens) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const msg = { a: 'subscribe', v: tokens };
    this.ws.send(JSON.stringify(msg));
    // Set mode to full
    const modeMsg = { a: 'mode', v: ['full', tokens] };
    this.ws.send(JSON.stringify(modeMsg));
  }

  handleWSMessage(data) {
    // Kite binary tick protocol parsing
    try {
      if (typeof data === 'string') {
        const json = JSON.parse(data);
        // Handle text messages (order updates etc)
        store.broadcast('ws_message', json);
        return;
      }
      // Binary packet
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (buf.length < 2) return;
      const numPackets = buf.readInt16BE(0);
      let offset = 2;
      for (let i = 0; i < numPackets; i++) {
        if (offset + 2 > buf.length) break;
        const pktLen = buf.readInt16BE(offset);
        offset += 2;
        if (pktLen === 0 || offset + pktLen > buf.length) break;
        const packet = buf.slice(offset, offset + pktLen);
        offset += pktLen;
        const tick = this.parseTickPacket(packet, pktLen);
        if (tick) {
          store.addTick(tick.instrument_token, tick);
          this.tickCallbacks.forEach(cb => cb(tick));
        }
      }
    } catch (e) {
      // ignore parse errors
    }
  }

  parseTickPacket(packet, len) {
    if (len < 8) return null;
    const token = packet.readInt32BE(0);
    const lastPrice = packet.readInt32BE(4) / 100;
    const tick = { instrument_token: token, last_price: lastPrice, timestamp: Date.now() };
    if (len >= 28) {
      tick.ohlc = {
        open: packet.readInt32BE(8) / 100,
        high: packet.readInt32BE(12) / 100,
        low: packet.readInt32BE(16) / 100,
        close: packet.readInt32BE(20) / 100
      };
      tick.volume = packet.readInt32BE(24);
    }
    return tick;
  }

  onTick(callback) {
    this.tickCallbacks.push(callback);
  }

  disconnectWebSocket() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.isConnected = false;
  }
}

module.exports = new ZerodhaService();