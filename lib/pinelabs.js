// Pine Labs POS machines (Plutus terminals), two ways to connect, chosen per restaurant:
//  - Internet ("Cloud Integration" API): Food Lens calls Pine Labs' cloud, any payment mode the machine offers (card, UPI, QR, wallets).
//  - Counter PC ("Wired Integration"): the machine is wired to the billing PC, whose PADController listens on port 8082 and cannot be reached from the internet,
//    so a small bridge program on that PC (public/pos-bridge/pos-bridge.js) fetches queued payments from Food Lens and talks to PADController (card sales).
// Either way the flow is the same:
//   Food Lens sends the amount to the machine, the customer pays there (card, QR, wallet: whatever the machine offers),
//   and when the machine approves, the bill or order is marked paid with the machine's details (RRN, approval code, card type).
// Each restaurant uses its own Pine Labs merchant credentials, saved encrypted. Field names follow Pine Labs' Cloud Integration document
// (MerchantID, SecurityToken, StoreId, ClientId, TransactionNumber, AllowedPaymentMode, Amount in paise, PlutusTransactionReferenceID).
// Check against the live document during UAT: how a "still waiting" status looks is read from the response message (see interpret()).
const crypto = require('crypto');
const { cols, nextId } = require('./db');
const { encrypt, decrypt } = require('./vault');
const svc = require('./service');
const { HttpError } = svc;
const orders = require('./orders');

const BASE = { uat: 'https://www.plutuscloudserviceuat.in:8201', prod: 'https://www.plutuscloudservice.in:8201' };
const PATH = '/API/CloudBasedIntegration/V1/';
const GIVE_UP_MS = 10 * 60 * 1000;
let doFetch = (...a) => fetch(...a); // swapped in tests
const setFetch = f => { doFetch = f; };

const digits = (v, what, max, required) => { v = String(v ?? '').trim(); if (!v && !required) return ''; if (!new RegExp(`^\\d{1,${max}}$`).test(v)) throw new HttpError(400, `${what} must be numbers only`); return v; };
const BRIDGE_ALIVE_MS = 45 * 1000; // the bridge asks for work every couple of seconds; silent for longer than this means it is not running
const wired = r => r.pine_mode === 'wired';
const bridgeAlive = r => !!r.pine_bridge_seen && Date.now() - new Date(r.pine_bridge_seen).getTime() < BRIDGE_ALIVE_MS;
const cloudReady = r => !!(r.pine_mid && r.pine_token_enc && r.pine_store_id);
const view = r => ({ mode: wired(r) ? 'wired' : 'cloud', configured: wired(r) ? !!r.pine_bridge_hash : cloudReady(r), merchant_id: r.pine_mid || '', store_id: r.pine_store_id || '', client_id: r.pine_client_id || '', env: r.pine_env === 'prod' ? 'prod' : 'uat', has_token: !!r.pine_token_enc, has_bridge_key: !!r.pine_bridge_hash, bridge_connected: bridgeAlive(r) });
const restaurant = rid => cols.restaurants.findOne({ _id: rid });
const getSettings = async rid => view(await restaurant(rid));
// Is the POS machine connection ready to take a payment right now? Cloud: the details are saved (Pine Labs' document has no "ping" call, so the first payment is the real test).
// Wired: the bridge program on the counter PC has been in touch within the last 45 seconds.
async function status(rid) {
  const v = view(await restaurant(rid));
  if (!v.configured) return { configured: false, mode: v.mode, ready: false, message: 'No POS machine is connected, so the payment is recorded by hand.' };
  if (v.mode === 'wired' && !v.bridge_connected) return { configured: true, mode: 'wired', ready: false, message: 'The POS bridge is not running on the counter PC. Start it there (Orders & staff → Online payments shows the command), then press Proceed again.' };
  return { configured: true, mode: v.mode, ready: true, message: v.mode === 'wired' ? 'The counter PC bridge is running.' : `POS machine connected (${v.env === 'prod' ? 'live' : 'test'}).` };
}
async function saveSettings(rid, b = {}) {
  if (b.remove === true) { await cols.restaurants.updateOne({ _id: rid }, { $unset: { pine_mid: '', pine_token_enc: '', pine_store_id: '', pine_client_id: '', pine_env: '', pine_mode: '', pine_bridge_hash: '', pine_bridge_seen: '' } }); return getSettings(rid); }
  if (b.mode === 'wired') { await cols.restaurants.updateOne({ _id: rid }, { $set: { pine_mode: 'wired' } }); return getSettings(rid); }
  const set = { pine_mid: digits(b.merchant_id, 'The Merchant ID', 12, true), pine_store_id: digits(b.store_id, 'The Store ID', 12, true), pine_client_id: digits(b.client_id, 'The Client ID', 12, false), pine_env: b.env === 'prod' ? 'prod' : 'uat', pine_mode: 'cloud' };
  if (b.security_token) set.pine_token_enc = encrypt(svc.text(b.security_token, 80));
  const cur = await restaurant(rid);
  if (!set.pine_token_enc && !cur.pine_token_enc) throw new HttpError(400, 'Please enter the Security Token');
  await cols.restaurants.updateOne({ _id: rid }, { $set: set });
  return getSettings(rid);
}

// The bridge program on the counter PC proves itself with a key made here, shown once; only its hash is kept.
async function makeBridgeKey(rid) {
  const key = crypto.randomBytes(24).toString('hex');
  await cols.restaurants.updateOne({ _id: rid }, { $set: { pine_mode: 'wired', pine_bridge_hash: crypto.createHash('sha256').update(key).digest('hex'), pine_bridge_seen: null } });
  return { key };
}
async function bridgeRestaurant(token) {
  if (!token || token.length < 20) return null;
  const r = await cols.restaurants.findOne({ pine_bridge_hash: crypto.createHash('sha256').update(String(token)).digest('hex') });
  if (r) await cols.restaurants.updateOne({ _id: r._id }, { $set: { pine_bridge_seen: new Date() } });
  return r;
}

async function plutus(r, name, body) {
  const res = await doFetch(BASE[r.pine_env === 'prod' ? 'prod' : 'uat'] + PATH + name, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(25000),
    body: JSON.stringify({ MerchantID: Number(r.pine_mid), SecurityToken: decrypt(r.pine_token_enc), ...body }),
  });
  const j = await res.json().catch(() => null);
  if (!j) throw new HttpError(502, 'The POS service did not answer. Please try again.');
  return j;
}
const tag = (data, name) => (Array.isArray(data) ? data : []).find(t => String(t.Tag || t.tag).toLowerCase() === name.toLowerCase())?.Value ?? null;

// Reads Pine Labs' reply to a status request: approved, failed for good, or still waiting on the machine.
function interpret(j) {
  const msg = String(j.ResponseMessage || '');
  if (Number(j.ResponseCode) === 0 && /approved|success/i.test(msg)) return 'approved';
  if (/declin|fail|reject|cancel|expired|timeout|time out|void|invalid|not approved/i.test(msg)) return 'failed';
  return 'waiting';
}

const out = (d, extra = {}) => ({ id: d._id, kind: d.kind, status: d.status, amount: d.amount / 100, message: d.message || '', ...extra });

async function start(u, kind, payload = {}) {
  const r = await restaurant(u.restaurant_id);
  if (!view(r).configured) throw new HttpError(409, 'The POS machine is not set up yet. Add your Pine Labs details under Orders & staff → Online payments.');
  if (wired(r) && !bridgeAlive(r)) throw new HttpError(409, 'The POS bridge on your counter PC is not running. Start it there, then try again.');
  let amount, data;
  if (kind === 'bill') { const q = await orders.quoteBill(u, payload); amount = q.t.total; data = { lines: (payload.items || []).map(l => ({ item_id: Number(l.item_id), qty: Number(l.qty) })), name: payload.name || '', mobile: payload.mobile || '' }; }
  else {
    const q = await orders.posQuote(u, payload.order_id, payload.tip); amount = q.total; data = { order_id: q.order._id, tip: q.tip / 100 };
    const open = await cols.pos_payments.findOne({ restaurant_id: r._id, kind: 'order', 'data.order_id': q.order._id, status: 'sent' });
    if (open) return out(open); // already on the machine: do not send it twice
  }
  if (!(amount > 0)) throw new HttpError(400, 'There is nothing to pay');
  const id = await nextId('pos_payments');
  const doc = { _id: id, restaurant_id: r._id, kind, data, amount, channel: wired(r) ? 'wired' : 'cloud', status: wired(r) ? 'queued' : 'sent', txn_no: `FL${r._id}X${id}`, ptrid: null, message: '', created_at: new Date(), by: u.name || u.role };
  await cols.pos_payments.insertOne(doc);
  if (doc.channel === 'wired') return out(doc); // the bridge on the counter PC picks it up
  let j;
  try {
    j = await plutus(r, 'UploadBilledTransaction', { TransactionNumber: doc.txn_no, SequenceNumber: 1, AllowedPaymentMode: '0', Amount: amount, TotalInvoiceAmount: amount, UserID: (String(u.name || 'cashier').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 15) || 'CASHIER'),
      StoreId: Number(r.pine_store_id), ...(r.pine_client_id && { ClientId: Number(r.pine_client_id) }), AutoCancelDurationInMinutes: 8 });
  } catch (e) { await cols.pos_payments.updateOne({ _id: id }, { $set: { status: 'error', message: e.message } }); throw e; }
  if (Number(j.ResponseCode) !== 0 || !j.PlutusTransactionReferenceID) {
    await cols.pos_payments.updateOne({ _id: id }, { $set: { status: 'error', message: j.ResponseMessage || 'Rejected' } });
    throw new HttpError(502, `The POS machine did not accept the payment: ${j.ResponseMessage || 'unknown reason'}`);
  }
  await cols.pos_payments.updateOne({ _id: id }, { $set: { ptrid: j.PlutusTransactionReferenceID } });
  return out({ ...doc, ptrid: j.PlutusTransactionReferenceID });
}

function posFromTags(d, data) { // the details Pine Labs' cloud returns on approval
  return { ptrid: d.ptrid, txn_no: d.txn_no, rrn: tag(data, 'RRN'), approval: tag(data, 'ApprovalCode'), mode: tag(data, 'PaymentMode'), card_type: tag(data, 'Card Type'), card_last4: String(tag(data, 'Card Number') || '').replace(/\D/g, '').slice(-4) || null, tid: tag(data, 'TID'), at: new Date() };
}
async function finish(u, d, pos) { // the machine approved: record it once
  const claim = await cols.pos_payments.updateOne({ _id: d._id, status: 'sent' }, { $set: { status: 'finishing' } });
  if (!claim.modifiedCount) return null; // another refresh is already recording it
  try {
    let result;
    if (d.kind === 'bill') result = { bill_id: (await orders.createBill(u, { method: 'pos', items: d.data.lines, name: d.data.name, mobile: d.data.mobile, idem_key: `pos-${d._id}` }, { pos }))._id };
    else { await orders.markPaidAtCounter(u, d.data.order_id, { method: 'pos', tip: d.data.tip }, { pos }); result = { order_id: d.data.order_id }; }
    await cols.pos_payments.updateOne({ _id: d._id }, { $set: { status: 'approved', message: 'Payment received', pos, result } });
  } catch (e) { // paid on the machine but could not be recorded: keep the evidence and tell the staff
    await cols.pos_payments.updateOne({ _id: d._id }, { $set: { status: 'paid_unrecorded', message: e.message, pos } });
  }
  return cols.pos_payments.findOne({ _id: d._id });
}

async function refresh(u, id) {
  const r = await restaurant(u.restaurant_id);
  let d = await cols.pos_payments.findOne({ _id: Number(id), restaurant_id: u.restaurant_id });
  if (!d) throw new HttpError(404, 'Payment not found');
  if (d.channel === 'wired') { // nothing to ask Pine Labs: the bridge reports the result; give up if the counter PC never answers
    const age = Date.now() - new Date(d.created_at).getTime();
    if ((d.status === 'queued' && age > 120 * 1000) || (d.status === 'sent' && age > 6 * 60 * 1000)) { await cols.pos_payments.updateOne({ _id: d._id, status: { $in: ['queued', 'sent'] } }, { $set: { status: 'timeout', message: d.status === 'queued' ? 'The counter PC did not pick it up' : 'The machine did not finish in time' } }); d = await cols.pos_payments.findOne({ _id: d._id }); }
  } else if (d.status === 'sent' && d.ptrid) {
    try {
      const j = await plutus(r, 'GetCloudBasedTxnStatus', { StoreId: Number(r.pine_store_id), ...(r.pine_client_id && { ClientId: Number(r.pine_client_id) }), PlutusTransactionReferenceID: d.ptrid, TransactionNumber: d.txn_no });
      const state = interpret(j);
      if (state === 'approved') d = (await finish(u, d, posFromTags(d, j.TransactionData || []))) || await cols.pos_payments.findOne({ _id: d._id });
      else if (state === 'failed') { await cols.pos_payments.updateOne({ _id: d._id, status: 'sent' }, { $set: { status: 'failed', message: j.ResponseMessage || 'Not approved' } }); d = await cols.pos_payments.findOne({ _id: d._id }); }
      else if (Date.now() - new Date(d.created_at).getTime() > GIVE_UP_MS) { await cols.pos_payments.updateOne({ _id: d._id, status: 'sent' }, { $set: { status: 'timeout', message: 'The machine did not finish in time' } }); d = await cols.pos_payments.findOne({ _id: d._id }); }
    } catch (e) { /* a network blip: the next refresh tries again */ }
  }
  let extra = {};
  if (d.status === 'approved' && d.result?.bill_id) extra.bill = orders.billOut(await cols.orders.findOne({ _id: d.result.bill_id }));
  if (d.status === 'approved' && d.result?.order_id) extra.order_id = d.result.order_id;
  return out(d, extra);
}

async function cancel(u, id) {
  const r = await restaurant(u.restaurant_id);
  const d = await cols.pos_payments.findOne({ _id: Number(id), restaurant_id: u.restaurant_id });
  if (!d) throw new HttpError(404, 'Payment not found');
  if (d.status !== 'sent' && d.status !== 'queued') return refresh(u, id);
  if (d.channel === 'wired') {
    if (d.status === 'sent') throw new HttpError(409, 'It is already on the machine. Press cancel on the machine itself.');
    await cols.pos_payments.updateOne({ _id: d._id, status: 'queued' }, { $set: { status: 'cancelled', message: 'Cancelled' } });
    return out(await cols.pos_payments.findOne({ _id: d._id }));
  }
  if (d.ptrid) {
    const j = await plutus(r, 'CancelTransaction', { StoreID: Number(r.pine_store_id), ...(r.pine_client_id && { ClientID: Number(r.pine_client_id) }), PlutusTransactionReferenceID: d.ptrid, Amount: d.amount });
    if (Number(j.ResponseCode) !== 0) { const cur = await refresh(u, id); if (cur.status === 'sent') throw new HttpError(409, `The machine could not cancel it: ${j.ResponseMessage || 'it may already be in progress'}`); return cur; }
  }
  await cols.pos_payments.updateOne({ _id: d._id, status: 'sent' }, { $set: { status: 'cancelled', message: 'Cancelled' } });
  return out(await cols.pos_payments.findOne({ _id: d._id }));
}

// ---- the bridge program on the counter PC (wired machines) ----
const bridgeUser = r => ({ restaurant_id: r._id, role: 'owner', name: 'POS machine' });
async function bridgeNext(r) { // the oldest queued payment becomes the bridge's job
  const d = await cols.pos_payments.findOneAndUpdate({ restaurant_id: r._id, channel: 'wired', status: 'queued' }, { $set: { status: 'sent', picked_at: new Date() } }, { sort: { _id: 1 }, returnDocument: 'after' });
  return d ? { id: d._id, amount_paise: d.amount, ref: d.txn_no } : null;
}
// `b` is what PADController answered, already read by the bridge. A non-empty approval code means the card was charged.
async function bridgeResult(r, id, b = {}) {
  const d = await cols.pos_payments.findOne({ _id: Number(id), restaurant_id: r._id, channel: 'wired' });
  if (!d) throw new HttpError(404, 'Payment not found');
  if (d.status !== 'sent') return out(d);
  const approval = String(b.approval_code || '').trim();
  if (b.ok && approval) {
    const pos = { ptrid: null, txn_no: d.txn_no, rrn: b.rrn || null, approval, mode: 'Card', card_type: b.card_type || null, card_last4: String(b.card_number || '').replace(/\D/g, '').slice(-4) || null, tid: b.terminal_id || null, at: new Date() };
    return out((await finish(bridgeUser(r), d, pos)) || await cols.pos_payments.findOne({ _id: d._id }));
  }
  await cols.pos_payments.updateOne({ _id: d._id, status: 'sent' }, { $set: { status: 'failed', message: String(b.host_response || b.error || 'Not approved').slice(0, 120) } });
  return out(await cols.pos_payments.findOne({ _id: d._id }));
}
// Pine Labs can post the result to a URL we give them (real-time update). The post is not signed, so it only makes us ask Pine Labs for the real status.
async function onPostback(rid, ptrid) {
  const d = await cols.pos_payments.findOne({ restaurant_id: rid, ptrid: Number(ptrid), status: 'sent' });
  if (d) await refresh(bridgeUser({ _id: rid }), d._id);
}
module.exports = { status, getSettings, saveSettings, makeBridgeKey, bridgeRestaurant, bridgeNext, bridgeResult, onPostback, start, refresh, cancel, setFetch, interpret };
