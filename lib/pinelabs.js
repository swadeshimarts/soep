// Pine Labs POS machines (Plutus terminals) through their "Cloud Integration" API:
//   Food Lens sends the amount to the machine, the customer pays there (card, QR, wallet: whatever the machine offers),
//   and when the machine approves, the bill or order is marked paid with the machine's details (RRN, approval code, card type).
// Each restaurant uses its own Pine Labs merchant credentials, saved encrypted. Field names follow Pine Labs' Cloud Integration document
// (MerchantID, SecurityToken, StoreId, ClientId, TransactionNumber, AllowedPaymentMode, Amount in paise, PlutusTransactionReferenceID).
// Check against the live document during UAT: how a "still waiting" status looks is read from the response message (see interpret()).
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
const view = r => ({ configured: !!(r.pine_mid && r.pine_token_enc && r.pine_store_id), merchant_id: r.pine_mid || '', store_id: r.pine_store_id || '', client_id: r.pine_client_id || '', env: r.pine_env === 'prod' ? 'prod' : 'uat', has_token: !!r.pine_token_enc });
const restaurant = rid => cols.restaurants.findOne({ _id: rid });
const getSettings = async rid => view(await restaurant(rid));
async function saveSettings(rid, b = {}) {
  if (b.remove === true) { await cols.restaurants.updateOne({ _id: rid }, { $unset: { pine_mid: '', pine_token_enc: '', pine_store_id: '', pine_client_id: '', pine_env: '' } }); return getSettings(rid); }
  const set = { pine_mid: digits(b.merchant_id, 'The Merchant ID', 12, true), pine_store_id: digits(b.store_id, 'The Store ID', 12, true), pine_client_id: digits(b.client_id, 'The Client ID', 12, false), pine_env: b.env === 'prod' ? 'prod' : 'uat' };
  if (b.security_token) set.pine_token_enc = encrypt(svc.text(b.security_token, 80));
  const cur = await restaurant(rid);
  if (!set.pine_token_enc && !cur.pine_token_enc) throw new HttpError(400, 'Please enter the Security Token');
  await cols.restaurants.updateOne({ _id: rid }, { $set: set });
  return getSettings(rid);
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
  let amount, data;
  if (kind === 'bill') { const q = await orders.quoteBill(u, payload); amount = q.t.total; data = { lines: (payload.items || []).map(l => ({ item_id: Number(l.item_id), qty: Number(l.qty) })), name: payload.name || '', mobile: payload.mobile || '' }; }
  else {
    const q = await orders.posQuote(u, payload.order_id, payload.tip); amount = q.total; data = { order_id: q.order._id, tip: q.tip / 100 };
    const open = await cols.pos_payments.findOne({ restaurant_id: r._id, kind: 'order', 'data.order_id': q.order._id, status: 'sent' });
    if (open) return out(open); // already on the machine: do not send it twice
  }
  if (!(amount > 0)) throw new HttpError(400, 'There is nothing to pay');
  const id = await nextId('pos_payments');
  const doc = { _id: id, restaurant_id: r._id, kind, data, amount, status: 'sent', txn_no: `FL${id}`, ptrid: null, message: '', created_at: new Date(), by: u.name || u.role };
  await cols.pos_payments.insertOne(doc);
  let j;
  try {
    j = await plutus(r, 'UploadBilledTransaction', { TransactionNumber: doc.txn_no, SequenceNumber: '1', AllowedPaymentMode: '0', Amount: amount, TotalInvoiceAmount: amount, UserID: String(u.name || 'cashier').slice(0, 20),
      StoreId: Number(r.pine_store_id), ...(r.pine_client_id && { ClientId: Number(r.pine_client_id) }), AutoCancelDurationInMinutes: 8 });
  } catch (e) { await cols.pos_payments.updateOne({ _id: id }, { $set: { status: 'error', message: e.message } }); throw e; }
  if (Number(j.ResponseCode) !== 0 || !j.PlutusTransactionReferenceID) {
    await cols.pos_payments.updateOne({ _id: id }, { $set: { status: 'error', message: j.ResponseMessage || 'Rejected' } });
    throw new HttpError(502, `The POS machine did not accept the payment: ${j.ResponseMessage || 'unknown reason'}`);
  }
  await cols.pos_payments.updateOne({ _id: id }, { $set: { ptrid: j.PlutusTransactionReferenceID } });
  return out({ ...doc, ptrid: j.PlutusTransactionReferenceID });
}

async function finish(u, d, j) { // the machine approved: record it once
  const data = j.TransactionData || [];
  const pos = { ptrid: d.ptrid, txn_no: d.txn_no, rrn: tag(data, 'RRN'), approval: tag(data, 'ApprovalCode'), mode: tag(data, 'PaymentMode'), card_type: tag(data, 'Card Type'), card_last4: String(tag(data, 'Card Number') || '').replace(/\D/g, '').slice(-4) || null, tid: tag(data, 'TID'), at: new Date() };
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
  if (d.status === 'sent' && d.ptrid) {
    try {
      const j = await plutus(r, 'GetCloudBasedTxnStatus', { StoreId: Number(r.pine_store_id), ...(r.pine_client_id && { ClientId: Number(r.pine_client_id) }), PlutusTransactionReferenceID: d.ptrid, TransactionNumber: d.txn_no });
      const state = interpret(j);
      if (state === 'approved') d = (await finish(u, d, j)) || await cols.pos_payments.findOne({ _id: d._id });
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
  if (d.status !== 'sent') return refresh(u, id);
  if (d.ptrid) {
    const j = await plutus(r, 'CancelTransaction', { StoreID: Number(r.pine_store_id), ...(r.pine_client_id && { ClientID: Number(r.pine_client_id) }), PlutusTransactionReferenceID: d.ptrid, Amount: d.amount });
    if (Number(j.ResponseCode) !== 0) { const cur = await refresh(u, id); if (cur.status === 'sent') throw new HttpError(409, `The machine could not cancel it: ${j.ResponseMessage || 'it may already be in progress'}`); return cur; }
  }
  await cols.pos_payments.updateOne({ _id: d._id, status: 'sent' }, { $set: { status: 'cancelled', message: 'Cancelled' } });
  return out(await cols.pos_payments.findOne({ _id: d._id }));
}
module.exports = { getSettings, saveSettings, start, refresh, cancel, setFetch, interpret };
