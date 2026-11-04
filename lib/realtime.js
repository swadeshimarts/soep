// Realtime push to browsers with Server-Sent Events (plain HTTP, works through nginx and Cloudflare, no extra service).
// Channels:  r:<restaurantId>  staff screens (each staff member gets the view for their role)
//            o:<orderId>       the customer who owns that order
// Delivery is "at most once": a browser that was offline simply reloads the current state when it reconnects
// (the pages do that on every (re)connect), so no event ever has to be replayed.
const channels = new Map(); // key -> Set<{ res, role }>
const MAX_PER_CHANNEL = 300;
const HEARTBEAT_MS = 20000; // keeps proxies (nginx, Cloudflare ~100s idle limit) from closing quiet connections

function write(sub, text) {
  try { sub.res.write(text); return true; } catch { return false; }
}
function send(sub, event, data) { return write(sub, `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); }

function subscribe(key, req, res, meta = {}) {
  let set = channels.get(key);
  if (!set) channels.set(key, (set = new Set()));
  if (set.size >= MAX_PER_CHANNEL) { res.status(429).json({ error: 'Too many open screens' }); return; }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // tells nginx not to hold the stream back
  });
  res.write('retry: 3000\n\n');
  const sub = { res, ...meta };
  set.add(sub);
  send(sub, 'hello', { ok: true, at: Date.now() });
  const drop = () => { set.delete(sub); if (!set.size && channels.get(key) === set) channels.delete(key); };
  req.on('close', drop);
  res.on('error', drop);
}

// view(role, order) turns the stored order into what that kind of viewer may see.
function publishOrder(order, view) {
  for (const [key, set] of [[`r:${order.restaurant_id}`, channels.get(`r:${order.restaurant_id}`)], [`o:${order._id}`, channels.get(`o:${order._id}`)]]) {
    if (!set) continue;
    for (const sub of set) {
      const v = view(sub.role || 'customer', order);
      if (v && !send(sub, 'order', { order: v })) set.delete(sub);
    }
  }
}
// A restaurant-wide signal that is not an order change (e.g. "customer asked to pay at the counter").
function publishStaff(rid, event, data, roles) {
  const set = channels.get(`r:${rid}`);
  if (set) for (const sub of set) if ((!roles || roles.includes(sub.role)) && !send(sub, event, data)) set.delete(sub);
}

const timer = setInterval(() => {
  for (const set of channels.values()) for (const sub of set) if (!write(sub, ': ping\n\n')) set.delete(sub);
}, HEARTBEAT_MS);
timer.unref();

const stats = () => ({ channels: channels.size, subscribers: [...channels.values()].reduce((n, s) => n + s.size, 0) });
module.exports = { subscribe, publishOrder, publishStaff, stats };
