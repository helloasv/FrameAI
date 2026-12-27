// Test-only synthetic channel. Never imported by the website or deployed.
const assert = require('node:assert/strict');
const {createServer} = require('node:http');
const nativeFetch = globalThis.fetch;

exports.createChannelMock = async function createChannelMock() {
  const approvals = new Map(), reservations = new Map(), orders = new Map();
  let funds = 0, submissions = 0;
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const data = JSON.parse(raw || '{}');
    let code = 200, result;
    const approval = approvals.get(data.orderId);
    const eligible = reservations.get(data.orderId)?.sent === true && approval?.ownerConsent === true && approval.email === data.email &&
      approval.plan === data.plan && approval.region === data.region && approval.purpose === data.purpose;
    if (req.url === '/reserve') {
      assert.equal(data.email.endsWith('@example.invalid'), true);
      if (!reservations.has(data.orderId)) reservations.set(data.orderId, {
        supplyRef: 'RS' + data.orderId.replaceAll('-', '').slice(0, 18) + '1', sent: false
      });
      result = {...reservations.get(data.orderId)};
    } else if (req.url === '/invite') {
      const reservation = reservations.get(data.orderId);
      assert.ok(reservation, 'reserve the original supplier order before invitation');
      assert.equal(data.supplyRef, reservation.supplyRef);
      reservation.sent = true;
      result = {sent: true, supplyRef: reservation.supplyRef};
    } else if (req.url === '/owner/approve') {
      assert.equal(reservations.get(data.orderId)?.sent, true, 'owner acts only after external invitation');
      assert.equal(data.email.endsWith('@example.invalid'), true);
      assert.equal(data.ownerConsent, true);
      // An ordinary identifier containing "key" is distinct from an API key.
      const reference = 'MONKEY' + data.orderId.replaceAll('-', '').slice(0, 16) + '1';
      approvals.set(data.orderId, {...data, reference});
      result = {approved: true, reference};
    } else if (req.url === '/preflight') {
      result = {eligible, state: !eligible ? 'owner_or_spec_mismatch' : funds < 1 ? 'insufficient_funds' : 'ready'};
    } else if (req.url === '/submit') {
      if (orders.has(data.orderId) && !eligible) { code = 409; result = {state: 'order_mismatch'}; }
      else if (orders.has(data.orderId)) result = {...orders.get(data.orderId), duplicate: true};
      else if (!eligible || funds < 1) { code = 409; result = {state: !eligible ? 'owner_or_spec_mismatch' : 'insufficient_funds'}; }
      else {
        funds--; submissions++;
        const order = {orderId: data.orderId, receipt: approval.reference, state: 'pending', benefitGranted: false};
        orders.set(data.orderId, order);
        // Accepted by the channel but acknowledgement lost: reconcile original.
        code = 504; result = {state: 'timeout_after_acceptance'};
      }
    } else if (req.url === '/status') {
      const order = orders.get(data.orderId);
      if (!order) { code = 404; result = {state: 'unknown'}; }
      else result = {...order};
    } else { code = 404; result = {state: 'unknown'}; }
    res.writeHead(code, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
    res.end(JSON.stringify(result));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  // The owner and operator use independent clients; no provider sessions or
  // passwords are collected, and approval does not follow from shop payment.
  const client = () => async (path, body, expected = 200) => {
    const response = await nativeFetch(base + path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body), redirect: 'error'});
    assert.equal(response.status, expected);
    return response.json();
  };
  return {owner: client(), operator: client(), fund: () => { funds = 1; },
    // A read or elapsed time alone must never cause a successful delivery.
    grant(id, receipt) {
      const row = orders.get(id);
      assert.equal(row.receipt, receipt);
      row.state = 'completed';
      row.benefitGranted = true;
    },
    get submissions() { return submissions; },
    close: () => new Promise(resolve => server.close(resolve))};
};
