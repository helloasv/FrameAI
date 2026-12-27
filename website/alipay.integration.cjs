// Run with a Python containing cryptography. Only loopback HTTP, no wallet or provider connection.
const assert = require("node:assert/strict");
const {spawn} = require("node:child_process");
const {createInterface} = require("node:readline");
const {readFileSync} = require("node:fs");
const {randomUUID} = require("node:crypto");
const {join} = require("node:path");
const {pathToFileURL} = require("node:url");
const {JSDOM} = require("jsdom");
const nativeFetch = globalThis.fetch;
const transport = (url,options) => {
  const target=new URL(url);
  assert.equal(target.hostname,"127.0.0.1","offline smoke permits loopback HTTP only");
  assert.equal(target.protocol,"http:");
  return nativeFetch(url,options);
};
const html = name => readFileSync(join(__dirname,name),"utf8");
async function until(predicate, label) {
  const deadline=Date.now()+7000;
  while(!predicate()) {
    assert.ok(Date.now()<deadline, "timed out: "+label);
    await new Promise(resolve=>setTimeout(resolve,10));
  }
}

async function scenario() {
  const child=spawn(process.env.PYTHON||"python",["-I","-u",join(__dirname,"../booking/isolated_alipay.py")],{stdio:["pipe","pipe","inherit"]});
  const exit = new Promise((resolve,reject)=>{child.once("exit",resolve);child.once("error",reject);});
  const timer=setTimeout(()=>child.kill(),60000);
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  async function request(message) {
    if(message) child.stdin.write(JSON.stringify(message)+"\n");
    const line=await lines.next();
    assert.ok(!line.done, "offline Python fixture stopped");
    return JSON.parse(line.value);
  }
  let browser,desk,workbench;
  try {
    const {port,origin,invite}=await request();
    assert.ok(Number.isInteger(port)&&port>0&&port<65536);
    const base="http://127.0.0.1:"+port;
    const sent=[];
    function client() {
      let cookie="";
      async function fetch(path,options={}) {
        assert.match(path,/^\/api\/(portal\/[a-z]+|catalog)$/);
        const headers=new Headers(options.headers);
        if(cookie) headers.set("Cookie",cookie);
        headers.set("Origin",origin);
        if(path.endsWith("/purchase"))sent.push(JSON.parse(options.body));
        const res=await transport(base+path,{...options,headers,redirect:"error"});
        const issued=res.headers.get("set-cookie");
        if(issued)cookie=issued.split(";")[0];
        return res;
      }
      const api=async(path,data={},status=200)=>{
        const r=await fetch("/api/portal/"+path,{method:"POST",body:JSON.stringify(data),headers:{"Content-Type":"application/json"}});
        assert.equal(r.status,status,path);
        return r.json();
      };
      return {fetch,api};
    }
    async function callback(body,ok) {
      const r=await transport(base+"/api/alipay/notify",{method:"POST",body,redirect:"error",headers:{"Content-Type":"application/x-www-form-urlencoded;charset=UTF-8"}});
      assert.equal(r.status,ok?200:400);
      assert.equal(await r.text(),ok?"success":"fail");
    }
    const staff=client(),buyer=client();
    const account=label=>({username:"offline_"+label,email:label+"@example.invalid",password:randomUUID()});
    assert.equal((await staff.api("register",{...account("staff"),invite})).user.role,"staff");
    assert.equal((await buyer.api("register",account("buyer"))).checkoutMode,"alipay");
    desk=new JSDOM(html("admin.html"),{url:origin+"/admin",pretendToBeVisual:true});
    const notifications=[];
    desk.window.Notification=class {static permission="granted"; constructor(title,data){notifications.push([title,data.body]);}};
    const {mountAdmin}=await import(pathToFileURL(join(__dirname,"admin.js")).href);
    const admin=q=>desk.window.document.querySelector(q);
    workbench=mountAdmin(admin("#admin"),{fetch:staff.fetch});
    await workbench.ready;
    browser=new JSDOM(html("index.html"),{url:origin+"/?service=chatgpt-plus#catalog",pretendToBeVisual:true});
    const {window}=browser;
    window.fetch=buyer.fetch;
    window.open=()=>{throw Error("Live payment navigation is disabled")};
    Object.assign(globalThis,{window,document:window.document,location:window.location,history:window.history,fetch:buyer.fetch});
    const el=q=>window.document.querySelector(q);
    const idle=()=>!el('#membership[aria-busy="true"]');
    await import(pathToFileURL(join(__dirname,"store.js")).href);
    await until(()=>el('[data-go="buy"]')&&idle(),"offer");
    el('[data-go="buy"]').click();
    await until(()=>el("#purchase")&&idle(),"confirmation");
    assert.equal((await buyer.api("orders")).items.length,0,"confirmation waits for consent");
    el('#purchase input[name="consent"]').checked=true;
    el("#purchase").dispatchEvent(new window.Event("submit",{bubbles:true,cancelable:true}));
    await until(()=>el("#qr svg path")&&idle(),"signed QR");
    assert.ok(!el('[data-go="reported"]'));
    assert.ok(el('[data-go="pay"]'));
    const list=(await buyer.api("orders")).items;
    assert.equal(list.length,1);
    const id=list[0].orderId;
    const stage=async()=> (await buyer.api("status",{orderId:id,action:"read"})).stage;
    assert.equal(list[0].price,150);
    assert.deepEqual(sent[0].selection,{region:"default",purpose:"open",minutes:30,autoSubmit:true});
    assert.equal(await stage(),"awaiting_payment");
    assert.equal((await buyer.api("purchase",sent[0])).orderId,id);
    assert.deepEqual(await request({op:"counts",id}),{verified:0,orders:1,amount:"150.00"});
    await workbench.refresh();
    const before=notifications.length;
    for(const bad of ["changed","amount","merchant","refund"]) {
      const simulated=await request({op:"event",case:bad,id});
      await callback(simulated.body,false);
      assert.equal(await stage(),"awaiting_payment");
    }
    const payment=await request({op:"event",case:"valid",id});
    await Promise.all([callback(payment.body,true),callback(payment.body,true)]);
    assert.equal(await stage(),"paid");
    await workbench.refresh();
    await workbench.refresh();
    assert.match(admin("#recharge-todo").textContent,/1 笔/);
    assert.equal(notifications.length,before+1,"one notification for repeated callback");
    assert.ok(!JSON.stringify(notifications).includes("@example.invalid"));
    await until(()=>el('[data-stage="paid"]')&&idle(),"automatic browser refresh");
    assert.ok(!el("#qr")&&!el('[data-go="pay"]'));
    const claimed=await buyer.api("status",{orderId:id,action:"read"});
    assert.equal(claimed.fulfillment.autoSubmit,true);
    assert.equal(claimed.fulfillment.claimState,"claimed");
    assert.ok(Number.isInteger(claimed.fulfillment.claimedAt));
    assert.equal(Object.hasOwn(claimed.fulfillment,"cdk"),false);
    assert.ok(!el('.claim-code')&&!el('[data-go="claim"]'),"paid order needs no customer claim code");
    assert.ok(!el('.fulfillment-timer'),"order page omits timers");
    assert.equal(claimed.handoffRequired,true);
    assert.equal(claimed.handoffEditable,true);
    await until(()=>el('#handoff-form') && idle(),"paid membership account handoff");
    assert.equal(el('#handoff-form [name=targetChoice]:checked').value,"same");
    el('#handoff-form [name=subscription]').value="inactive";
    el('#handoff-form [name=confirmed]').checked=true;
    el('#handoff-form').dispatchEvent(new window.Event("submit",{bubbles:true,cancelable:true}));
    await until(()=>el('#handoff-form [name=confirmed]')?.checked!==true && idle(),"same email handoff saved");
    assert.equal((await buyer.api("status",{orderId:id,action:"read"})).handoff.same,true);
    const openOrder=()=>admin('[aria-label="查看订单 '+id+'"]').click();
    openOrder();
    assert.ok(!admin("#paid-form")&&!admin("#paylink-form"));
    await staff.api("manage",{orderId:id,action:"confirmed"});
    await staff.api("manage",{orderId:id,action:"prepare",revision:0,channel:"manual",verified:true});
    await staff.api("manage",{orderId:id,action:"submitted",revision:1,receipt:"SYNTHETIC001"});
    await staff.api("manage",{orderId:id,action:"done",revision:2,verified:true});
    await callback(payment.body,true);
    assert.equal(await stage(),"done");
    assert.equal((await request({op:"counts",id})).verified,1);
    assert.equal((await buyer.api("status",{orderId:id,action:"read"})).fulfillment.claimedAt,claimed.fulfillment.claimedAt,"replay preserves handoff time");
    await workbench.refresh();
    assert.match(admin("#recharge-todo").textContent,/0 笔/);
    const second=await buyer.api("purchase",{service:"chatgpt-plus",requestId:randomUUID(),expectedPrice:150,selection:{region:"default",purpose:"open",fee:0,minutes:30,autoSubmit:true},consent:true},201);
    const again=second.orderId;
    assert.equal((await request({op:"reconcile",id:again})).queries,1);
    assert.equal((await buyer.api("status",{orderId:again,action:"read"})).stage,"paid");
    assert.equal((await request({op:"counts",id:again})).verified,1);
    await workbench.refresh();
    assert.match(admin("#recharge-todo").textContent,/1 笔/);
    console.log("Offline Alipay checkout passed: signed precreate, QR SVG, merchant and amount checks, repeated callback, customer auto-refresh, one staff notification, automatic paid handoff before manual fulfilment, late replay and signed query recovery.");
  } finally {
    workbench?.destroy();
    desk?.window.close();browser?.window.close();
    child.stdin.end(JSON.stringify({op:"stop"})+"\n");
    const code=await exit;clearTimeout(timer);
    if(code)process.exitCode=1;
  }
}
scenario().catch(error=>{console.error(error);process.exitCode=1;});
