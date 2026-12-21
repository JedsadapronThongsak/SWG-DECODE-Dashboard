/* SCS RH25 · MQTT SD History Backfill Dashboard Add-on · 2026-12-21
 * Read-only observer: does not publish /cmd, /cfg/set, RF or Safety controls.
 * The source RH24 live charts, 360 car graphics and rotating wind fan remain unchanged.
 */
(()=>{
'use strict';
const PREFIX='scs-rh25-history-cache-v1:';
const MINUTE=60,DAY=86400, MAX_SPAN=7*DAY;
const id=x=>document.getElementById(x);
let attached=null,active=null,cache={},device='',requestedRange='24h',rawRequestCounter=0,loadedCache=false;
let rows=[],resultState='WAITING FOR RH25',lastProgressAt=0,checkTimer=0;
function safeStorageGet(k){try{return localStorage.getItem(k)}catch(_){return null}}
function safeStorageSet(k,v){try{localStorage.setItem(k,v)}catch(_){}}
const pretty=v=>Number.isFinite(v)?v.toFixed(1):'--';
const formatTS=sec=>new Date(sec*1000).toLocaleString('th-TH',{hour:'2-digit',minute:'2-digit',day:'2-digit',month:'2-digit',hour12:false});
function resetDevice(next){
 if(next===device)return;device=next;active=null;loadedCache=false;cache={};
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
 const last=cache[requestedRange];
 if(last?.rows&&Array.isArray(last.rows)){
   rows=last.rows.filter(validateRow);
   setState('CACHED · ข้อมูลที่เคยดึงไว้ (ยังไม่ใช่ Live)','cached');
 }else{
   rows=[];setState('WAITING FOR RH25 · รอเชื่อมต่อเพื่อดึงข้อมูลจาก SD','pending');
 }
 render();
}
function loadHistoryFromCacheAndRequest(){
 showCache();requestHistory();
}
function cacheResult(){
 if(!active)return;
 const key=active.range;
 cache[key]={rows:active.rows.slice(0,500),savedAt:Date.now(),bucket:active.bucket,start:active.start,end:active.end,status:active.status};
 safeStorageSet(PREFIX+device,JSON.stringify({version:1,series:cache}));
}
function requestHistory(){
 const range=getRange();
 if(range.error){setState(range.error,'error');return;}
 if(!attached?.connected||typeof base!=='string'||!base){setState('CLOUD OFFLINE · จะดึงย้อนหลังอัตโนมัติเมื่อเชื่อมต่อ MQTT','pending');return;}
 const currentDevice=id('device')?.value?.trim()||'';
 if(!currentDevice||base!=='umbrella/'+currentDevice){setState('Device ID/Topic ยังไม่พร้อม','error');return;}
 resetDevice(currentDevice);
 const reqId='h'+Date.now().toString(36)+(++rawRequestCounter).toString(36);
 active={id:reqId,range:requestedRange,start:range.start,end:range.end,bucket:range.bucket,rows:[],seq:0,status:'READING',at:Date.now()};
 rows=[];render();lastProgressAt=Date.now();
 setState('กำลังขอข้อมูลจริงจาก SD ใน ESP32 · '+Math.round((range.end-range.start)/3600)+'h','pending');
 const request={id:reqId,device:currentDevice,start:range.start,end:range.end,bucket_sec:range.bucket};
 attached.publish(base+'/history/request',JSON.stringify(request),{qos:0,retain:false},e=>{
   if(e&&active?.id===reqId)setState('ส่ง History Request ไม่สำเร็จ: '+e.message,'error');
 });
}
function onHistory(topic,payload){
 if(!active||topic!==base+'/history/response')return;
 let data;try{data=JSON.parse(payload.toString())}catch(_){return;}
 if(data?.v!==1||data.id!==active.id||data.bucket_sec!==active.bucket||!Array.isArray(data.rows)||!Number.isInteger(data.seq))return;
 if(data.seq!==active.seq)return; // do not count duplicate, out-of-order or stale chunks
 if(data.rows.length>10||!data.rows.every(validateRow))return;
 active.seq++;lastProgressAt=Date.now();
 for(const r of data.rows)if(r[0]>=active.start-active.bucket&&r[0]<active.end){
   const prior=active.rows[active.rows.length-1];
   if(!prior||prior[0]!==r[0])active.rows.push(r);
 }
 rows=active.rows.slice();render();
 if(data.done===true){
   active.status=String(data.status||'UNKNOWN');
   const status=active.status,part=Number(data.missing_days)||0;
   const details=rows.length+' ช่วงเวลา · ไฟล์ขาด '+part+' วัน';
   if(status==='COMPLETE')setState('SYNC COMPLETE · '+details,'success');
   else if(status==='PARTIAL_FILES')setState('PARTIAL HISTORY · '+details,'warning');
   else if(status==='NO_DATA')setState('ไม่มีข้อมูลจริงในช่วงเวลานี้ (NO DATA)','warning');
   else if(status==='SD_NOT_READY')setState('ESP32 ไม่พบ SD Card / SD NOT READY','error');
   else setState('History: '+status+' · '+details,'warning');
   if(status==='COMPLETE'||status==='PARTIAL_FILES')cacheResult();
   active=null;
 }else setState('อ่าน SD อยู่ · ได้รับ '+active.rows.length+' ช่วงเวลา · '+active.seq+' packet','pending');
}
function attachClient(){
 const c=typeof client!=='undefined'?client:null;
 if(!c||c===attached)return;
 attached=c;
 c.on('message',onHistory);
 c.on('connect',()=>setTimeout(()=>{if(attached===c)requestHistory();},1200));
 c.on('close',()=>{if(attached===c){active=null;setState('MQTT OFFLINE · ข้อมูลย้อนหลังล่าสุดอาจเป็น Cache','cached');}});
 if(c.connected)setTimeout(()=>{if(attached===c)requestHistory();},1000);
}
function line(ctx,values,start,end,y0,y1,color,width=2){
 let started=false,last=-1;
 ctx.strokeStyle=color;ctx.lineWidth=width;ctx.beginPath();
 const top=22,bottom=214,left=42,right=980-14;
 for(const r of values){
   const v=r[1],t=r[0];if(!Number.isFinite(v)||t<start||t>end){started=false;continue;}
   const x=left+(t-start)/(end-start)*(right-left);
   const y=bottom-(v-y0)/(y1-y0)*(bottom-top);
   if(!started|| (last>=0&&t-last>r[2]*1.55))ctx.moveTo(x,y);
   else ctx.lineTo(x,y);
   started=true;last=t;
 }
 ctx.stroke();
}
function paint(kind,canvas){
 if(!canvas)return;
 const dpr=Math.min(window.devicePixelRatio||1,2.5);const css=canvas.getBoundingClientRect();
 if(css.width<10||css.height<10)return;
 canvas.width=Math.round(css.width*dpr);canvas.height=Math.round(css.height*dpr);
 const ctx=canvas.getContext('2d');ctx.scale(canvas.width/980,canvas.height/270);
 const w=980,h=270,plotLeft=42,plotRight=966,top=22,bottom=215;
 ctx.fillStyle='#102d44';ctx.fillRect(0,0,w,h);
 ctx.strokeStyle='#2e5266';ctx.lineWidth=1;ctx.fillStyle='#9fc0d0';ctx.font='12px system-ui';
 const range=getRange();const from=range.error?(rows[0]?.[0]||0):range.start;
 const to=range.error?(rows.at(-1)?.[0]||from+3600):range.end;
 const valid=(kind==='wind'?rows.flatMap(r=>[r[1],r[2],r[3]]):rows.map(r=>r[4])).filter(Number.isFinite);
 if(!rows.length||!valid.length){ctx.fillStyle='#c8e2ec';ctx.font='17px system-ui';ctx.fillText('NO HISTORICAL DATA · รอข้อมูลจาก SD / RH25',plotLeft+50,115);return;}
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
 for(let tick=0;tick<=4;tick++){
   const t=from+dt*tick/4,x=px(t);ctx.fillStyle='#a5c3d1';
   ctx.fillText(formatTS(t),Math.max(45,Math.min(900,x-25)),248);
 }
 // Observed Reed endpoint state per bucket; mixed/unknown are explicitly distinct.
 for(const r of rows){
   if(r[0]<from||r[0]>to)continue;
   const width=Math.max(2,(r.bucket||0)||(dt>0?((r[0]+(range.bucket||60)-r[0])/dt)*(plotRight-plotLeft):5));
   ctx.fillStyle=r[5]===1?'#29b99e':r[5]===0?'#ab9cea':r[5]===2?'#e7c56b':'#687b91';
   ctx.fillRect(px(r[0]),220,Math.min(10,Math.max(2,width||4)),6);
 }
 const sets=kind==='wind'?[
   {i:1,c:'#67d6d4',w:2.3},{i:2,c:'#f4d36d',w:1.7},{i:3,c:'#fa947d',w:2}]:[{i:4,c:'#80dbdd',w:2.4}];
 for(const series of sets){
   ctx.strokeStyle=series.c;ctx.lineWidth=series.w;ctx.beginPath();let previous=null;
   for(const r of rows){
     const t=r[0],v=r[series.i];
     if(t<from||t>to||!Number.isFinite(v)){previous=null;continue;}
     const x=px(t),y=bottom-(v-minVal)/(maxVal-minVal)*(bottom-top);
     // An empty time bucket is a gap, NOT an interpolated observation.
     if(!previous||t-previous> (range.bucket||60)*1.6)ctx.moveTo(x,y);else ctx.lineTo(x,y);
     previous=t;
   }
   ctx.stroke();
 }
 ctx.font='11px system-ui';ctx.fillStyle='#a7cbdb';
 ctx.fillText(kind==='wind'?'■ Wind AVG   ■ Wind MAX   ■ Gust MAX   ▰ Reed position':'■ Temperature AVG   ▰ Reed position',55,14);
}
function render(){
 const r=getRange();
 const label=id('scsH25Summary');if(label){
   const last=rows.length?rows[rows.length-1]:null;
   const gap=rows.reduce((n,x,i)=>n+(i>0&&x[0]-rows[i-1][0]>(r.bucket||60)*1.6?1:0),0);
   label.textContent='จาก SD '+rows.length+' ช่วง · Gap '+gap+' ช่วง · Reed: OPEN=เขียว, CLOSED=ม่วง, เปลี่ยนระหว่างช่วง=เหลือง, UNKNOWN=เทา'+(last?' · ล่าสุด '+formatTS(last[0]):'');
 }
 paint('wind',id('scsH25Wind'));paint('temp',id('scsH25Temp'));
}
function mount(){
 if(id('scsH25Panel'))return true;
 const dest=id('scsv4-trends')?.querySelector('.scsv4-zone-body')||document.querySelector('section[data-page="overview"]');
 if(!dest)return false;
 const elem=document.createElement('div');elem.id='scsH25Panel';
 elem.innerHTML=`<div class="scsh25-title"><div><strong>History Sync · SD Backfill</strong><small>ข้อมูลจริงจาก ESP32 RH25 · ไม่ใช่การจำลอง / ไม่มีการส่งคำสั่ง RF</small></div><span class="scsh25-readonly">READ ONLY</span></div>
 <div class="scsh25-actions" id="scsH25Controls">
 <div class="scsh25-ranges"><button type="button" data-scs-range="1h">1H</button><button type="button" data-scs-range="6h">6H</button><button type="button" data-scs-range="24h" aria-pressed="true">24H</button><button type="button" data-scs-range="7d">7D</button><button type="button" data-scs-range="custom">Custom</button></div>
 <button id="scsH25Reload" type="button">↻ โหลดใหม่จาก SD</button></div>
 <div id="scsH25Custom" class="scsh25-custom" hidden><label>เริ่มต้น <input id="scsH25From" type="datetime-local"></label><label>สิ้นสุด <input id="scsH25To" type="datetime-local"></label><button id="scsH25Apply" type="button">แสดงผล</button></div>
 <div id="scsH25Status" class="scsh25-status" data-kind="pending">WAITING FOR RH25</div><div id="scsH25RangeText" class="scsh25-caption">ย้อนหลัง 24 ชั่วโมง</div>
 <div class="scsh25-charts"><div><strong>🌬️ Wind RPM / Gust · Historical</strong><canvas id="scsH25Wind" aria-label="Wind and gust history from actual SD records" role="img"></canvas></div><div><strong>🌡️ Temperature °C · Historical</strong><canvas id="scsH25Temp" aria-label="Temperature history from actual SD records" role="img"></canvas></div></div>
 <p id="scsH25Summary" class="scsh25-foot">ไม่มีข้อมูลจนกว่าจะได้รับข้อมูลจริงจาก SD</p><p class="scsh25-foot">ข้อมูลสรุปแต่ละช่วง: Wind AVG/MAX, Gust MAX, Temp AVG และ Reed สถานะจริง · ค่าที่ขาดแสดงเป็น Gap · กราฟ Live และ Thresholds เดิมอยู่ด้านล่างครบ</p>`;
 dest.prepend(elem);
 for(const b of elem.querySelectorAll('[data-scs-range]'))b.addEventListener('click',()=>{requestedRange=b.dataset.scsRange;setLabel(requestedRange);if(requestedRange!=='custom')loadHistoryFromCacheAndRequest();});
 id('scsH25Reload').addEventListener('click',requestHistory);
 id('scsH25Apply').addEventListener('click',loadHistoryFromCacheAndRequest);
 const now=new Date();
 const localVal=d=>{const offset=d.getTimezoneOffset()*60000;return new Date(d-offset).toISOString().slice(0,16)};
 id('scsH25To').value=localVal(now);id('scsH25From').value=localVal(new Date(now.getTime()-DAY*1000));
 window.addEventListener('resize',render,{passive:true});
 resetDevice(id('device')?.value?.trim()||'unknown');setLabel(requestedRange);showCache();render();return true;
}
function boot(){
 if(!mount())return;
 attachClient();
 if(!checkTimer)checkTimer=setInterval(()=>{
   const newDevice=id('device')?.value?.trim()||'';
   if(newDevice&&newDevice!==device){resetDevice(newDevice);showCache();}
   attachClient();
   if(active&&Date.now()-lastProgressAt>240000){setState('History timeout · ยังไม่มีข้อมูลครบ (SD / MQTT หลุดหรืออ่านช้า)','warning');active=null;}
 },1500);
}
if(document.readyState==='complete')setTimeout(boot,850);
else window.addEventListener('load',()=>setTimeout(boot,850),{once:true});
})();