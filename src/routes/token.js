const express = require('express');
const router = express.Router();
const axios = require('axios');
const crypto = require('crypto');
const store = require('../store');

// Step 1: Return the Zerodha login URL
router.get('/login-url', (req, res) => {
  const { apiKey } = store.state.credentials;
  if (!apiKey) return res.json({ success: false, error: 'API key not set. Go to Settings first.' });
  const url = `https://kite.zerodha.com/connect/login?api_key=${apiKey}&v=3`;
  res.json({ success: true, url });
});

// Step 2: Exchange request_token for access_token
router.post('/generate', async (req, res) => {
  const { requestToken, apiSecret } = req.body;
  const { apiKey } = store.state.credentials;

  if (!apiKey || !requestToken || !apiSecret) {
    return res.json({ success: false, error: 'apiKey, requestToken and apiSecret are all required' });
  }

  // Checksum = SHA256(api_key + request_token + api_secret)
  const checksum = crypto
    .createHash('sha256')
    .update(apiKey + requestToken + apiSecret)
    .digest('hex');

  try {
    const response = await axios.post(
      'https://api.kite.trade/session/token',
      new URLSearchParams({ api_key: apiKey, request_token: requestToken, checksum }).toString(),
      {
        headers: {
          'X-Kite-Version': '3',
          'Content-Type': 'application/x-www-form-urlencoded'
        }
      }
    );

    const data = response.data?.data;
    if (!data?.access_token) {
      return res.json({ success: false, error: 'No access token in response' });
    }

    // Auto-save to store
    store.updateCredentials({ accessToken: data.access_token, connected: false });

    // Validate the new token
    const zerodha = require('../services/zerodhaService');
    const validation = await zerodha.validateSession();

    res.json({
      success: true,
      access_token: data.access_token,
      user_name: data.user_name,
      email: data.email,
      login_time: data.login_time,
      connected: validation.success
    });
  } catch (e) {
    const msg = e.response?.data?.message || e.message;
    res.json({ success: false, error: msg });
  }
});

module.exports = router;