// Simulated ZPAY merchant, real loopback order server, isolated buyer/staff DOM.
// Add --hosted for inspected cashier redirects; --legacy-owner also remains supported.
// Optional QR decode: set FRAMEAI_QR_DECODE=1 with installed Pillow + zxingcpp,
// or FRAMEAI_QR_READER to an existing local zxingcpp installation. In-memory only.
const assert = require("node:assert/strict");
const {spawn} = require("node:child_process");
const {createInterface} = require("node:readline");
const {readFileSync} = require("node:fs");
const {randomUUID} = require("node:crypto");
const {join} = require("node:path");
const {pathToFileURL} = require("node:url");
const {JSDOM} = require("jsdom");
const {createChannelMock} = require("./test-support/channel-mock.cjs");
const nativeFetch = globalThis.fetch;
const transport = (url,options) => {
  const target=new URL(url);
  assert.equal(target.hostname,"127.0.0.1","offline smoke permits loopback HTTP only");
  assert.equal(target.protocol,"http:");
  return nativeFetch(url,options);
};
const hosted = process.argv.includes("--hosted");
const balance = process.argv.includes("--balance");
assert.ok(!(hosted && balance), "--balance exercises native QR only");
const decodeQR=Boolean(process.env.FRAMEAI_QR_READER || process.env.FRAMEAI_QR_DECODE === "1");
const html = name => readFileSync(join(__dirname,name),"utf8");
async function until(predicate, label) {
  const deadline=Date.now()+7000;
  while(!predicate()) {
    assert.ok(Date.now()<deadline, "timed out: "+label);
    await new Promise(resolve=>setTimeout(resolve,10));
  }
}

async function scenario() {
  const child=spawn(process.env.PYTHON||"python",["-I","-u",join(__dirname,"../booking/isolated_zpay.py"),...(hosted?["--hosted"]:[]),...(balance?["--balance"]:[])],{stdio:["pipe","pipe","inherit"]});
  const exit = new Promise((resolve,reject)=>{child.once("exit",resolve);child.once("error",reject);});
  const timer=setTimeout(()=>child.kill(),60000);
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  async function request(message) {
    if(message) child.stdin.write(JSON.stringify(message)+"\n");
    const line=await lines.next();
    assert.ok(!line.done, "offline Python fixture stopped");
    return JSON.parse(line.value);
  }
  let browser,desk,workbench,channel;
  try {
    const {port,origin,invite}=await request();
    assert.ok(Number.isInteger(port)&&port>0&&port<65536);
    const base="http://127.0.0.1:"+port;
    const sent=[];
    const handoffRequests=[];
    const paymentRequests=[];
    const redemptionRequests=[];
    function client() {
      let cookie="";
      async function fetch(path,options={}) {
        assert.match(path,/^\/api\/(portal\/[a-z-]+|catalog)$/);
        const headers=new Headers(options.headers);
        if(cookie) headers.set("Cookie",cookie);
        headers.set("Origin",origin);
        headers.set("X-FrameAI-Client-IP","192.0.2.32");
        if(path.endsWith("/purchase"))sent.push(JSON.parse(options.body));
        if(path.endsWith("/status") && JSON.parse(options.body || "{}").action === "handoff")handoffRequests.push(JSON.parse(options.body));
        if(path.endsWith("/status") && JSON.parse(options.body || "{}").action === "redeem_report")redemptionRequests.push(JSON.parse(options.body));
        if(path.endsWith("/payment-code"))paymentRequests.push(JSON.parse(options.body));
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
    async function visitCashier(status) {
      if (!hosted) return;
      assert.match(status.paymentUrl,/^https:\/\/ai\.thelinkfx\.com\/api\/zpay\/pay\/[0-9a-f]{48}$/);
      assert.ok(!status.paymentUrl.includes("sign") && !status.paymentUrl.includes("key"));
      const path = new URL(status.paymentUrl).pathname;
      const response = await transport(base+path,{redirect:"manual"});
      assert.equal(response.status,303);
      assert.equal(response.redirected,false,"hosted redirect is never followed");
      assert.match(response.headers.get("cache-control"),/(?:^|[, ])no-store(?:$|[, ])/);
      assert.equal(response.headers.get("referrer-policy"),"no-referrer");
      const location = response.headers.get("location");
      const target = new URL(location);
      assert.equal(target.origin,"https://zpayz.cn");
      assert.equal(target.pathname,"/submit.php");
      assert.equal(target.hash,"");
      const fields = Object.fromEntries(target.searchParams);
      assert.equal(target.searchParams.size,Object.keys(fields).length);
      assert.deepEqual(Object.keys(fields).sort(),["cid","money","name","notify_url","out_trade_no","pid","return_url","sign","sign_type","type"]);
      assert.equal(fields.pid,"9999900001");
      assert.equal(fields.cid,"1234");
      assert.equal(fields.type,"alipay");
      assert.equal(fields.money,status.price.toFixed(2));
      assert.equal(fields.notify_url,"https://ai.thelinkfx.com/api/zpay/notify");
      assert.equal(fields.return_url,"https://ai.thelinkfx.com/api/zpay/return");
      assert.equal(fields.sign_type,"MD5");
      assert.match(fields.sign,/^[0-9a-f]{32}$/);
      assert.match(fields.out_trade_no,/^[1-9][0-9]{31}$/);
      assert.match(fields.name,/^FrameAI (chatgpt-plus|registration-help)$/);
      assert.equal((await request({op:"hosted",id:status.orderId,location})).ok,true,"mock merchant verifies exact signed fields without navigation");
      const repeat = await transport(base+path,{redirect:"manual"});
      assert.equal(repeat.status,303);
      assert.equal(repeat.headers.get("location"),location,"repeat scans retain merchant order and signature");
    }
    const legacyOwner = process.argv.includes("--legacy-owner");
    const owner=client(),staff=client(),buyer=legacyOwner ? owner : client();
    const account=label=>({username:"offline_"+label,email:label+"@example.invalid",password:randomUUID()});
    assert.equal((await owner.api("register",{...account("owner"),invite})).user.role,"admin");
    const staffInvite=(await owner.api("invite")).invite;
    assert.equal((await staff.api("register",{...account("staff"),invite:staffInvite})).user.role,"staff");
    if (legacyOwner) {
      assert.ok((await request({op:"legacy_owner"})).ok);
      const {user}=await buyer.api("session");
      assert.equal(user.role,"admin");
      assert.equal(user.email,"");
    } else assert.equal((await buyer.api("register",account("buyer"))).checkoutMode,"alipay");
    desk=new JSDOM(html("admin.html"),{url:origin+"/admin",pretendToBeVisual:true});
    desk.window.HTMLDialogElement.prototype.showModal = function(){this.open=true;};
    desk.window.HTMLDialogElement.prototype.close = function(){this.open=false;};
    const notifications=[];
    desk.window.Notification=class {static permission="granted"; constructor(title,data){notifications.push([title,data.body]);}};
    const {mountAdmin}=await import(pathToFileURL(join(__dirname,"admin.js")).href);
    const admin=q=>desk.window.document.querySelector(q);
    function assertDeskPaymentBoundary(eligible = false) {
      assert.equal(admin('#ops-desk [data-op="recheck"], #ops-desk #paid-form, #ops-desk #paylink-form, #ops-desk #quote-form'), null, "recharge desk has no payment controls");
      assert.equal(admin('#ops-demo-toggle, #ops-reset, #queue-demo-toggle, .ops-demo'), null, "employee workspace has no rehearsal controls");
      assert.equal(admin('#ops-desk [data-lane="waiting"]'), null, "unpaid work has no recharge lane");
      assert.doesNotMatch(admin('#ops-desk').textContent, /演练|模拟订单|向支付宝查单|等待客户付款|等待顾客付款/);
      assert.doesNotMatch(admin('#ops-desk .ops-steps')?.textContent || '', /收款|付款|查款/);
      assert.equal(desk.window.document.querySelectorAll('#ops-desk .ops-row').length, eligible ? 1 : 0, "only confirmed paid and claimed work enters recharge desk");
      if (!eligible) {
        assert.equal(admin('#ops-ticket').dataset.state, 'empty');
        assert.equal(admin('#ops-ticket [data-op]'), null, "unsettled payment cannot expose a recharge operation");
      }
    }
    workbench=mountAdmin(admin("#admin"),{fetch:owner.fetch});
    await workbench.ready;
    await until(()=>admin('#offer-form [name="service"]')?.value==='chatgpt-plus',"load admin offers");
    const form=admin('#offer-form');
    for(const [name,value] of [["fee","6"],["minutes","25"],["region-US","180"]]) {
      const field=form.elements.namedItem(name);
      field.value=value;
      field.dispatchEvent(new desk.window.Event("input",{bubbles:true}));
    }
    assert.match(admin("#offer-preview").textContent,/¥150/);
    form.dispatchEvent(new desk.window.Event("submit",{bubbles:true,cancelable:true}));
    admin("#confirm-yes").click();
    const catalog=async()=> (await (await staff.fetch("/api/catalog",{headers:{"X-FrameAI-Offers":"1"}})).json()).items[0];
    for(let i=0;i<50 && !(await catalog()).offer.regions.length;i++)await new Promise(r=>setTimeout(r,15));
    assert.deepEqual((await catalog()).offer,{minutes:25,regions:[{region:"US",price:180}]});
    workbench.destroy();
    workbench=mountAdmin(admin("#admin"),{fetch:staff.fetch});
    await workbench.ready;
    assert.equal(admin("#settings").hidden,true,"actual staff cannot edit admin settings");
    assert.equal(admin("#ops-desk").hidden,false,"recharge console is the default staff workspace");
    assertDeskPaymentBoundary();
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
    const checkCustomerPrice = () => {
      assert.match(el("#membership").textContent,/¥180/);
      assert.doesNotMatch(el("#membership").textContent,/服务费|含费|手续费|ZPAY|聚合平台|¥174/i);
    };
    checkCustomerPrice();
    el('[data-go="buy"]').click();
    await until(()=>el("#purchase")&&idle(),"confirmation");
    checkCustomerPrice();
    assert.equal((await buyer.api("orders")).items.length,0,"confirmation waits for consent");
    const contact=el("#purchase [name=contactEmail]");
    assert.equal(Boolean(contact),legacyOwner);
    if (contact) {
      assert.ok(contact.required);
      contact.value="owner@example.invalid";
    }
    el('#purchase input[name="consent"]').checked=true;
    el("#purchase").dispatchEvent(new window.Event("submit",{bubbles:true,cancelable:true}));
    if (balance) {
      await until(()=>Array.from(window.document.querySelectorAll("button")).some(b=>b.textContent.includes("重新获取付款码"))&&idle(),"balance retry button");
      assert.ok(!el("#qr svg") && !el('[data-go="pay"]'),"balance shortage exposes no stale payment code");
      const pending=(await buyer.api("orders")).items[0];
      const status=await buyer.api("status",{orderId:pending.orderId,action:"read"});
      assert.equal(status.paymentIssue,"unavailable");
      assert.equal(status.paymentUrl,null);
      assert.equal(status.canRequestQr,true);
      const queued=(await staff.api("queue")).items.find(item=>item.orderId===pending.orderId);
      assert.equal(queued.paymentIssue,"balance");
      await workbench.refresh();
      assertDeskPaymentBoundary();
      Array.from(window.document.querySelectorAll("button")).find(b=>b.textContent.includes("重新获取付款码")).click();
    }
    await until(()=>(hosted?el('[data-go="pay"]'):el("#qr svg path"))&&idle(),hosted?"hosted cashier button":"signed native QR");
    if (hosted) assert.ok(!el("#qr svg"),"hosted checkout uses a button without QR");
    assert.ok(!el('[data-go="reported"]'));
    assert.ok(el('[data-go="pay"]'));
    const list=(await buyer.api("orders")).items;
    assert.equal(sent[0].contactEmail,legacyOwner ? "owner@example.invalid" : undefined);
    if (legacyOwner) assert.equal((await buyer.api("session")).user.email,"owner@example.invalid");
    assert.equal(list.length,1);
    const id=list[0].orderId;
    assert.deepEqual(paymentRequests,balance?[{orderId:id}]:[],"native retry uses the existing order only");
    const firstStatus=await buyer.api("status",{orderId:id,action:"read"});
    checkCustomerPrice();
    assert.equal(firstStatus.paymentMode,"alipay");
    assert.equal(firstStatus.fulfillment.fee,undefined);
    assert.equal(list[0].fulfillment.fee,undefined);
    if(!hosted) assert.doesNotMatch(JSON.stringify([list, firstStatus]), /zpay/i);
    if (!hosted) assert.match(firstStatus.paymentUrl,/^https:\/\/qr\.alipay\.com\/fixture_[1-9][0-9]{31}$/,"native qrcode wins over the different payurl");
    await visitCashier(firstStatus);
    if(decodeQR && !hosted) {
      const svg=el("#qr svg");
      const modules=Array.from(svg.querySelector("path").getAttribute("d").matchAll(/M(\d+) (\d+)h1v1h-1z/g),m=>[Number(m[1]),Number(m[2])]);
      assert.ok(modules.length>0);
      const decoded=await request({op:"decode",id,size:Number(svg.getAttribute("viewBox").split(" ")[2]),modules});
      assert.equal(decoded.data,decoded.expected,"actual rendered QR decodes to the exact payment URL");
      assert.equal(decoded.data,(await buyer.api("status",{orderId:id,action:"read"})).paymentUrl);
    }
    const stage=async()=> (await buyer.api("status",{orderId:id,action:"read"})).stage;
    assert.equal(list[0].price,180);
    assert.deepEqual(sent[0].selection,{region:"US",purpose:"renew",minutes:25,autoSubmit:true});
    assert.equal(list[0].paymentMode,"alipay");
    assert.equal(list[0].merchantOrder,undefined);
    assert.equal(list[0].fulfillment.claimState,"unpaid");
    assert.ok(!el('[data-go="claim"]'));
    assert.equal((await buyer.api("purchase",sent[0])).orderId,id);
    assert.deepEqual(await request({op:"counts",id}),{events:balance?{zpay_balance:1,zpay_retry:1}:{},orders:1,amount:"180.00"});
    await workbench.refresh();
    assertDeskPaymentBoundary();
    const before = notifications.length;
    for (const c of ["bad_signature","unsettled","wrong_amount"]) {
      await callback((await request({id,op:"event",case:c})).query,false);
      assert.equal(await stage(),"awaiting_payment");
      await workbench.refresh();
      assert.equal(notifications.length,before,"invalid notification never announces ready work");
      assertDeskPaymentBoundary();
      const unpaid=(await staff.api("queue")).items.find(item=>item.orderId===id);
      assert.equal(unpaid.fulfillment.claimState,"unpaid");
      assert.notEqual(unpaid.stage,"paid");
      await staff.api("manage",{orderId:id,action:"confirmed"},409);
    }
    const payment = await request({id,op:"event",case:"valid"});
    await Promise.all([callback(payment.query,true),callback(payment.query,true)]);
    assert.equal(await stage(),"paid");
    await workbench.refresh();
    assert.equal(notifications.length,before+1);
    await until(()=>admin('#ops-ticket[data-state="paid"]'),"automatically select the first actionable paid order");
    assertDeskPaymentBoundary(true);
    const eligible=(await staff.api("queue")).items.find(item=>item.orderId===id);
    assert.equal(eligible.paymentMode,"zpay");
    assert.equal(eligible.paymentState,"paid");
    assert.equal(eligible.fulfillment.claimState,"claimed");
    admin('[aria-label="查看订单 '+id+'"]').click();
    const merchantOrder = (await staff.api("queue")).items[0].merchantOrder;
    assert.match(merchantOrder,/^[1-9][0-9]{31}$/);
    assert.ok(admin("#detail").textContent.includes(merchantOrder));
    assert.equal(new URLSearchParams(payment.query).get("out_trade_no"),merchantOrder);
    assert.match(admin("#detail").textContent,/美国/);
    assert.ok(admin("#detail").textContent.includes("转到充值台"),"order detail directs real work to the recharge console");
    await until(()=>el('[data-stage="paid"]')&&idle(),"automatic status refresh");
    assert.ok(!el("#qr")&&!el('[data-go="pay"]'));
    const claimed=await buyer.api("status",{orderId:id,action:"read"});
    assert.equal(claimed.fulfillment.autoSubmit,true);
    assert.equal(claimed.fulfillment.claimState,"claimed");
    assert.ok(Number.isInteger(claimed.fulfillment.claimedAt));
    assert.equal(Object.hasOwn(claimed.fulfillment,"cdk"),false);
    assert.ok(!el('.claim-code')&&!el('[data-go="claim"]'),"paid order needs no customer claim code");
    assert.ok(!el('.fulfillment-timer'),"order page omits timers");
    assert.ok(!claimed.targetHint.includes("@example.invalid") || claimed.targetHint.includes("*"));
    assert.equal(claimed.handoffRequired,true);
    assert.equal(claimed.handoffEditable,true);
    assert.notEqual(claimed.deliveryState,"done","payment settlement is not benefit delivery");
    await until(()=>el('#handoff-form') && idle(),"customer handoff form");
    assert.equal(el('#handoff-form [name=targetChoice]:checked').value,"same");
    const targetEmail="channel-owner@example.invalid";
    el('#handoff-form [name=targetChoice][value=different]').click();
    el('#handoff-form [name=targetEmail]').value=targetEmail;
    el('#handoff-form [name=subscription]').value="inactive";
    el('#handoff-form [name=confirmed]').checked=true;
    el('#handoff-form').dispatchEvent(new window.Event("submit",{bubbles:true,cancelable:true}));
    await until(()=>el('#handoff-form [name=targetEmail]')?.value!==targetEmail && idle(),"customer handoff accepted");
    const handoffStatus=await buyer.api("status",{orderId:id,action:"read"});
    assert.equal(handoffStatus.handoff.same,false);
    assert.equal(handoffStatus.handoff.subscription,"inactive");
    assert.deepEqual(handoffRequests,[{orderId:id,action:"handoff",targetEmail,subscription:"inactive",confirmed:true,revision:0}]);
    assert.ok(handoffStatus.handoff.emailHint.includes("*"));
    assert.ok(!JSON.stringify(handoffStatus).includes(targetEmail),"customer response masks target");
    assert.ok(!window.document.querySelector('#membership').textContent.includes(targetEmail),"saved customer screen masks target");
    assert.ok(!JSON.stringify((await staff.api("queue")).items.find(x=>x.orderId===id)).includes(targetEmail),"unclaimed target remains masked in queue");
    await workbench.refresh();
    assert.equal(notifications.length,before+2,"settlement and a separate target selection");
    await workbench.refresh();
    assert.equal(notifications.length,before+2,"no repeated alerts on refresh");
    assert.ok(!JSON.stringify(notifications).includes("@example.invalid"));
    let receipt;
    const action = name => admin('#ops-ticket [data-op="'+name+'"]');
    async function operate(name,state,internal,phase) {
      await until(()=>action(name) && !action(name).disabled,"enabled staff action "+name);
      action(name).click();
      await until(()=>admin("#confirm-yes") && !admin("#confirm-yes").disabled,"staff confirmation "+name);
      admin("#confirm-yes").click();
      await until(()=>admin('#ops-ticket[data-state="'+state+'"]') && (!phase || admin("#ops-ticket").dataset.redemption===phase),"staff accepted "+name);
      const next=state==="done"?"done":"processing";
      assert.equal(await stage(),next);
      const progress=(await staff.api("queue")).items.find(x=>x.orderId===id);
      assert.equal(progress.workState,internal);
      assert.ok(progress.operator);
      if(["submitted","hold"].includes(state)) assert.equal(progress.execution.receipt,receipt,"original channel receipt persists while assigned work is active");
      if(state==="done") assert.equal(progress.execution.receipt,"","closed work masks the internal reference");
      const publicOrder=(await buyer.api("orders")).items.find(x=>x.orderId===id);
      assert.equal(publicOrder.stage,next);
      assert.ok(!("operator" in publicOrder) && !("workState" in publicOrder) && !("execution" in publicOrder));
      if(receipt) assert.ok(!JSON.stringify(publicOrder).includes(receipt),"buyer cannot read the internal channel receipt");
      const publicStatus=await buyer.api("status",{orderId:id,action:"read"});
      assert.ok(!("execution" in publicStatus));
      if(receipt) assert.ok(!JSON.stringify(publicStatus).includes(receipt),"candidate supplier reference is masked");
      assert.equal(publicStatus.deliveryState,state);
      assert.ok(!JSON.stringify([publicOrder,publicStatus]).includes(targetEmail));
      el('[data-go="refresh"]').click();
      await until(()=>el('[data-stage="'+next+'"]')&&idle(),"buyer sees "+next);
    }
    await operate("confirmed","ready","claimed");
    assert.equal((await staff.api("queue")).items.find(x=>x.orderId===id).handoff.email,targetEmail,"only assigned operator gets exact delivery target");
    assert.ok(!JSON.stringify((await owner.api("queue")).items.find(x=>x.orderId===id)).includes(targetEmail),"other operator cannot read assigned target");
    channel=await createChannelMock();
    const assigned=(await staff.api("queue")).items.find(x=>x.orderId===id);
    const channelOrder={orderId:assigned.orderId,email:assigned.handoff.email,plan:assigned.service,
      region:assigned.fulfillment.region,purpose:assigned.fulfillment.purpose};
    assert.notEqual(assigned.email,channelOrder.email,"contact address must not substitute for target account");
    assert.equal((await channel.operator("/preflight",channelOrder)).eligible,false,"payment does not authorize another account");
    admin("#ops-channel").value="partner";
    admin("#ops-channel").dispatchEvent(new desk.window.Event("change",{bubbles:true}));
    const verified=admin("#ops-verified");
    assert.ok(verified && !verified.disabled,"staff must explicitly verify eligibility");
    verified.checked=true;
    verified.dispatchEvent(new desk.window.Event("change",{bubbles:true}));
    await operate("prepare","started","claimed","reserve");
    assert.equal((await buyer.api("status",{orderId:id,action:"read"})).handoffEditable,false);
    const reserved=await channel.operator("/reserve",channelOrder);
    const supplyRef=reserved.supplyRef;
    const supplyInput=admin("#ops-supply-ref");
    assert.ok(supplyInput && !supplyInput.disabled);
    supplyInput.value=supplyRef;
    supplyInput.dispatchEvent(new desk.window.Event("input",{bubbles:true}));
    await operate("reserve","started","claimed","reserved");
    await channel.operator("/invite",{...channelOrder,supplyRef});
    const sentCheck=admin("#ops-sent");
    assert.ok(sentCheck && !sentCheck.disabled);
    sentCheck.checked=true;
    sentCheck.dispatchEvent(new desk.window.Event("change",{bubbles:true}));
    await operate("sent","started","claimed","sent");
    const sentStatus=await buyer.api("status",{orderId:id,action:"read"});
    assert.equal(sentStatus.redemption.phase,"sent");
    assert.ok(Number.isInteger(sentStatus.redemption.revision));
    const {reference}=await channel.owner("/owner/approve",{orderId:id,email:targetEmail,plan:"chatgpt-plus",region:"US",purpose:"renew",ownerConsent:true});
    assert.notEqual(reference,supplyRef);
    assert.equal((await channel.operator("/preflight",{...channelOrder,region:"PH"})).eligible,false);
    assert.equal((await channel.operator("/preflight",{...channelOrder,plan:"chatgpt-pro"})).eligible,false);
    assert.equal((await channel.operator("/preflight",channelOrder)).state,"insufficient_funds");
    await channel.operator("/submit",channelOrder,409);
    assert.equal(channel.submissions,0,"insufficient funds cannot submit");
    channel.fund();
    assert.equal((await channel.operator("/preflight",channelOrder)).state,"ready");

    el('[data-go="refresh"]').click();
    await until(()=>el('#redemption-form input[name=reference]') && idle(),"buyer supplier-reference report form");
    el('#redemption-form input[name=reference]').value=reference;
    el('#redemption-form button[type=submit]').click();
    await until(()=>redemptionRequests.length===1 && idle(),"buyer supplier-reference report accepted");
    const reported=await buyer.api("status",{orderId:id,action:"read"});
    assert.equal(reported.redemption.phase,"reported");
    assert.deepEqual(redemptionRequests,[{orderId:id,action:"redeem_report",reference,revision:sentStatus.redemption.revision}]);
    assert.ok(!JSON.stringify(reported).includes(reference),"reported supplier reference stays masked for buyer");
    const beforeReport=notifications.length;
    await workbench.refresh();
    assert.equal(notifications.length,beforeReport+1,"buyer report alerts assigned staff");
    await workbench.refresh();
    assert.equal(notifications.length,beforeReport+1,"buyer report notification is not repeated");
    const reportedOrder=(await staff.api("queue")).items.find(x=>x.orderId===id);
    assert.ok(JSON.stringify(reportedOrder).includes(supplyRef),"assigned operator can check buyer reference");
    assert.equal(reportedOrder.redemption.reference,reference);
    assert.ok(!JSON.stringify((await owner.api("queue")).items.find(x=>x.orderId===id)).includes(supplyRef),"other operator cannot read candidate reference");

    assert.equal((await channel.operator("/submit",channelOrder,504)).state,"timeout_after_acceptance");
    assert.equal(channel.submissions,1);
    const accepted=await channel.operator("/status",{orderId:id});
    assert.equal(accepted.state,"pending");
    assert.ok(accepted.receipt && accepted.orderId===id);
    receipt=accepted.receipt;
    assert.equal((await channel.operator("/submit",{...channelOrder,email:assigned.email},409)).state,"order_mismatch");
    assert.equal(accepted.benefitGranted,false,"channel acceptance is not delivery");
    assert.equal((await channel.operator("/submit",channelOrder)).duplicate,true,"same idempotency key recovers original acceptance");
    assert.equal(channel.submissions,1,"accepted timeout and retry never create another channel order");
    function enterReceipt() {
      const input=admin("#ops-receipt");
      assert.ok(input && !input.disabled,"channel receipt is entered in the recharge console");
      input.value=receipt;
      input.dispatchEvent(new desk.window.Event("input",{bubbles:true}));
      const matched=admin("#ops-matched-ref");
      assert.ok(matched && !matched.disabled,"receipt must be matched to original supplier order");
      matched.checked=true;
      matched.dispatchEvent(new desk.window.Event("change",{bubbles:true}));
    }
    enterReceipt();
    await operate("submitted","submitted","submitted");
    assert.equal(action("done").disabled,true,"staff cannot finish without explicit entitlement verification");
    await operate("hold","hold","hold");
    const held=(await staff.api("queue")).items.find(x=>x.orderId===id);
    assert.equal(held.execution.reason,"unknown","default hold reason requires checking the original transaction");
    assert.equal(held.execution.receipt,receipt);
    enterReceipt();
    await operate("submitted","submitted","submitted");
    assert.equal((await channel.operator("/status",{orderId:id})).state,"pending");
    assert.equal((await channel.operator("/status",{orderId:id})).benefitGranted,false);
    channel.grant(id,receipt);
    const granted=await channel.operator("/status",{orderId:id});
    assert.equal(granted.state,"completed");
    assert.equal(granted.receipt,receipt,"reconcile original channel transaction");
    assert.equal(granted.benefitGranted,true);
    const entitlement=admin("#ops-entitlement");
    assert.ok(entitlement && !entitlement.disabled);
    entitlement.checked=true;
    entitlement.dispatchEvent(new desk.window.Event("change",{bubbles:true}));
    await operate("done","done","done");
    await callback(payment.query,true);
    assert.equal(await stage(),"done");
    const completed=(await staff.api("queue")).items.find(x=>x.orderId===id);
    assert.equal(completed.execution.receipt,"","completed queue masks the internal channel reference");
    assert.equal((await channel.operator("/status",{orderId:id})).receipt,receipt,"payment replay preserves original provider transaction");
    assert.equal(completed.execution.state,"done");
    const audit=await request({op:"counts",id});
    assert.equal(audit.orders,1);
    assert.equal(audit.amount,"180.00");
    for(const [event,count] of Object.entries({payment_verified:1,auto_submit:1,handoff:1,confirmed:1,prepare:1,reserve:1,sent:1,redeem_report:1,submitted:2,hold:1,done:1})) assert.equal(audit.events[event],count,event);
    if(balance) for(const event of ["zpay_balance","zpay_retry"]) assert.equal(audit.events[event],1,event);
    const stale=await buyer.api("purchase",{...sent[0],requestId:randomUUID(),expectedPrice:150,selection:{...sent[0].selection,region:"default"}},409);
    assert.equal(stale.error,"price_changed");
    const fallback=await buyer.api("purchase",{...sent[0],requestId:randomUUID()},201);
    await visitCashier(await buyer.api("status",{orderId:fallback.orderId,action:"read"}));
    assert.equal((await request({op:"reconcile",id:fallback.orderId})).count,1);
    const recovered=await buyer.api("status",{orderId:fallback.orderId,action:"read"});
    assert.equal(recovered.fulfillment.claimState,"claimed");
    assert.equal(recovered.fulfillment.autoSubmit,true);
    assert.ok(Number.isInteger(recovered.fulfillment.claimedAt));
    assert.equal(Object.hasOwn(recovered.fulfillment,"cdk"),false);
    assert.equal((await request({op:"counts",id:fallback.orderId})).events.auto_submit,1);
    const coaching=await buyer.api("purchase",{service:"registration-help",expectedPrice:10,requestId:randomUUID(),consent:true},201);
    assert.notEqual(coaching.orderId,id,"coaching is an unrelated order");
    const coachingRead=()=>buyer.api("status",{orderId:coaching.orderId,action:"read"});
    assert.equal((await coachingRead()).price,10);
    assert.equal((await coachingRead()).fulfillment,undefined,"coaching has no membership code or claim gate");
    await visitCashier(await coachingRead());
    const coachingPayment=await request({id:coaching.orderId,op:"event",case:"valid"});
    await Promise.all([callback(coachingPayment.query,true),callback(coachingPayment.query,true)]);
    assert.equal((await coachingRead()).stage,"paid");
    for(const [action,next] of [["confirmed","processing"],["done","done"]]) {
      await staff.api("manage",{orderId:coaching.orderId,action});
      assert.equal((await coachingRead()).stage,next);
    }
    await callback(coachingPayment.query,true);
    assert.deepEqual(await request({op:"counts",id:coaching.orderId}),{orders:3,amount:"10.00",events:{payment_verified:1,confirmed:1,done:1}});
    assert.equal(await stage(),"done","coaching leaves the membership order unchanged");
    console.log("Offline ZPAY "+(hosted?"hosted":"mapi")+" passed: customer/admin/staff UI; loopback-only; paid account handoff and privacy; reserved external invitation and buyer reference report; separate synthetic owner approval; plan/region preflight; insufficient funds; accepted timeout and original-order reconcile/dedup; pending to granted; explicit entitlement verification before delivery; callback replay; missed notification; unrelated registration-help ¥10. QR decode: "+(hosted?"button-only hosted checkout":decodeQR?"in-memory ZXing matched exact payment URL":"skipped (enable FRAMEAI_QR_DECODE or FRAMEAI_QR_READER)"));
  } finally {
    workbench?.destroy();
    await channel?.close();
    desk?.window.close();browser?.window.close();
    child.stdin.end(JSON.stringify({op:"stop"})+"\n");
    const code=await exit;clearTimeout(timer);
    if(code)process.exitCode=1;
  }
}
scenario().catch(error=>{console.error(error);process.exitCode=1;});
