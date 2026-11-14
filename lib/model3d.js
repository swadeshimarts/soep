// Dish photo -> 3D model (.glb) for the guest menu's "View in AR", made by an open-source single-image-to-3D model (TripoSR by default)
// running on fal.ai. Nothing heavy runs on our server: we send the photo, poll, and save the .glb that comes back.
//
// Switched on by setting RODIN_API_KEY (Hyper3D Rodin; RODIN_TIER picks the quality tier) or FAL_KEY in the server environment. FAL_3D_MODEL picks the model (default fal-ai/triposr).
// A job lives on the dish: item.model_job = { status: processing | saving | done | failed, request_id, status_url, response_url, ... }.
// The browser polls GET /items/:id/model/job while the dashboard is open, and tick() (every few seconds, see server.js) finishes
// jobs even if the owner closed the page.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { cols } = require('./db');
const { UPLOAD_DIR } = require('./config');
const { isGlb, removeImage } = require('./uploads');

const err = (status, message) => Object.assign(new Error(message), { status });
const RODIN = () => !!process.env.RODIN_API_KEY; // Hyper3D Rodin is used when its key is set, otherwise fal.ai
const enabled = () => RODIN() || !!process.env.FAL_KEY;
const RODIN_API = 'https://api.hyper3d.com/api/v2';
const rodinAuth = () => ({ Authorization: `Bearer ${process.env.RODIN_API_KEY}` });
const publicHttps = u => { try { const h = new URL(u); return h.protocol === 'https:' && h.hostname.includes('.') && !/^[\d.]+$/.test(h.hostname) && h.hostname !== 'localhost'; } catch { return false; } };
const MODEL = () => (process.env.FAL_3D_MODEL || 'fal-ai/triposr').replace(/^\/+|\/+$/g, '');
const features = require('./features');
const DAILY = () => features.limit('model3d_daily'); // per restaurant per day (set under Setup control; the env value is the starting default): keeps a runaway loop from running up the bill
const TIMEOUT_MS = 15 * 60 * 1000, MAX_GLB = 30 * 1024 * 1024;
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

let doFetch = (...a) => fetch(...a); // swapped in tests
const setFetch = f => { doFetch = f; };
const auth = () => ({ Authorization: `Key ${process.env.FAL_KEY}` });
const queueUrl = u => typeof u === 'string' && u.startsWith('https://queue.fal.run/'); // only ever call the queue we submitted to
const mediaUrl = u => { try { const h = new URL(u); return h.protocol === 'https:' && /(^|\.)(fal\.media|fal\.run|fal\.ai)$/.test(h.hostname); } catch { return false; } };

async function start(rid, itemId) {
  await require('./demo').assertNotDemo(rid, 'Making a 3D model');   // a paid service: never from a practice restaurant
  if (!enabled()) throw err(501, '3D models are not switched on for this server');
  const item = await cols.items.findOne({ _id: Number(itemId), restaurant_id: rid });
  if (!item) throw err(404, 'Item not found');
  const ext = path.extname(item.image || '').toLowerCase();
  if (!MIME[ext]) throw err(400, 'Add a photo of the dish first (the picture tile cannot be turned into 3D)');
  if (item.model_job?.status === 'processing') return item;
  const day = new Date().toISOString().slice(0, 10);
  const c = await cols.counters.findOneAndUpdate({ _id: `m3d:${rid}:${day}` }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' });
  if (c.seq > await DAILY()) throw err(429, 'Today\'s limit for 3D models is used up. Please try again tomorrow.');
  let buf;
  try { buf = fs.readFileSync(path.join(UPLOAD_DIR, path.basename(item.image))); } catch { throw err(400, 'The photo file is missing. Please upload it again.'); }
  if (RODIN()) return startRodin(item, buf, ext);
  const res = await doFetch(`https://queue.fal.run/${MODEL()}`, {
    method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(60000),
    body: JSON.stringify({ image_url: `data:${MIME[ext]};base64,${buf.toString('base64')}`, output_format: 'glb', do_remove_background: true }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.request_id || !queueUrl(j.status_url) || !queueUrl(j.response_url)) {
    console.error('3D model request failed:', res.status, JSON.stringify(j).slice(0, 300));
    throw err(502, 'The 3D service did not accept the photo. Please try again later.');
  }
  await cols.items.updateOne({ _id: item._id }, { $set: { model_job: { status: 'processing', request_id: j.request_id, status_url: j.status_url, response_url: j.response_url, started_at: new Date(), error: null } } });
  return cols.items.findOne({ _id: item._id });
}

async function startRodin(item, buf, ext) {
  const form = new FormData();
  form.append('images', new Blob([buf], { type: MIME[ext] }), `dish${ext}`);
  form.append('tier', process.env.RODIN_TIER || 'Gen-2.5-Low'); form.append('geometry_file_format', 'glb');
  const res = await doFetch(`${RODIN_API}/rodin`, { method: 'POST', headers: rodinAuth(), body: form, signal: AbortSignal.timeout(60000) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.uuid || !j.jobs?.subscription_key || j.error) {
    console.error('Rodin request failed:', res.status, JSON.stringify(j).slice(0, 300));
    throw err(502, 'The 3D service did not accept the photo. Please try again later.');
  }
  await cols.items.updateOne({ _id: item._id }, { $set: { model_job: { status: 'processing', provider: 'rodin', task_uuid: j.uuid, subscription_key: j.jobs.subscription_key, rodin_status: 'Waiting', started_at: new Date(), error: null } } });
  return cols.items.findOne({ _id: item._id });
}

// Save a downloaded .glb as the dish's model: lighter for phones, checked by its header, replacing the old model.
async function saveGlb(item, buf) {
  if (buf.length > MAX_GLB) throw new Error('model too large');
  const name = crypto.randomUUID() + '.glb';
  fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
  if (!isGlb(name)) { removeImage(name); throw new Error('not a glb'); }
  await require('./glbopt').optimizeGlb(name);
  const cur = await cols.items.findOne({ _id: item._id });
  await cols.items.updateOne({ _id: item._id }, { $set: { model: name, 'model_job.status': 'done', 'model_job.error': null, 'model_job.finished_at': new Date() } });
  if (cur?.model) removeImage(cur.model);
}

// Rodin only reports Waiting / Generating / Done / Failed, so the percentage shown to the owner is an estimate (see service.itemOut).
async function settleRodin(item) {
  const job = item.model_job, again = () => cols.items.findOne({ _id: item._id });
  try {
    const st = await (await doFetch(`${RODIN_API}/status`, { method: 'POST', headers: { ...rodinAuth(), 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription_key: job.subscription_key }), signal: AbortSignal.timeout(30000) })).json();
    const jobs = st.jobs || [];
    if (jobs.some(j => j.status === 'Failed')) { await fail(item, 'The 3D service could not make a model from this photo. Try a clearer photo of the dish on a plain background.'); return again(); }
    const state = jobs.length && jobs.every(j => j.status === 'Done') ? 'Done' : jobs.some(j => j.status === 'Generating') ? 'Generating' : 'Waiting';
    if (state !== job.rodin_status) await cols.items.updateOne({ _id: item._id }, { $set: { 'model_job.rodin_status': state } });
    if (state !== 'Done') return again();
    const claimed = await cols.items.updateOne({ _id: item._id, 'model_job.status': 'processing' }, { $set: { 'model_job.status': 'saving' } });
    if (!claimed.modifiedCount) return again();
    try {
      const out = await (await doFetch(`${RODIN_API}/download`, { method: 'POST', headers: { ...rodinAuth(), 'Content-Type': 'application/json' }, body: JSON.stringify({ task_uuid: job.task_uuid }), signal: AbortSignal.timeout(30000) })).json();
      const f = (out.list || []).find(x => /\.glb(\?|$)/i.test(x.name || '') || /\.glb(\?|$)/i.test(x.url || ''));
      if (!f || !publicHttps(f.url)) throw new Error('no glb in the result');
      const file = await doFetch(f.url, { signal: AbortSignal.timeout(120000) });
      if (!file.ok) throw new Error('model download failed');
      await saveGlb(item, Buffer.from(await file.arrayBuffer()));
    } catch (e) { console.error('3D model save failed:', e.message); await fail(item, 'Could not save the 3D model. Please try again.'); }
  } catch (e) { console.error('3D model check failed:', e.message); }
  return again();
}

const fail = (item, message) => cols.items.updateOne({ _id: item._id }, { $set: { 'model_job.status': 'failed', 'model_job.error': message } });

// the .glb link can sit under different names depending on the model: take the first https link that is (or looks like) a glb
function findGlbUrl(v) {
  const found = [];
  (function walk(x) { if (typeof x === 'string') { if (/^https:\/\//.test(x)) found.push(x); } else if (x && typeof x === 'object') Object.values(x).forEach(walk); })(v);
  return found.find(u => /\.glb(\?|$)/i.test(u)) || found.find(u => /mesh|model/i.test(u)) || null;
}

// Look at one running job and finish it if the model is ready.
async function settle(item) {
  const job = item?.model_job;
  if (!job || job.status !== 'processing') return item;
  if (Date.now() - new Date(job.started_at).getTime() > TIMEOUT_MS) { await fail(item, 'The 3D model took too long. Please try again.'); return cols.items.findOne({ _id: item._id }); }
  if (job.provider === 'rodin') return settleRodin(item);
  if (!queueUrl(job.status_url) || !queueUrl(job.response_url)) { await fail(item, 'Bad job'); return cols.items.findOne({ _id: item._id }); }
  try {
    const st = await (await doFetch(job.status_url, { headers: auth(), signal: AbortSignal.timeout(30000) })).json();
    if (st.status !== 'COMPLETED') return item;
    if (st.error) { await fail(item, 'The 3D service could not make a model from this photo. Try a clearer photo of the dish on a plain background.'); return cols.items.findOne({ _id: item._id }); }
    const claimed = await cols.items.updateOne({ _id: item._id, 'model_job.status': 'processing' }, { $set: { 'model_job.status': 'saving' } });
    if (!claimed.modifiedCount) return cols.items.findOne({ _id: item._id }); // another request is already saving it
    try {
      const out = await (await doFetch(job.response_url, { headers: auth(), signal: AbortSignal.timeout(30000) })).json();
      const url = findGlbUrl(out);
      if (!url || !mediaUrl(url)) throw new Error('no model in the result');
      const file = await doFetch(url, { signal: AbortSignal.timeout(120000) });
      const buf = Buffer.from(await file.arrayBuffer());
      if (!file.ok) throw new Error('model download failed');
      await saveGlb(item, buf);
    } catch (e) {
      console.error('3D model save failed:', e.message);
      await fail(item, 'Could not save the 3D model. Please try again.');
    }
  } catch (e) { console.error('3D model check failed:', e.message); } // network blip: the next check retries
  return cols.items.findOne({ _id: item._id });
}

async function settleItem(rid, itemId) {
  const item = await cols.items.findOne({ _id: Number(itemId), restaurant_id: rid });
  if (!item) throw err(404, 'Item not found');
  return settle(item);
}
async function tick() {
  if (!enabled()) return;
  const jobs = await cols.items.find({ 'model_job.status': 'processing' }).limit(50).toArray();
  for (const i of jobs) await settle(i);
}
module.exports = { enabled, start, settleItem, tick, setFetch, findGlbUrl };
