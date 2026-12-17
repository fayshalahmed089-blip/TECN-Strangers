const assert = require('assert');
const WebSocket = require('ws');
process.env.REPORTS_TO_BAN = '2';
const { server } = require('./server.js');

function client(token) {
  return new Promise(res => {
    const ws = new WebSocket(`ws://localhost:${server.address().port}/?t=${token}`);
    const inbox = [];
    ws.on('message', d => inbox.push(JSON.parse(d)));
    ws.on('open', () => res({ ws, inbox }));
  });
}
const wait = ms => new Promise(r => setTimeout(r, ms));
const has = (c, type) => c.inbox.find(m => m.type === type);

server.listen(0, async () => {
  const a = await client('aaaaaaaaaaaaaaaaaaaa'), b = await client('bbbbbbbbbbbbbbbbbbbb');
  a.ws.send(JSON.stringify({ type: 'find' })); await wait(100);
  assert(has(a, 'waiting'));
  b.ws.send(JSON.stringify({ type: 'find' })); await wait(100);
  assert(has(a, 'matched') && has(b, 'matched'), 'matched');
  a.ws.send(JSON.stringify({ type: 'msg', text: '  hello   world ' })); await wait(100);
  assert.strictEqual(has(b, 'msg').text, 'hello world');
  a.ws.send(JSON.stringify({ type: 'typing', on: true })); await wait(50);
  assert(has(b, 'typing'));
  b.ws.send(JSON.stringify({ type: 'leave' })); await wait(100);
  assert(has(a, 'partner_left'));
  // rate limit
  const c = await client('cccccccccccccccccccc'), d = await client('dddddddddddddddddddd');
  c.ws.send(JSON.stringify({ type: 'find' })); d.ws.send(JSON.stringify({ type: 'find' })); await wait(100);
  for (let i = 0; i < 8; i++) c.ws.send(JSON.stringify({ type: 'msg', text: 'x' + i }));
  await wait(150);
  assert.strictEqual(d.inbox.filter(m => m.type === 'msg').length, 5, 'rate limit');
  assert(has(c, 'error'));
  // report -> ban (2 reporters)
  d.ws.send(JSON.stringify({ type: 'report' })); await wait(50);
  const e = await client('eeeeeeeeeeeeeeeeeeee'); // second reporter, matched with c
  c.ws.send(JSON.stringify({ type: 'find' })); e.ws.send(JSON.stringify({ type: 'find' })); await wait(100);
  e.ws.send(JSON.stringify({ type: 'report' })); await wait(100);
  assert(has(c, 'banned'), 'banned after reports');
  const c2 = await client('cccccccccccccccccccc'); await wait(100);
  assert(has(c2, 'banned'), 'reconnect blocked');
  console.log('ALL TESTS PASSED');
  process.exit(0);
});
