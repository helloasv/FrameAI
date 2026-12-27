// Simulated ZPAY merchant, real loopback order server, isolated buyer/admin DOM.
const assert = require("node:assert/strict");
const {spawn} = require("node:child_process");
const {createInterface} = require("node:readline");
const {readFileSync} = require("node:fs");
const {randomUUID} = require("node:crypto");
const {join} = require("node:path");
const {pathToFileURL} = require("node:url");
const {JSDOM} = require("jsdom");
const transport = globalThis.fetch;
const html = name => readFileSync(join(__dirname,name),"utf8");
async function until(predicate, label) {
  const deadline=Date.now()+7000;
  while(!predicate()) {
    assert.ok(Date.now()<deadline, "timed out: "+label);
    await new Promise(resolve=>setTimeout(resolve,10));
  }
}

async function scenario() {
  const child=spawn(process.env.PYTHON||"python",["-I","-u",join(__dirname,"../booking/isolated_zpay.py")],{stdio:["pipe","pipe","inherit"]});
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
        headers.set("X-FrameAI-Client-IP","192.0.2.32");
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
    async function callback(query,ok) {
      const r=await transport(base+"/api/zpay/notify?"+query,{redirect:"error"});
      assert.equal(r.status,ok?200:400);
      assert.equal(await r.text(),ok?"success":"fail");
    }
    const staff=client(),buyer=client();
    const account=label=>({username:"offline_"+label,email:label+"@example.invalid",password:randomUUID()});
    assert.equal((await staff.api("register",{...account("staff"),invite})).user.role,"admin");
    assert.equal((await buyer.api("register",account("buyer"))).checkoutMode,"zpay");
    desk=new JSDOM(html("admin.html"),{url:origin+"/admin",pretendToBeVisual:true});
    desk.window.HTMLDialogElement.prototype.showModal = function(){this.open=true;};
    desk.window.HTMLDialogElement.prototype.close = function(){this.open=false;};
    const notifications=[];
    desk.window.Notification=class {static permission="granted"; constructor(title,data){notifications.push([title,data.body]);}};
    const {mountAdmin}=await import(pathToFileURL(join(__dirname,"admin.js")).href);
    const admin=q=>desk.window.document.querySelector(q);
    workbench=mountAdmin(admin("#admin"),{fetch:staff.fetch});
    await workbench.ready;
    await until(()=>admin('#offer-form [name="service"]')?.value==='chatgpt-plus',"load admin offers");
    const form=admin('#offer-form');
    for(const [name,value] of [["fee","6"],["minutes","25"],["region-US","180"]]) {
      const field=form.elements.namedItem(name);
      field.value=value;
      field.dispatchEvent(new desk.window.Event("input",{bubbles:true}));
    }
    assert.match(admin("#offer-preview").textContent,/144 \+ 6 = 150/);
    form.dispatchEvent(new desk.window.Event("submit",{bubbles:true,cancelable:true}));
    admin("#confirm-yes").click();
    const catalog=async()=> (await (await staff.fetch("/api/catalog",{headers:{"X-FrameAI-Offers":"1"}})).json()).items[0];
    for(let i=0;i<50 && !(await catalog()).offer.regions.length;i++)await new Promise(r=>setTimeout(r,15));
    assert.deepEqual((await catalog()).offer,{fee:6,minutes:25,regions:[{region:"US",price:180}]});
    browser=new JSDOM(html("index.html"),{url:origin+"/?service=chatgpt-plus#catalog",pretendToBeVisual:true});
    const {window}=browser;
    window.fetch=buyer.fetch;
    window.open=()=>{throw Error("Live payment navigation is disabled")};
    Object.assign(globalThis,{window,document:window.document,location:window.location,history:window.history,fetch:buyer.fetch});
    const el=q=>window.document.querySelector(q);
    const idle=()=>!el('#membership[aria-busy="true"]');
    await import(pathToFileURL(join(__dirname,"store.js")).href);
    await until(()=>el('[data-go="buy"]')&&idle(),"offer");
    assert.deepEqual(Array.from(window.document.querySelectorAll("[data-region]")).map(node=>node.dataset.region),["US"],"only enabled regions are offered");
    assert.equal(el('[data-region][aria-pressed="true"]'),null,"region requires explicit choice");
    assert.ok(el('[data-purpose="open"][aria-pressed="true"]'),"purpose defaults to open");
    el('[data-region="US"]').click();
    await until(()=>el('[data-region="US"][aria-pressed=true]') && idle(),"choose region");
    el('[data-purpose="renew"]').click();
    await until(()=>el('[data-purpose="renew"][aria-pressed=true]') && idle(),"choose purpose");
    assert.match(el(".fee-breakdown").textContent,/174 .*6 .*180/);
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
    assert.equal(list[0].price,180);
    assert.deepEqual(sent[0].selection,{region:"US",purpose:"renew",fee:6,minutes:25,autoSubmit:true});
    assert.equal(list[0].paymentMode,"zpay");
    assert.equal(list[0].merchantOrder,undefined);
    assert.equal(list[0].fulfillment.claimState,"unpaid");
    assert.ok(!el('[data-go="claim"]'));
    assert.equal((await buyer.api("purchase",sent[0])).orderId,id);
    assert.deepEqual(await request({op:"counts",id}),{events:{},orders:1,amount:"180.00"});
    await workbench.refresh();
    const before = notifications.length;
    for (const c of ["bad_signature","unsettled","wrong_amount"]) {
      await callback((await request({id,op:"event",case:c})).query,false);
      assert.equal(await stage(),"awaiting_payment");
    }
    const payment = await request({id,op:"event",case:"valid"});
    await Promise.all([callback(payment.query,true),callback(payment.query,true)]);
    assert.equal(await stage(),"paid");
    await workbench.refresh();
    assert.equal(notifications.length,before+1);
    admin('[aria-label="查看订单 '+id+'"]').click();
    const merchantOrder = (await staff.api("queue")).items[0].merchantOrder;
    assert.match(merchantOrder,/^[1-9][0-9]{31}$/);
    assert.ok(admin("#detail").textContent.includes(merchantOrder));
    assert.equal(new URLSearchParams(payment.query).get("out_trade_no"),merchantOrder);
    assert.match(admin("#detail").textContent,/美国/);
    assert.ok(admin("#detail").textContent.includes("开始人工办理"),"verified paid order is ready for staff");
    await until(()=>el('[data-stage="paid"]')&&idle(),"automatic status refresh");
    assert.ok(!el("#qr")&&!el('[data-go="pay"]'));
    const claimed=await buyer.api("status",{orderId:id,action:"read"});
    assert.equal(claimed.fulfillment.autoSubmit,true);
    assert.equal(claimed.fulfillment.claimState,"claimed");
    assert.ok(Number.isInteger(claimed.fulfillment.claimedAt));
    assert.equal(Object.hasOwn(claimed.fulfillment,"cdk"),false);
    assert.ok(!el('.claim-code')&&!el('[data-go="claim"]'),"paid order needs no customer handoff");
    assert.ok(!el('.fulfillment-timer'),"order page omits timers");
    await workbench.refresh();
    assert.equal(notifications.length,before+1,"one alert for already-ready paid order");
    assert.ok(!JSON.stringify(notifications).includes("@example.invalid"));
    const action = label => Array.from(desk.window.document.querySelectorAll("#detail button")).find(b=>b.textContent===label);
    for(const [label,next] of [["开始人工办理","processing"],["确认已实际交付","done"]]){
      await until(()=>action(label),"staff "+label);
      action(label).click();
      admin("#confirm-yes").click();
      await until(()=>!action(label),"staff accepted "+label);
      assert.equal(await stage(),next);
      el('[data-go="refresh"]').click();
      await until(()=>el('[data-stage="'+next+'"]')&&idle(),"buyer sees "+next);
    }
    await callback(payment.query,true);
    assert.equal(await stage(),"done");
    assert.deepEqual(await request({op:"counts",id}),{orders:1,amount:"180.00",events:{payment_verified:1,auto_submit:1,confirmed:1,done:1}});
    const stale=await buyer.api("purchase",{...sent[0],requestId:randomUUID(),expectedPrice:150,selection:{...sent[0].selection,region:"default"}},409);
    assert.equal(stale.error,"price_changed");
    const fallback=await buyer.api("purchase",{...sent[0],requestId:randomUUID()},201);
    assert.equal((await request({op:"reconcile",id:fallback.orderId})).count,1);
    const recovered=await buyer.api("status",{orderId:fallback.orderId,action:"read"});
    assert.equal(recovered.fulfillment.claimState,"claimed");
    assert.equal(recovered.fulfillment.autoSubmit,true);
    assert.ok(Number.isInteger(recovered.fulfillment.claimedAt));
    assert.equal(Object.hasOwn(recovered.fulfillment,"cdk"),false);
    assert.equal((await request({op:"counts",id:fallback.orderId})).events.auto_submit,1);
    console.log("Offline ZPAY passed: admin fee & region, actual total, isolated QR, signed GET and query cross-check, duplicate settlement, automatic handoff, one staff alert, processing, completion and missed notification.");
  } finally {
    workbench?.destroy();
    desk?.window.close();browser?.window.close();
    child.stdin.end(JSON.stringify({op:"stop"})+"\n");
    const code=await exit;clearTimeout(timer);
    if(code)process.exitCode=1;
  }
}
scenario().catch(error=>{console.error(error);process.exitCode=1;});
