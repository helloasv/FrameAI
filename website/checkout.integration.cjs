// Isolated loopback integration only: no production database or external navigation.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const {pathToFileURL} = require('node:url');
const path = require('node:path');
const {JSDOM} = require('jsdom');

const python = String.raw`
import sys,json,tempfile,pathlib,threading,importlib.util
spec=importlib.util.spec_from_file_location('booking',sys.argv[1])
booking=importlib.util.module_from_spec(spec)
spec.loader.exec_module(booking)
with tempfile.TemporaryDirectory(prefix='frameai-checkout-') as temp:
    store=booking.Store(pathlib.Path(temp)/'private'/'orders.sqlite3')
    for index,service in enumerate(booking.SERVICE_IDS):
        store.set_price(service,101+index)
    with store.connection() as db:
        db.execute("INSERT INTO portal_users VALUES (1,'synthetic_staff','staff@example.invalid','staff','unused','unused',0)")
    server=booking.BookingServer(store,port=0)
    thread=threading.Thread(target=server.serve_forever,daemon=True)
    thread.start()
    print(json.dumps({'port':server.server_port,'origin':booking.ORIGIN}),flush=True)
    try:
        for line in sys.stdin:
            command=json.loads(line)
            try:
                op=command['op']
                if op=='stop':
                    print(json.dumps({'ok':True}),flush=True)
                    break
                if op=='show': result=store.show(command['id'])
                elif op=='queue': result=store.orders(100,queue=True)
                elif op=='mutate':
                    oid,action,actor=command['id'],command['action'],'synthetic_staff'
                    with store.connection() as db:
                        membership=bool(store._execution_fields(db,oid))
                    if membership and action=='done':
                        store.mutate(oid,'prepare',actor=actor,revision=0,channel='manual',verified=True)
                        store.mutate(oid,'submitted',actor=actor,revision=1,receipt='REF1'+oid[:8])
                    result=store.mutate(oid,action,command.get('amount'),command.get('value'),actor=actor,revision=2 if membership and action=='done' else None)
                else: raise ValueError('unsupported test operation')
                print(json.dumps({'result':result}),flush=True)
            except Exception as error:
                print(json.dumps({'error':type(error).__name__}),flush=True)
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
`;

async function main() {
  const child = spawn('python', ['-I','-u','-c',python,path.resolve(__dirname,'../booking/booking.py')], {stdio:['pipe','pipe','pipe']});
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let stderr = '';
  child.stderr.on('data', data => {stderr += data.toString();});
  const exited = new Promise((resolve,reject) => {child.once('error',reject);child.once('exit',code => resolve(code));});
  async function read() {
    const next = await lines.next();
    assert.equal(next.done,false,'isolated Python service exited: '+stderr);
    return JSON.parse(next.value);
  }
  async function admin(command) {
    child.stdin.write(JSON.stringify(command)+'\n');
    const reply = await read();
    assert.equal(reply.error,undefined,'isolated administrator operation failed');
    return reply.result;
  }
  let dom,shop;
  const deadline = setTimeout(() => child.kill(),60000);
  try {
    const ready = await read();
    assert.ok(Number.isInteger(ready.port) && ready.port > 0);
    const base = `http://127.0.0.1:${ready.port}`;
    const requests = [];
    async function request(route,data) {
      assert.ok(['/api/catalog','/api/bookings','/api/order-status'].includes(route));
      const url = new URL(route,base);
      assert.equal(url.hostname,'127.0.0.1');
      assert.equal(url.port,String(ready.port));
      requests.push({route,data});
      const response = await fetch(url,{method:data?'POST':'GET',redirect:'error',cache:'no-store',credentials:'omit',
        headers:data?{'Content-Type':'application/json',Origin:ready.origin}:{},body:data?JSON.stringify(data):undefined,
        signal:AbortSignal.timeout(5000)});
      assert.equal(response.headers.get('cache-control'),'no-store');
      return {status:response.status,body:await response.json()};
    }
    const {mountShop,titles} = await import(pathToFileURL(path.join(__dirname,'app.js')).href);
    dom = new JSDOM('<main id="shop"></main>',{url:'https://checkout.invalid/',pretendToBeVisual:true});
    const {document,HTMLDialogElement,Event} = dom.window;
    HTMLDialogElement.prototype.showModal=function(){this.open=true;};
    HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new Event('close'));};
    const timers = new Map(); let timerId = 10000;
    const originalTimeout=dom.window.setTimeout.bind(dom.window), originalClear=dom.window.clearTimeout.bind(dom.window);
    dom.window.setTimeout=(callback,delay,...args) => {
      if(delay===45000) {const id=++timerId;timers.set(id,()=>callback(...args));return id;}
      return originalTimeout(callback,delay,...args);
    };
    dom.window.clearTimeout=id=>{if(!timers.delete(id))originalClear(id);};
    const get=selector=>document.querySelector(selector);
    const tick=()=>new Promise(resolve=>setImmediate(resolve));
    async function until(predicate,message) {
      const end=Date.now()+5000;
      while(!predicate()) {assert.ok(Date.now()<end,message+'; '+get('.ms-lookup-error')?.textContent);await new Promise(resolve=>setTimeout(resolve,5));}
    }
    const clicks=[];
    shop=mountShop(get('#shop'),{catalog:()=>request('/api/catalog'),submit:data=>request('/api/bookings',data),
      status:data=>request('/api/order-status',data),openPayment:async url=>{clicks.push(url);}});
    await shop.refresh();
    const catalog=(await request('/api/catalog')).body.items;
    assert.equal(catalog.length,15);
    assert.deepEqual(catalog.map(item=>item.id).sort(),[...titles.keys()].sort());
    const ids=new Set(),links=new Set(); let automaticRefreshes=0;
    for(const {id:service,price} of catalog) {
      const email=`synthetic-${service}@example.invalid`;
      get(`[data-item="${service}"]`).click();
      get('.ms-order [type=email]').value=email;
      get('.ms-order [type=checkbox]').checked=true;
      get('.ms-order').dispatchEvent(new Event('submit',{cancelable:true}));
      await until(()=>!get('.ms-receipt').hidden,'receipt');
      const id=get('.ms-receipt output').textContent;
      assert.ok(!ids.has(id));ids.add(id);
      get('.ms-view-order').click();
      await until(()=>!get('.ms-order-status').hidden,'receipt direct lookup');
      assert.match(get('.ms-order-stage').textContent,/未付款/);
      assert.equal(get('.ms-lookup-id').value,id);
      assert.equal(get('.ms-lookup-email').value,email);
      get('.ms-support').click();
      await until(()=>get('.ms-support').disabled&&!get('.ms-order-status').hidden,'support acknowledgement');
      assert.match(get('.ms-support-note').textContent,/管理员待办/);
      const queue=await admin({op:'queue'});
      assert.ok(queue.some(order=>order.order_id===id&&order.supportRequested));
      await admin({op:'mutate',id,action:'contact',value:['wechat','SyntheticHelp']});
      const link='https://qr.alipay.com/SYNTHETIC_'+id.replaceAll('-','');
      assert.ok(!links.has(link));links.add(link);
      await admin({op:'mutate',id,action:'paylink',amount:price,value:link});
      assert.equal(timers.size,1,'one 45-second order watcher');
      const [timer,callback]=timers.entries().next().value;
      timers.delete(timer);
      await callback(); automaticRefreshes++;
      await until(()=>!!get('.ms-payment-qr svg path'),'real file-imported QR module');
      assert.ok(get('.ms-payment-qr svg path').getAttribute('d').length>100);
      assert.equal(get('.ms-payment-qr').hidden,false);
      assert.match(get('.ms-payment-note').textContent,new RegExp('¥'+price));
      assert.match(get('.ms-contact').textContent,/SyntheticHelp/);
      assert.equal(get('.ms-pay').hidden,false);
      get('.ms-pay').click(); await tick();
      assert.equal(clicks.at(-1),link,'payment click captured without external navigation');
      get('.ms-report').click();
      await until(()=>/已上报/.test(get('.ms-order-stage').textContent)&&!get('.ms-order-status').hidden,'reported stage');
      assert.equal(get('.ms-pay').hidden,true);
      assert.equal(get('.ms-payment-qr').childElementCount,0);
      assert.equal((await admin({op:'show',id})).stage,'reported');
      for(const [action,stage,label] of [['paid','paid',/已核对收款/],['confirmed','processing',/办理中/],['done','done',/完成/]]) {
        const order=await admin({op:'mutate',id,action,...(action==='paid'?{amount:price}:{})});
        assert.equal(order.stage,stage);assert.equal(order.price,price);assert.equal(order.service,service);
        get('.ms-status-refresh').click();
        await until(()=>!get('.ms-order-status').hidden&&label.test(get('.ms-order-stage').textContent),stage);
      }
      const guide=service.startsWith('chatgpt-')?/ChatGPT.*设置.*订阅/:service.startsWith('claude-')?/Claude.*Billing/:service.startsWith('google-')?/Google One.*会员方案/:service==='codex-credits'?/Codex.*用量.*点数/:/查收.*邮箱/;
      assert.match(get('.ms-delivery').textContent,guide);
      assert.equal(get('.ms-order-key span').textContent,id);
      assert.match(get('.ms-order-summary').textContent,new RegExp('¥'+price));
      get('.ms-orders-close').click();
      get('.ms-orders').click();
      await until(()=>!get('.ms-order-status').hidden&&/完成/.test(get('.ms-order-stage').textContent),'return lookup');
      assert.equal(get('.ms-order-key span').textContent,id);
      const stored=await admin({op:'show',id});
      assert.equal(stored.email,email);assert.equal(stored.price,price);assert.equal(stored.payment_url,link);assert.equal(stored.stage,'done');
      get('.ms-orders-close').click();
      assert.equal(timers.size,0);
    }
    assert.equal(ids.size,15);assert.equal(links.size,15);assert.equal(clicks.length,15);assert.equal(automaticRefreshes,15);
    assert.equal(dom.window.localStorage.length,0);assert.equal(dom.window.sessionStorage.length,0);assert.equal(dom.window.location.search,'');
    assert.equal(requests.filter(item=>item.route==='/api/bookings').length,15);
    console.log('Checkout integration passed: 15 real loopback orders; support queue, unique payment links, file-loaded SVG QR, intercepted clicks, 45s refresh, reported → paid → processing → done, official guides and return lookup.');
  } finally {
    shop?.destroy();dom?.window.close();
    if(child.exitCode===null&&!child.killed) {child.stdin.write(JSON.stringify({op:'stop'})+'\n');child.stdin.end();}
    const code=await exited;
    clearTimeout(deadline);
    assert.equal(code,0,'isolated Python cleanup failed: '+stderr);
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
