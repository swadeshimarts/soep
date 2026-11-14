// Direct UPI payment: the restaurant saves its UPI ID and (optionally) the QR code from its UPI app. At the menu, a guest's phone opens its own
// payment app (Google Pay, PhonePe, Paytm ...) with this UPI ID and the bill amount filled in; the money goes straight to the restaurant's bank.
// There is no callback from UPI apps, so the team confirms the money arrived and marks the order paid (the order shows "Paying by UPI").
const { cols } = require('./db');
const svc = require('./service');
const { HttpError } = svc;
const { saveImageData, removeImage } = require('./uploads');
const { BASE_PATH } = require('./config');

const UPI_ID = /^[a-z0-9][a-z0-9._-]{1,63}@[a-z][a-z0-9]{1,31}$/i;   // name@bank
const flag = v => v === true || v === 'true' || v === 1 || v === '1' || v === 'on';
const qrUrl = f => (f ? `${BASE_PATH}/uploads/${f}` : null);

const out = r => ({ upi_id: r.upi_id || '', qr: qrUrl(r.upi_qr), payee: r.name });
async function getSettings(rid) { return out(await cols.restaurants.findOne({ _id: rid })); }

async function saveSettings(rid, body = {}) {
  const cur = await cols.restaurants.findOne({ _id: rid }), set = {};
  if (body.upi_id !== undefined) {
    const id = String(body.upi_id || '').trim().replace(/\s+/g, '');
    if (id && !UPI_ID.test(id)) throw new HttpError(400, 'That does not look like a UPI ID. It looks like name@bank, for example spicegarden@okhdfcbank.');
    set.upi_id = id;
  }
  if (body.qr) { set.upi_qr = saveImageData(body.qr); removeImage(cur.upi_qr); }          // a new picture of the QR code
  else if (flag(body.remove_qr)) { set.upi_qr = null; removeImage(cur.upi_qr); }
  if (Object.keys(set).length) await cols.restaurants.updateOne({ _id: rid }, { $set: set });
  return getSettings(rid);
}

// what the guest's menu page gets: null when nothing is set up
const forGuest = r => (r.upi_id || r.upi_qr ? { id: r.upi_id || '', qr: qrUrl(r.upi_qr) } : null);

module.exports = { getSettings, saveSettings, forGuest, UPI_ID };
