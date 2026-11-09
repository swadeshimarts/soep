#!/usr/bin/env node
// Food Lens POS bridge, for Pine Labs machines connected to the counter PC ("wired integration").
// The machine's software (PADController) listens on port 8082 of that PC and cannot be reached from the internet, so this small
// program runs on the same PC: it asks Food Lens every couple of seconds for a payment to take, sends the amount to PADController
// (card sale, transaction type 4001, as in Pine Labs' wired integration document), waits for the machine and reports what it said.
//
//   node pos-bridge.js --server https://your-food-lens-site --key YOUR_BRIDGE_KEY [--pad 127.0.0.1:8082]
//
// Needs Node.js 18 or newer (nothing else to install). Keep it running while the shop is open.
'use strict';
const net = require('net');

const SOURCE_ID = [0x10, 0x00], FUNCTION = [0x09, 0x97], ETX = 0xff;

// request packet: source id (2) | function code 0x0997 (2) | data length (2, big endian) | CSV data | ETX 0xFF
function frame(csv) {
  const data = Buffer.from(csv, 'ascii'), len = Buffer.alloc(2); len.writeUInt16BE(data.length);
  return Buffer.concat([Buffer.from(SOURCE_ID), Buffer.from(FUNCTION), len, data, Buffer.from([ETX])]);
}
// response packet: source id (2) | function code (2) | error code (2: 1 valid, 0 invalid) | data length (2) | CSV data | ETX. null until the whole packet has arrived.
function parseResponse(buf) {
  if (buf.length < 9) return null;
  const len = buf.readUInt16BE(6);
  if (buf.length < 8 + len + 1) return null;
  return { valid: buf.readUInt16BE(4) === 1, csv: buf.subarray(8, 8 + len).toString('latin1') };
}
function splitCsv(line) { // fields may be in quotes
  const out = []; let cur = '', q = false;
  for (const c of line) { if (c === '"') q = !q; else if (c === ',' && !q) { out.push(cur); cur = ''; } else cur += c; }
  out.push(cur); return out.map((x) => x.trim());
}
// Sale: "4001,<bill reference>,<amount in paise>" followed by the optional empty fields, as in the document's sample
const saleCsv = (ref, paise) => `4001,${String(ref).slice(0, 25)},${paise},,,,,,,,,`; // as in the document's packet sample (4001,TX1234567890,215400,,,,,,,,,)
// A non-empty approval code (field 2) means the card was charged. Field 3 is the host response, 4 the masked card, 7 the card type, 10 the terminal id, 15 the RRN.
function readSale(csv) {
  const f = splitCsv(csv);
  return { ok: !!f[1], approval_code: f[1] || '', host_response: f[2] || '', card_number: f[3] || '', card_type: f[6] || '', terminal_id: f[9] || '', rrn: f[14] || '' };
}
function runSale(host, port, ref, paise, timeoutMs = 130000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port }); let buf = Buffer.alloc(0), settled = false;
    const done = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); sock.destroy(); fn(v); };
    const timer = setTimeout(() => done(reject, new Error('The machine did not answer in time')), timeoutMs);
    sock.on('connect', () => sock.write(frame(saleCsv(ref, paise))));
    sock.on('data', (d) => { buf = Buffer.concat([buf, d]); const r = parseResponse(buf); if (r) done(resolve, r.valid ? readSale(r.csv) : { ok: false, host_response: 'INVALID RESPONSE FROM THE MACHINE SOFTWARE' }); });
    sock.on('error', (e) => done(reject, new Error(`Could not reach the machine software (PADController) at ${host}:${port}: ${e.message}`)));
    sock.on('close', () => done(reject, new Error('The machine software closed the connection')));
  });
}

async function main() {
  const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
  const server = String(arg('server', '')).replace(/\/+$/, ''), key = arg('key', ''), [host, port] = String(arg('pad', '127.0.0.1:8082')).split(':');
  if (!server || !key) { console.error('Usage: node pos-bridge.js --server https://your-site --key YOUR_BRIDGE_KEY [--pad 127.0.0.1:8082]'); process.exit(1); }
  const call = (path, opts = {}) => fetch(server + '/api/v1/pos-bridge' + path, { ...opts, headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, signal: AbortSignal.timeout(20000) });
  console.log(`Food Lens POS bridge running. Food Lens: ${server}  ·  machine software: ${host}:${port || 8082}`);
  for (;;) {
    try {
      const r = await call('/next');
      if (r.status === 401) { console.error('Food Lens does not know this key. Make a new one in the dashboard.'); process.exit(1); }
      if (r.status === 200) {
        const job = await r.json(); console.log(`${new Date().toLocaleTimeString()}  payment ${job.id}: Rs ${(job.amount_paise / 100).toFixed(2)} sent to the machine`);
        let result;
        try { result = await runSale(host, Number(port || 8082), job.ref, job.amount_paise); } catch (e) { result = { ok: false, error: e.message }; }
        console.log(`   ${result.ok ? 'approved' : 'not approved'}${result.host_response ? ' (' + result.host_response + ')' : ''}${result.error ? ' ' + result.error : ''}`);
        await call(`/${job.id}/result`, { method: 'POST', body: JSON.stringify(result) });
        continue;
      }
    } catch (e) { console.error(new Date().toLocaleTimeString(), e.message); }
    await new Promise((ok) => setTimeout(ok, 2000));
  }
}
module.exports = { frame, parseResponse, splitCsv, saleCsv, readSale, runSale };
if (require.main === module) main();
