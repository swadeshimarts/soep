// Razorpay helpers (plain REST, no SDK). Each restaurant uses its own keys, so the money goes straight to that restaurant.
const crypto = require('crypto');
const { HttpError } = require('./service');

const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');
const same = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// Razorpay Checkout returns a signature over "<order_id>|<payment_id>" made with the restaurant's key secret.
const verifyPayment = (secret, orderId, paymentId, signature) => same(hmac(secret, `${orderId}|${paymentId}`), signature);
// Webhooks are signed over the raw request body with the webhook secret.
const verifyWebhook = (secret, rawBody, signature) => same(hmac(secret, rawBody), signature);

let createOrderImpl = async ({ keyId, secret, amount, receipt }) => {
  const res = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { authorization: 'Basic ' + Buffer.from(`${keyId}:${secret}`).toString('base64'), 'content-type': 'application/json' },
    body: JSON.stringify({ amount, currency: 'INR', receipt }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new HttpError(502, 'The payment provider did not accept the request. Please try again or pay at the counter.');
  return res.json();
};
const createOrder = args => createOrderImpl(args);
const setCreateOrder = fn => { createOrderImpl = fn; }; // tests replace the network call

module.exports = { verifyPayment, verifyWebhook, createOrder, setCreateOrder, hmac };
