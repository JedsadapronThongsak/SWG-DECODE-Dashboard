/* SCS RH25.2 · Classic navigation + persistent MQTT SD History · 2026-12-21
 * Read-only observer: does not publish /cmd, /cfg/set, RF or Safety controls.
 * The source RH24 live charts, 360 car graphics and rotating wind fan remain unchanged.
 */
(()=>{
'use strict';
const PREFIX='scs-rh25-history-cache-v1:';
const DAY=86400, MAX_SPAN=7*DAY, REQUEST_TIMEOUT_MS=45000, RELOAD_COOLDOWN_MS=8000;
const id=x=>document.getElementById(x);
let attached=null,active=null,cache={},device='',requestedRange='24h',rawRequestCounter=0,readyPreviously=false,autoRequested=false;
let rows=[],displayRange=null,resultState='WAITING FOR RH25',lastProgressAt=0,checkTimer=0;
let retry=null, lastRequestAt=0, reloadBlockedUntil=0;
const loggingVisible=()=>!document.hidden && !id('scsH25Panel')?.closest('[data-page]')?.hidden;
function safeStorageGet(k){try{return localStorage.getItem(k)}catch(_){return null}}
function safeStorageSet(k,v){try{localStorage.setItem(k,v)}catch(_){}}
const pretty=v=>Number.isFinite(v)?v.toFixed(1):'--';
const formatTS=sec=>new Date(sec*1000).toLocaleString('th-TH',{hour:'2-digit',minute:'2-digit',day:'2-digit',month:'2-digit',hour12:false});
function resetDevice(next){
 if(next===device)return;device=next;active=null;retry=null;lastRequestAt=0;reloadBlockedUntil=0;rows=[];displayRange=null;cache={};autoRequested=false;
 try{const c=JSON.parse(safeStorageGet(PREFIX+device)||'{}');if(c&&typeof c==='object'&&c.version===1&&c.series)cache=c.series;}catch(_){}
}
function getRange(){
 const now=Math.floor(Date.now()/1000),range=requestedRange;
 let end=now,start=now-DAY;
 if(range==='1h')start=now-3600;
 else if(range==='6h')start=now-21600;
 else if(range==='24h')start=now-DAY;
 else if(range==='7d')start=now-7*DAY;
 else if(range==='custom'){
   const a=Date.parse(id('scsH25From')?.value||'');const b=Date.parse(id('scsH25To')?.value||'');
   if(!Number.isFinite(a)||!Number.isFinite(b))return {error:'กรุณาเลือกวันและเวลาเริ่ม–สิ้นสุด'};
   start=Math.floor(a/1000);end=Math.floor(b/1000);
 }
 const span=end-start;
 if(!Number.isFinite(span)||span<=0||span>MAX_SPAN)return {error:'ช่วงเวลาต้องมากกว่า 0 และไม่เกิน 7 วัน'};
 if(start<1700000000||end>4102444800)return {error:'วันที่อยู่นอกช่วงที่ ESP32 รองรับ'};
 let bucket=span<=3600?60:span<=21600?300:span<=DAY?900:3600;
 if(span/bucket>240)return {error:'ช่วงเวลามีจำนวนจุดเกินขีดจำกัด'};
 return {start,end,bucket};
}
function validateRow(r){
 if(!Array.isArray(r)||r.length!==8||!Number.isInteger(r[0])||r[0]<1700000000)return false;
 for(let i=1;i<=4;i++)if(r[i]!==null&&(!Number.isFinite(r[i])||Math.abs(r[i])>100000))return false;
 return Number.isInteger(r[5])&&r[5]>=-1&&r[5]<=2&&Number.isInteger(r[6])&&Number.isInteger(r[7]);
}
function setState(s,kind='neutral'){
 resultState=s;const e=id('scsH25Status');if(!e)return;e.textContent=s;e.dataset.kind=kind;
}
function setLabel(range){
 const human={"1h":"1 ชั่วโมง","6h":"6 ชั่วโมง","24h":"24 ชั่วโมง","7d":"7 วัน","custom":"เลือกเอง"};
 const e=id('scsH25RangeText');if(e)e.textContent='ย้อนหลัง '+(human[range]||range);
 for(const b of document.querySelectorAll('#scsH25Controls [data-scs-range]'))b.setAttribute('aria-pressed',b.dataset.scsRange===range?'true':'false');
 const custom=id('scsH25Custom');if(custom)custom.hidden=range!=='custom';
}
function showCache(){
 const last=cache[requestedRange],range=getRange();
 if(last?.rows&&Array.isArray(last.rows)&&Number.isFinite(last.start)&&Number.isFinite(last.end)
    &&[60,300,900,3600].includes(last.bucket)
    &&(requestedRange!=='custom'||(!range.error&&range.start===last.start&&range.end===last.end))){
   const valid=last.rows.filter(validateRow);
   if(valid.length){rows=valid;displayRange={start:last.start,end:last.end,bucket:last.bucket,range:requestedRange,savedAt:last.savedAt,status:last.status||'CACHED'};}
 }
 if(rows.length)setState('CACHED · แสดงข้อมูล SD ล่าสุดที่มี (ไม่ใช่ Live)','cached');
 else setState('รอเชื่อมต่อเพื่อดึงข้อมูลจาก SD','pending');
 render();
}
function loadHistoryFromCacheAndRequest(){
 showCache();requestHistory();
}
function cacheResult(request){
 cache[request.range]={rows:request.rows.slice(0,500),savedAt:Date.now(),bucket:request.bucket,start:request.start,end:request.end,status:request.status};
 safeStorageSet(PREFIX+device,JSON.stringify({version:1,series:cache}));
}
function ready(){
 return typeof client!=='undefined'&&attached===client&&!!attached?.connected&&typeof subscriptionOK!=='undefined'&&subscriptionOK===true
   &&id('subState')?.textContent==='SUBSCRIBED'&&typeof base==='string'&&base.startsWith('umbrella/');
}
function activeDevice(){
 return typeof base==='string'&&base.startsWith('umbrella/')?base.slice('umbrella/'.length):'';
}
function retainNote(){return rows.length?' · คงกราฟ SD ล่าสุดไว้':'';}
function failRequest(message){
 active=null;setState(message+retainNote(),'warning');render();
}
function recover(message){
 const prior=active;
 if(!prior || prior.retried || !ready() || !loggingVisible() || prior.range!==requestedRange){
   failRequest(message+' · กดโหลดใหม่ได้');return;
 }
 retry={prior,due:Date.now()+2500};
 failRequest(message+' · กำลังลองใหม่อัตโนมัติ 1 ครั้ง');
}
function requestHistory(force=false,prior=null){
 if(active||retry){
   setState('กำลังอ่าน SD · กรุณารอให้คำขอปัจจุบันจบ'+retainNote(),'pending');render();return;
 }
 if(force&&Date.now()<reloadBlockedUntil){
   const left=Math.max(1,Math.ceil((reloadBlockedUntil-Date.now())/1000));
   setState('SD SYNC เพิ่งจบ · โหลดใหม่ได้ใน '+left+' วินาที'+retainNote(),'pending');render();return;
 }
 const range=prior||getRange();
 if(range.error){setState(range.error+retainNote(),'error');return;}
 if(!ready()){setState('MQTT OFFLINE / SUBSCRIBE PENDING · รอเชื่อมต่อ'+retainNote(),'pending');return;}
 const currentDevice=activeDevice();
 if(!currentDevice)return;
 if(currentDevice!==device){resetDevice(currentDevice);showCache();}
 const same=active&&active.range===requestedRange&&(requestedRange!=='custom'||(active.start===range.start&&active.end===range.end));
 if(same && (!force || Date.now()-lastRequestAt<5000)){
   setState('กำลังอ่าน SD · รอข้อมูลจาก ESP32'+retainNote(),'pending');return;
 }
 retry=null;lastRequestAt=Date.now();
 const reqId='h'+Date.now().toString(36)+(++rawRequestCounter).toString(36)+Math.random().toString(36).slice(2,8);
 active={id:reqId,range:requestedRange,start:range.start,end:range.end,bucket:range.bucket,rows:[],seq:0,status:'READING',at:Date.now(),retried:!!prior,lines:-1};
 autoRequested=true;lastProgressAt=Date.now();
 setState((prior?'ลองใหม่ 1/1 · ':'')+'ส่งคำขอ SD · รอ ESP32 ตอบรับ'+retainNote(),'pending');render();
 const request={id:reqId,device:currentDevice,start:range.start,end:range.end,bucket_sec:range.bucket};
 try{
   attached.publish(base+'/history/request',JSON.stringify(request),{qos:0,retain:false},e=>{
     if(e&&active?.id===reqId)recover('ส่งคำขอ SD ไม่สำเร็จ');
   });
 }catch(e){if(active?.id===reqId)recover('ส่งคำขอ SD ไม่สำเร็จ');}
}
function onHistory(topic,payload){
 if(!active||!ready()||topic!==base+'/history/response')return;
 let data;try{data=JSON.parse(payload.toString())}catch(_){return;}
 if(data?.v!==1||data.id!==active.id||data.bucket_sec!==active.bucket)return;
 if(data.event==='STARTED'||data.event==='PROGRESS'){
   if(!Number.isSafeInteger(data.lines)||data.lines<=active.lines)return;
   active.lines=data.lines;lastProgressAt=Date.now();
   const elapsed=Math.floor((Date.now()-active.at)/1000);
   setState((data.event==='STARTED'?'ESP32 รับคำขอแล้ว':'อ่าน SD แล้ว '+data.lines.toLocaleString('en-US')+' บรรทัด')+
     ' · '+elapsed+' วินาที · ได้รับ '+active.rows.length+' จุด'+retainNote(),'pending');
   return;
 }
 if(!Array.isArray(data.rows)||!Number.isInteger(data.seq))return;
 if(data.seq<active.seq)return;
 if(data.seq>active.seq){recover('SD HISTORY INCOMPLETE · ขาด packet '+active.seq);return;}
 if(data.rows.length>10||!data.rows.every(validateRow)){failRequest('SD HISTORY INVALID · รูปแบบข้อมูลไม่ถูกต้อง');return;}
 active.seq++;lastProgressAt=Date.now();
 for(const r of data.rows)if(r[0]>=active.start-active.bucket&&r[0]<active.end){
   const prior=active.rows[active.rows.length-1];
   if(!prior||prior[0]!==r[0])active.rows.push(r);
 }
 if(data.done!==true){
   // On the first load only, show received chunks as explicitly incomplete.
   // A completed previous result remains untouched during refresh.
   if(active.rows.length&&(!rows.length||displayRange?.requestId===active.id)){
     rows=active.rows.slice();
     displayRange={start:active.start,end:active.end,bucket:active.bucket,range:active.range,savedAt:Date.now(),requestId:active.id,status:'INCOMPLETE'};
     render();
   }
   setState('อ่าน SD อยู่ · ได้รับ '+active.rows.length+' ช่วงเวลา · '+active.seq+' packet'+retainNote(),'pending');
   return;
 }
 const request=active;active=null;
 reloadBlockedUntil=Date.now()+RELOAD_COOLDOWN_MS;
 request.status=String(data.status||'UNKNOWN');
 const status=request.status,part=Number(data.missing_days)||0;
 const details=request.rows.length+' ช่วงเวลา · ไฟล์ขาด '+part+' วัน';
 if((status==='COMPLETE'||status==='PARTIAL_FILES')&&request.rows.length){
   request.rows.sort((a,b)=>a[0]-b[0]);
   rows=request.rows.slice();
   displayRange={start:request.start,end:request.end,bucket:request.bucket,range:request.range,savedAt:Date.now(),status:request.status};
   cacheResult(request);
   setState((status==='COMPLETE'?'SYNC COMPLETE · ':'PARTIAL HISTORY · ')+details,status==='COMPLETE'?'success':'warning');
 }else if(status==='NO_DATA'||(status==='COMPLETE'&&!request.rows.length)){
   setState('ไม่มีข้อมูลจริงในช่วงที่ขอ (NO DATA)'+retainNote(),'warning');
 }else if(status==='SD_NOT_READY'){
   setState('ESP32 ไม่พบ SD Card / SD NOT READY'+retainNote(),'error');
 }else{
   setState('History: '+status+' · '+details+retainNote(),'warning');
 }
 render();
}
function onDisconnect(){
 readyPreviously=false;autoRequested=false;active=null;retry=null;
 setState('MQTT OFFLINE'+retainNote(),'cached');render();
}
function attachClient(){
 const c=typeof client!=='undefined'?client:null;
 if(c===attached)return;
 if(attached){attached.removeListener('message',onHistory);attached.removeListener('close',onDisconnect);attached.removeListener('offline',onDisconnect);}
 attached=c;readyPreviously=false;autoRequested=false;active=null;retry=null;
 if(!c)return;
 c.on('message',onHistory);c.on('close',onDisconnect);c.on('offline',onDisconnect);
}
function poll(){
 attachClient();
 const next=activeDevice();
 if(next&&next!==device){resetDevice(next);showCache();}
 const connected=ready();
 if(connected&&!readyPreviously)autoRequested=false;
 if(connected && loggingVisible() && !autoRequested && requestedRange!=='custom'){
   autoRequested=true;requestHistory();
 }
 if(!connected&&readyPreviously)onDisconnect();
 readyPreviously=connected;
 if(retry && Date.now()>=retry.due){
   const prior=retry.prior;retry=null;
   if(connected && loggingVisible() && !active && prior.range===requestedRange)requestHistory(false,prior);
   else if(!active)failRequest('หยุดรอ SD · กดโหลดใหม่ได้');
 }
 if(active && Date.now()-active.at>=900000)failRequest('อ่าน SD เกิน 15 นาที · ลองเลือกช่วงสั้นลง');
 else if(active && Date.now()-lastProgressAt>=REQUEST_TIMEOUT_MS)recover('ไม่ได้รับข้อมูล SD เพิ่มใน 45 วินาที');
 if(!active&&!retry&&reloadBlockedUntil&&Date.now()>=reloadBlockedUntil){reloadBlockedUntil=0;render();}
}
function paint(kind,canvas){
 if(!canvas)return;
 const dpr=Math.min(window.devicePixelRatio||1,2.5);const css=canvas.getBoundingClientRect();
 if(css.width<10||css.height<10)return;
 canvas.width=Math.round(css.width*dpr);canvas.height=Math.round(css.height*dpr);
 const ctx=canvas.getContext('2d');ctx.scale(dpr,dpr);
 const w=css.width,h=css.height,plotLeft=43,plotRight=w-12,top=12,bottom=h-46;
 ctx.fillStyle='#102d44';ctx.fillRect(0,0,w,h);
 ctx.strokeStyle='#2e5266';ctx.lineWidth=1;ctx.fillStyle='#9fc0d0';ctx.font='12px system-ui';
 const range=displayRange||getRange();const from=range.error?(rows[0]?.[0]||0):range.start;
 const to=range.error?(rows.at(-1)?.[0]||from+3600):range.end;
 const valid=(kind==='wind'?rows.flatMap(r=>[r[1],r[2],r[3]]):rows.map(r=>r[4])).filter(Number.isFinite);
 if(!rows.length||!valid.length){ctx.fillStyle='#c8e2ec';ctx.font='bold 14px system-ui';ctx.fillText('NO HISTORICAL DATA',plotLeft+5,Math.round(h*.42));ctx.font='12px system-ui';ctx.fillText('รอข้อมูลจริงจาก SD / RH25',plotLeft+5,Math.round(h*.42)+23);return;}
 let minVal=Math.min(...valid),maxVal=Math.max(...valid);
 if(kind==='wind')minVal=Math.max(0,Math.min(minVal,0));
 if(maxVal-minVal<2){maxVal+=1;minVal-=1;}
 const pad=(maxVal-minVal)*.12;minVal-=pad;maxVal+=pad;
 for(let tick=0;tick<=4;tick++){
   const y=top+(bottom-top)*tick/4;
   ctx.beginPath();ctx.moveTo(plotLeft,y);ctx.lineTo(plotRight,y);ctx.stroke();
   ctx.fillText((maxVal-(maxVal-minVal)*tick/4).toFixed(1),5,y+4);
 }
 const dt=Math.max(1,to-from);const px=t=>plotLeft+(t-from)/dt*(plotRight-plotLeft);
 for(let tick=0;tick<=2;tick++){
   const t=from+dt*tick/2,x=px(t);ctx.fillStyle='#a5c3d1';
   const label=dt>DAY?new Date(t*1000).toLocaleDateString('th-TH',{day:'2-digit',month:'2-digit'}):new Date(t*1000).toLocaleTimeString('th-TH',{hour:'2-digit',minute:'2-digit',hour12:false});
   ctx.fillText(label,Math.max(plotLeft,Math.min(w-52,x-22)),h-14);
 }
 // Observed Reed endpoint state per bucket; mixed/unknown are explicitly distinct.
 for(const r of rows){
   if(r[0]<from||r[0]>to)continue;
   const bucketWidth=dt>0?((range.bucket||60)/dt)*(plotRight-plotLeft):5;
   ctx.fillStyle=r[5]===1?'#29b99e':r[5]===0?'#ab9cea':r[5]===2?'#e7c56b':'#687b91';
   ctx.fillRect(px(r[0]),bottom+4,Math.min(12,Math.max(2,bucketWidth||4)),6);
 }
 const sets=kind==='wind'?[
   {i:1,c:'#67d6d4',w:2.3},{i:2,c:'#f4d36d',w:1.7},{i:3,c:'#fa947d',w:2}]:[{i:4,c:'#80dbdd',w:2.4}];
 for(const series of sets){
   ctx.strokeStyle=series.c;ctx.lineWidth=series.w;ctx.beginPath();let previous=null;
   for(const r of rows){
     const t=Math.max(from,r[0]),v=r[series.i];
     if(r[0]+(range.bucket||60)<=from||t>to||!Number.isFinite(v)){previous=null;continue;}
     const x=px(t),y=bottom-(v-minVal)/(maxVal-minVal)*(bottom-top);
     // An empty time bucket is a gap, NOT an interpolated observation.
     if(!previous||t-previous> (range.bucket||60)*1.6){ctx.moveTo(x,y);ctx.lineTo(x+.5,y);}else ctx.lineTo(x,y);
     previous=t;
   }
   ctx.stroke();
 }
}
function render(){
 const r=displayRange||getRange();
 const shown=id('scsH25Displayed');
 if(shown)shown.textContent=displayRange?'ข้อมูลที่กราฟแสดง ('+(displayRange.status||'CACHED')+'): '+formatTS(displayRange.start)+' – '+formatTS(displayRange.end)+' · '+ Math.round(displayRange.bucket/60)+' นาที/จุด · โหลดล่าสุด '+new Date(displayRange.savedAt||Date.now()).toLocaleString('th-TH'):'ยังไม่มีข้อมูล SD ที่อ่านสำเร็จ';
 const busy=!!active||!!retry,cooling=!busy&&Date.now()<reloadBlockedUntil;
 const reload=id('scsH25Reload');if(reload){reload.disabled=busy||cooling;reload.textContent=active?'กำลังอ่าน SD…':retry?'กำลังเตรียมลองใหม่…':cooling?'รอสักครู่…':'↻ โหลดใหม่จาก SD';reload.setAttribute('aria-busy',String(busy));}
 for(const button of document.querySelectorAll?.('#scsH25Controls [data-scs-range]')||[])button.disabled=busy;
 const apply=id('scsH25Apply');if(apply)apply.disabled=busy;
 for(const input of document.querySelectorAll?.('#scsH25Custom input')||[])input.disabled=busy;
 const label=id('scsH25Summary');if(label){
   const last=rows.length?rows[rows.length-1]:null;
   const gap=rows.reduce((n,x,i)=>n+(i>0&&x[0]-rows[i-1][0]>(r.bucket||60)*1.6?1:0),0);
   label.textContent='จาก SD '+rows.length+' ช่วง · Gap '+gap+' ช่วง · Reed: OPEN=เขียว, CLOSED=ม่วง, เปลี่ยนระหว่างช่วง=เหลือง, UNKNOWN=เทา'+(last?' · ล่าสุด '+formatTS(last[0]):'');
 }
 paint('wind',id('scsH25Wind'));paint('temp',id('scsH25Temp'));
}
function mount(){
 if(id('scsH25Panel'))return true;
 const dest=mountNavigation()||document.querySelector('section[data-page="overview"]');
 if(!dest)return false;
 const elem=document.createElement('div');elem.id='scsH25Panel';
 elem.innerHTML=`<div class="scsh25-title"><div><strong>History Sync · SD Backfill</strong><small>ข้อมูลจริงจาก ESP32 RH25 · ไม่ใช่การจำลอง / ไม่มีการส่งคำสั่ง RF</small></div><span class="scsh25-readonly">READ ONLY</span></div>
 <div class="scsh25-actions" id="scsH25Controls">
 <div class="scsh25-ranges"><button type="button" data-scs-range="1h">1H</button><button type="button" data-scs-range="6h">6H</button><button type="button" data-scs-range="24h" aria-pressed="true">24H</button><button type="button" data-scs-range="7d">7D</button><button type="button" data-scs-range="custom">Custom</button></div>
 <button id="scsH25Reload" type="button">↻ โหลดใหม่จาก SD</button></div>
 <div id="scsH25Custom" class="scsh25-custom" hidden><label>เริ่มต้น <input id="scsH25From" type="datetime-local"></label><label>สิ้นสุด <input id="scsH25To" type="datetime-local"></label><button id="scsH25Apply" type="button">แสดงผล</button></div>
 <div id="scsH25Status" class="scsh25-status" data-kind="pending">WAITING FOR RH25</div><div id="scsH25RangeText" class="scsh25-caption">ย้อนหลัง 24 ชั่วโมง</div><div id="scsH25Displayed" class="scsh25-caption" role="status"></div>
 <div class="scsh25-charts">
  <div><div class="scsh25-chart-head"><strong>🌬️ Wind RPM / Gust · Historical</strong><button type="button" class="scs-chart-info-button" aria-expanded="false" aria-controls="scsH25WindInfo" title="วิธีอ่านกราฟลม">ⓘ</button></div>
   <div class="scsh25-legend" aria-label="คำอธิบายสีกราฟลม"><span style="--swatch:#67d6d4">Wind AVG</span><span style="--swatch:#f4d36d">Wind MAX</span><span style="--swatch:#fa947d">Gust MAX</span><span class="scsh25-reed" style="--swatch:#29b99e">Reed OPEN</span><span class="scsh25-reed" style="--swatch:#ab9cea">CLOSED</span><span class="scsh25-reed" style="--swatch:#e7c56b">เปลี่ยนสถานะ</span><span class="scsh25-reed" style="--swatch:#687b91">UNKNOWN</span></div>
   <div id="scsH25WindInfo" class="scs-chart-help" hidden><b>วิธีอ่าน:</b> แกนตั้งเป็น RPM และแกนนอนเป็นเวลา · <b>Wind AVG</b> คือค่าเฉลี่ยในแต่ละช่วง · <b>Wind MAX</b> คือค่าสูงสุดของลมในช่วง · <b>Gust MAX</b> คือยอดลมกระโชก จึงมักเป็นเส้นที่พุ่งสูงกว่า · แถบสีด้านล่างคือสถานะ Reed จริงของร่ม · เส้นขาดหมายถึงข้อมูล SD ขาด ไม่ใช่ค่า 0</div>
   <canvas id="scsH25Wind" aria-label="Wind AVG cyan, Wind MAX yellow, Gust MAX coral and Reed state history from actual SD records" role="img"></canvas></div>
  <div><div class="scsh25-chart-head"><strong>🌡️ Temperature °C · Historical</strong><button type="button" class="scs-chart-info-button" aria-expanded="false" aria-controls="scsH25TempInfo" title="วิธีอ่านกราฟอุณหภูมิ">ⓘ</button></div>
   <div class="scsh25-legend" aria-label="คำอธิบายสีกราฟอุณหภูมิ"><span style="--swatch:#80dbdd">Temperature AVG</span><span class="scsh25-reed" style="--swatch:#29b99e">Reed OPEN</span><span class="scsh25-reed" style="--swatch:#ab9cea">CLOSED</span><span class="scsh25-reed" style="--swatch:#e7c56b">เปลี่ยนสถานะ</span><span class="scsh25-reed" style="--swatch:#687b91">UNKNOWN</span></div>
   <div id="scsH25TempInfo" class="scs-chart-help" hidden><b>วิธีอ่าน:</b> แกนตั้งเป็น °C และแกนนอนเป็นเวลา · เส้นฟ้าคืออุณหภูมิเฉลี่ยจริงในแต่ละช่วงจาก SD · แถบสีด้านล่างแสดงตำแหน่งร่มในเวลาเดียวกัน เพื่อเทียบว่าอุณหภูมิสัมพันธ์กับการ OPEN/CLOSED หรือไม่ · เส้นขาดหมายถึงไม่มีข้อมูลในช่วงนั้น</div>
   <canvas id="scsH25Temp" aria-label="Temperature average cyan and Reed state history from actual SD records" role="img"></canvas></div>
 </div>
 <p id="scsH25Summary" class="scsh25-foot">ไม่มีข้อมูลจนกว่าจะได้รับข้อมูลจริงจาก SD</p><p class="scsh25-foot">ข้อมูลสรุปแต่ละช่วง: Wind AVG/MAX, Gust MAX, Temp AVG และ Reed สถานะจริง · ค่าที่ขาดแสดงเป็น Gap · กราฟ Live และ Thresholds เดิมอยู่ในหน้า ภาพรวม</p>`;
 if(dest.dataset.page==='logging')dest.append(elem);else dest.prepend(elem);
 for(const b of elem.querySelectorAll('[data-scs-range]'))b.addEventListener('click',()=>{
   if(active||retry){setState('กำลังอ่าน SD · รอให้จบก่อนเปลี่ยนช่วงเวลา'+retainNote(),'pending');render();return;}
   const next=b.dataset.scsRange;
   if(next!==requestedRange){retry=null;active=null;requestedRange=next;render();}
   setLabel(requestedRange);
   if(next!=='custom')loadHistoryFromCacheAndRequest();
   else setState('เลือกช่วงเวลาแล้วกดแสดงผล'+retainNote(),'pending');
 });
 id('scsH25Reload').addEventListener('click',()=>{if(!active&&!retry)requestHistory(true);});
 id('scsH25Apply').addEventListener('click',loadHistoryFromCacheAndRequest);
 for(const button of elem.querySelectorAll('.scs-chart-info-button'))button.addEventListener('click',()=>{
   const box=id(button.getAttribute('aria-controls'));if(!box)return;
   const open=button.getAttribute('aria-expanded')!=='true';button.setAttribute('aria-expanded',String(open));box.hidden=!open;
 });
 const now=new Date();
 const localVal=d=>{const offset=d.getTimezoneOffset()*60000;return new Date(d-offset).toISOString().slice(0,16)};
 id('scsH25To').value=localVal(now);id('scsH25From').value=localVal(new Date(now.getTime()-DAY*1000));
 window.addEventListener('resize',render,{passive:true});
 if(typeof ResizeObserver==='function'){const ro=new ResizeObserver(()=>requestAnimationFrame(render));for(const canvas of elem.querySelectorAll('canvas'))ro.observe(canvas);}
 const page=elem.closest('[data-page]');
 function resume(){
   if(!loggingVisible())return;
   if(!active&&!retry&&requestedRange!=='custom'&&Date.now()-lastRequestAt>60000)autoRequested=false;
   poll();requestAnimationFrame(render);
 }
 if(page)new MutationObserver(resume).observe(page,{attributes:true,attributeFilter:['hidden']});
 document.addEventListener('visibilitychange',resume);
 window.addEventListener('pageshow',resume);
 resetDevice(activeDevice()||id('device')?.value?.trim()||'unknown');setLabel(requestedRange);showCache();render();return true;
}
function headingBefore(canvas){
 let node=canvas?.previousElementSibling;
 while(node&&node.tagName!=='H3')node=node.previousElementSibling;
 return node;
}
function addDashboardGraphHelp(canvasId,helpHtml,legendHtml){
 const canvas=id(canvasId);if(!canvas||id(canvasId+'Help'))return;
 const heading=canvas.closest('.graph-panel')?.querySelector(':scope > h3')||headingBefore(canvas);if(!heading)return;
 heading.classList.add('scs-chart-heading');
 const button=document.createElement('button');button.type='button';button.className='scs-chart-info-button';button.textContent='ⓘ';button.title='วิธีอ่านกราฟ';button.setAttribute('aria-expanded','false');button.setAttribute('aria-controls',canvasId+'Help');heading.append(button);
 const help=document.createElement('div');help.id=canvasId+'Help';help.className='scs-chart-help';help.hidden=true;help.innerHTML=helpHtml;heading.after(help);
 button.addEventListener('click',()=>{const open=button.getAttribute('aria-expanded')!=='true';button.setAttribute('aria-expanded',String(open));help.hidden=!open;});
 if(legendHtml&&!canvas.parentElement.querySelector('[data-scs-legend="'+canvasId+'"]')){const legend=document.createElement('div');legend.className='scs-chart-color-key';legend.dataset.scsLegend=canvasId;legend.innerHTML=legendHtml;canvas.before(legend);}
}
function mountDashboardGraphHelp(){
 addDashboardGraphHelp('windGraph','<b>วิธีอ่าน:</b> เส้นฟ้า RPM คือความเร็วลมปัจจุบัน · เส้นเหลือง Gust คือยอดลมกระโชก · เส้นประ Reserved / Warning / Critical คือเกณฑ์ที่ ESP32 ยืนยัน · Reed OPEN/CLOSED ด้านล่างใช้เทียบตำแหน่งร่มในเวลาเดียวกัน · ช่วงขาดคือ NO DATA ไม่ใช่ค่า 0');
 addDashboardGraphHelp('tempGraph','<b>วิธีอ่าน:</b> เส้นฟ้าคืออุณหภูมิจริง °C · เส้นประ CLOSE / OPEN / Reserved คือเกณฑ์จาก ESP32 · Reed OPEN/CLOSED ด้านล่างช่วยเทียบตำแหน่งร่มกับอุณหภูมิ · ช่วงขาดคือ NO DATA ไม่ใช่ค่า 0');
 addDashboardGraphHelp('rh20-trend','<b>วิธีอ่าน:</b> เส้นฟ้าแสดง Internal RAM Free ที่ Browser รับจริงจาก ESP32 · ค่าสูงหมายถึง RAM ว่างมากกว่า · เส้นขาดเมื่อข้อมูลห่างกันเกิน 90 วินาที และระบบจะไม่สร้างค่ามาเชื่อมเอง','<span style="--swatch:#5ec8ff">Internal RAM Free</span>');
}
function mountNavigation(){
 const nav=document.querySelector('header nav'),main=document.querySelector('main');
 if(!nav||!main||typeof HMI_TABS==='undefined'||typeof setTab!=='function')return null;
 let page=document.querySelector('main > section[data-page="logging"]');
 if(!page){
   page=document.createElement('section');page.dataset.page='logging';page.hidden=true;
   const h=document.createElement('h2');h.className='page-title';h.textContent='SD Logging · ข้อมูลย้อนหลัง';page.append(h);
   const footer=main.querySelector(':scope > footer');main.insertBefore(page,footer||null);
   if(!HMI_TABS.includes('logging'))HMI_TABS.push('logging');
   const button=document.createElement('button');button.type='button';button.dataset.nav='logging';button.textContent='SD Logging';button.setAttribute('aria-current','false');
   nav.insertBefore(button,nav.querySelector('[data-nav="ladder"]')?.nextSibling||null);
   button.addEventListener('click',()=>setTab('logging'));
 }
 nav.classList.add('scs-classic-ribbon');
 const st=document.createElement('style');
 st.id='scs-classic-history-ribbon';
 st.textContent=`
 html body header nav.scs-classic-ribbon{display:grid!important;grid-template-columns:repeat(6,minmax(0,1fr))!important;gap:6px!important;width:100%;padding:6px 12px 9px!important}
 html body header nav.scs-classic-ribbon button{grid-column:auto!important;min-height:42px!important;white-space:nowrap;font-size:clamp(11px,1.2vw,15px)!important;padding:6px 4px!important}
 @media(max-width:720px){html body header nav.scs-classic-ribbon{grid-template-columns:repeat(3,minmax(0,1fr))!important}html body header nav.scs-classic-ribbon button{font-size:12px!important}}
 html body main>section[data-page][hidden]{display:none!important}
 #scsSettingsRibbon{margin:12px 0;padding:10px 12px!important;border-radius:12px;border:1px solid #d5e0eb;background:#f8fbfe}
 #scsSettingsRibbon>summary{cursor:pointer;font-weight:750;color:#234868}
 #scsSettingsRibbon .scs-category-buttons{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}
 #scsSettingsRibbon button{min-height:37px!important;font-size:12px!important;padding:6px 10px!important}
 html.swg-studio3 #scsSettingsRibbon button[aria-pressed="true"]{background:#0a6fd6!important;color:white!important;border-color:#0a6fd6!important}
 #cloud-settings .scs-category-hidden,#cloud-settings .scs-settings-list-hidden{display:none!important}
 main>section[data-page="logging"]{max-width:1400px;margin:auto}
 #scsH25Displayed{font-weight:700;margin:6px 0;color:#365c73}
 `;
 if(!id(st.id))document.head.append(st);
 mountSettingsRibbon();
 return page;
}
function mountSettingsRibbon(){
 const settings=id('cloud-settings');if(!settings||id('scsSettingsRibbon'))return;
 const list=settings.querySelector('.settings-list');
 const items=[...settings.querySelectorAll(':scope > .settings-list > details, :scope > details')];
 if(!items.length)return;
 const labels=['Schedule / Temp','Wind Safety','Repeated Gust','Auto Retry','OLED','Google Sheets','Network / AP','Multi-WiFi','RF Priority'];
 const ribbon=document.createElement('details');ribbon.id='scsSettingsRibbon';ribbon.open=true;
 const title=document.createElement('summary');title.textContent='Ribbon · หมวดการตั้งค่า (กดเพื่อย่อ / ขยาย)';ribbon.append(title);
 const buttons=document.createElement('div');buttons.className='scs-category-buttons';ribbon.append(buttons);
 let selected=-1;
 function choose(index){
   selected=index;
   items.forEach((item,i)=>{item.classList.toggle('scs-category-hidden',index!==-1&&i!==index);if(i===index)item.open=true;});
   if(list)list.classList.toggle('scs-settings-list-hidden',index!==-1&&!list.contains(items[index]));
   [...buttons.children].forEach((b,i)=>b.setAttribute('aria-pressed',String(i-1===selected)));
 }
 ['ทุกหมวด',...items.map((item,i)=>labels[i]||item.querySelector('summary')?.textContent||'Settings')].forEach((label,i)=>{
   const b=document.createElement('button');b.type='button';b.textContent=label;b.addEventListener('click',()=>choose(i-1));buttons.append(b);
 });
 (list||items[0]).before(ribbon);choose(0);
}
function boot(){
 if(!mount())return;
 mountDashboardGraphHelp();
 attachClient();poll();
 if(!checkTimer)checkTimer=setInterval(poll,1000);
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});
else boot();
})();

/* Fold browser-observed partial hours; keep ESP32 usage as the main report. */
(()=>{
 function foldObservedHours(){
  const panel=document.getElementById('scsOpenHoursPanel');
  if(!panel||document.getElementById('scsObservedHoursDetails'))return;
  const details=document.createElement('details');details.id='scsObservedHoursDetails';
  details.className='swg-details-panel';
  const summary=document.createElement('summary');
  summary.textContent='รายละเอียด · เวลาร่มกางที่นับเฉพาะตอนเปิดเว็บ (Partial)';
  details.append(summary);panel.before(details);details.append(panel);
 }
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',foldObservedHours,{once:true});
 else foldObservedHours();
})();

