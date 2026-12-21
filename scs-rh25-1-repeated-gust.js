(()=>{
'use strict';
const run=()=>{
 const root=document.getElementById('cfg_repeated_gust');
 if(!root||root.dataset.scsRgReady)return;root.dataset.scsRgReady='1';
 const original=root.querySelector('[data-config-key="settings"]');if(!original)return;
 original.closest('label').hidden=true;
 const grid=document.createElement('div');grid.className='scs-rg-cloud-grid';
 const items=[['on','Enable Repeated Gust · MONITOR ONLY',null,null],['window','Rolling Window (seconds)',30,180],['min','Minimum Burst Duration (seconds)',1,10],['bursts','Burst Count',2,10],['accum','Accumulated Above Warning (seconds)',3,60]];
 const fields={};
 for(const [key,labelText,min,max] of items){
   const label=document.createElement('label');label.className='cloud-config-field';
   const cap=document.createElement('span');cap.textContent=labelText;label.append(cap);
   const input=document.createElement('input');input.type=min===null?'checkbox':'number';input.id='scsRg_'+key;
   if(min!==null){input.min=min;input.max=max;input.step='1'}
   label.append(input);grid.append(label);fields[key]=input;
 }
 const status=document.createElement('p');status.id='scsRgCloudStatus';status.className='mini';status.setAttribute('role','status');status.textContent='อ่านค่าจาก ESP32 ก่อนตั้งค่า';
 root.after(grid,status);
 let dirty=false;for(const n of Object.values(fields))n.addEventListener('input',()=>dirty=true);
 const update=raw=>{
   if(dirty)return;const values=String(raw||'').split(',').map(Number);
   if(values.length!==5||values.some(x=>!Number.isInteger(x)))return;
   fields.on.checked=values[0]===1;
   fields.window.value=String(values[1]);fields.min.value=String(values[2]);
   fields.bursts.value=String(values[3]);fields.accum.value=String(values[4]);
 };
 document.addEventListener('scs-cloud-rg-state',e=>{
   dirty=false;update(e.detail.settings);
   status.textContent='อ่านค่า Repeated Gust จาก ESP32 แล้ว · MONITOR ONLY';
 });
 document.getElementById('save_repeated_gust')?.addEventListener('click',e=>{
   const num=(k)=>Number(fields[k].value),w=num('window'),m=num('min'),b=num('bursts'),a=num('accum');
   if(['window','min','bursts','accum'].some(k=>fields[k].value===''||!fields[k].checkValidity())||
      ![w,m,b,a].every(Number.isInteger)||m*b>w||a>w){
     e.preventDefault();e.stopImmediatePropagation();status.textContent='INVALID: ตรวจช่วงค่า, Min Burst × Count ≤ Window และ Accumulated ≤ Window';return;
   }
   original.value=[fields.on.checked?1:0,w,m,b,a].join(',');
   status.textContent='ส่งคำขอผ่าน MQTT · รอ ESP32 ACK';
 },true);
 document.getElementById('discard_repeated_gust')?.addEventListener('click',()=>{dirty=false;update(original.value);status.textContent='คืนค่าที่อ่านจาก ESP32'});
};
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',run,{once:true});else run();
})();