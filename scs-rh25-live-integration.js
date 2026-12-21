/* SCS Cloud RH25 - firmware truth + real Repeated Gust telemetry.
   DISPLAY ONLY: never send RF or /cmd. Cloud write needs confirmed RH25.1 cfg/state. */
(()=>{
'use strict';
function boot(){
 if(document.getElementById('scsLiveFirmwareBadge'))return;
 const page=document.querySelector('main section[data-page="overview"]');
 const settings=document.getElementById('scs-rg-cloud-panel');
 const save=document.getElementById('save_repeated_gust');
 if(!page)return;
 const css=document.createElement('style');css.id='scs-rh25-live-integration-css';
 css.textContent=`
 #scsLiveFirmwareBadge{padding:10px 13px;margin:9px 0 12px;background:#f2f8fe;border:1px solid #c6deed;border-radius:13px;display:flex;gap:9px 18px;flex-wrap:wrap;align-items:center;color:#193e59;font:750 12px/1.5 system-ui,sans-serif;box-shadow:0 3px 12px #265b7c0c}
 #scsLiveFirmwareBadge .scs-device-tag{background:#1f789b;color:#fff;border-radius:15px;padding:5px 10px;font-weight:850}
 #scsLiveFirmwareBadge .scs-fw-state{overflow-wrap:anywhere;font-weight:700}
 #scsLiveFirmwareBadge[data-state="offline"] .scs-device-tag{background:#64748b}
 #scsLiveFirmwareBadge[data-state="stale"] .scs-device-tag{background:#9a6518}
 #scsRgCloudReadout{margin:9px 0 12px;padding:11px 12px;border:1px solid #c6ddeb;background:#eef7fb;color:#204a65;border-radius:12px;font:650 12px/1.65 system-ui,sans-serif}
 #scsRgCloudReadout strong{font-size:13px;color:#155679}
 #scsRgCloudReadout .scs-rg-values{display:flex;gap:6px 13px;flex-wrap:wrap;margin:5px 0}
 #scsRgCloudReadout .scs-rg-values span{border:1px solid #c1d9e6;border-radius:8px;padding:3px 7px;background:#fff;white-space:normal}
 #scsRgCloudReadout .scs-rg-mode{display:block;margin-top:5px;color:#3a6177}
 #scs-rg-cloud-panel #save_repeated_gust:disabled{opacity:.48!important;cursor:not-allowed!important;filter:grayscale(.65)}
 `;
 document.head.append(css);
 const badge=document.createElement('div');badge.id='scsLiveFirmwareBadge';badge.dataset.state='offline';badge.setAttribute('role','status');badge.setAttribute('aria-live','polite');
 const brand=document.createElement('span');brand.className='scs-device-tag';brand.textContent='SCS · RH25 Dashboard';
 const firmware=document.createElement('span');firmware.className='scs-fw-state';firmware.textContent='ESP32 Firmware: WAITING FOR LIVE MQTT';
 const connection=document.createElement('span');connection.textContent='MQTT: OFFLINE';
 badge.append(brand,firmware,connection);page.prepend(badge);
 const readout=document.createElement('div');readout.id='scsRgCloudReadout';readout.setAttribute('role','status');readout.setAttribute('aria-live','polite');
 if(settings){
   const top=document.createElement('strong');top.textContent='🌬️ Repeated Gust · Live Parameters (ESP32)';
   const values=document.createElement('div');values.className='scs-rg-values';values.textContent='รอข้อมูล Repeated Gust จาก ESP32';
   const mode=document.createElement('span');mode.className='scs-rg-mode';mode.textContent='RH25: Monitor Only · เปลี่ยนค่าผ่าน Local AP เท่านั้น';
   const link=document.createElement('a');link.href='http://192.168.4.1/safety#repeated-gust-monitor';link.target='_blank';link.rel='noopener noreferrer';link.textContent='เปิด Local AP Settings';
   readout.append(top,values,mode,link);
   settings.querySelector('summary')?.after(readout);
 }
 const readoutValues=readout.querySelector('.scs-rg-values');
 const readoutMode=readout.querySelector('.scs-rg-mode');
 function nowData(){
   try{return {connected:!!client?.connected&&!!subscriptionOK,fresh:!!lastRx&&Date.now()-lastRx<20000,t:telemetry||null,device:document.getElementById('device')?.value?.trim()||''}}
   catch(_){return {connected:false,fresh:false,t:null,device:''}}
 }
 let configSupported=false,lastDevice='',lastFirmware='',lastText='',lastStatus='';
 const parseAtomic=x=>{
   if(typeof x!=='string'||!/^[01],\d{2,3},\d{1,2},\d{1,2},\d{1,2}$/.test(x))return false;
   const a=x.split(',').map(Number);
   return a[1]>=30&&a[1]<=180&&a[2]>=1&&a[2]<=10&&a[3]>=2&&a[3]<=10&&a[4]>=3&&a[4]<=60&&a[2]*a[3]<=a[1]&&a[4]<=a[1];
 };
 const update=()=>{
   const d=nowData(),live=d.connected&&d.fresh;
   if(d.device!==lastDevice){configSupported=false;lastDevice=d.device}
   if(!live){configSupported=false;badge.dataset.state=d.connected?'stale':'offline'}
   else badge.dataset.state='live';
   const fw=live&&typeof d.t?.firmware_version==='string'?d.t.firmware_version:null;
   const fwlabel=fw||'WAITING FOR FRESH FIRMWARE TELEMETRY';
   if(lastFirmware!==fwlabel){firmware.textContent='ESP32 Firmware: '+fwlabel;lastFirmware=fwlabel}
   const connlabel='MQTT: '+(live?'LIVE':d.connected?'CONNECTED · TELEMETRY STALE':'OFFLINE');
   if(connection.textContent!==connlabel)connection.textContent=connlabel;
   if(save){save.disabled=!(live&&configSupported);save.title=save.disabled?'RH25: Cloud Save ยังไม่รองรับ · ต้องได้รับ repeated_gust.settings จาก RH25.1':'รองรับการบันทึกผ่าน MQTT cfg/set เมื่อ ESP32 ยืนยัน'}
   const rgFields=['on','window','min','bursts','accum'].map(k=>document.getElementById('scsRg_'+k));
   for(const f of rgFields)if(f)f.disabled=!(live&&configSupported);
   // RH25 still publishes a read-only snapshot of the five monitor parameters.
   // Do not pretend that MQTT /cfg/set is supported until an actual RH25.1 cfg/state is received.
   if(live&&!configSupported&&d.t&&rgFields.every(Boolean) && d.t.rg_window_s!==undefined){
      const [on,windowSec,minBurst,burstCount,accum]=rgFields;
      on.checked=d.t.rg_enabled===true;
      windowSec.value=d.t.rg_window_s??'';
      minBurst.value=d.t.rg_min_burst_s??'';
      burstCount.value=d.t.rg_burst_limit??'';
      accum.value=d.t.rg_accum_limit_s??'';
   }
   if(readoutValues){
     const t=live?d.t:null;
     const available=t&&t.rg_enabled!==undefined&&t.rg_window_s!==undefined;
     const textVal=available
      ?['Enabled '+(t.rg_enabled?'ON':'OFF'),'Window '+t.rg_window_s+' s','Min Burst '+(t.rg_min_burst_s??'--')+' s','Bursts '+(t.rg_bursts??'--')+'/'+(t.rg_burst_limit??'--'),'Above '+(t.rg_above_s??'--')+'/'+(t.rg_accum_limit_s??'--')+' s','MATCH '+(t.rg_match?'YES':'NO'),'Sensor '+(t.rg_input_valid?'VALID':'NO DATA')].join(' · ')
      :(live?'NO RG MQTT FIELDS · Optional payload may be skipped when MQTT packet is full':'รอข้อมูล Repeated Gust จาก ESP32');
     if(textVal!==lastText){readoutValues.textContent=textVal;lastText=textVal}
     const statusVal=live&&configSupported?'ESP32 ยืนยัน Repeated Gust Cloud Config (RH25.1) · กดอ่านค่าและบันทึกได้เมื่อ Cloud Settings ได้รับอนุญาต':'RH25: Monitor Only · ปรับค่าที่ Local AP; Cloud Save เปิดใช้ได้เมื่อ ESP32 รองรับ RH25.1 และตอบ cfg/state';
     if(statusVal!==lastStatus){readoutMode.textContent=statusVal;lastStatus=statusVal}
   }
 };
 document.addEventListener('scs-cloud-rg-state',e=>{
   const v=e.detail||{};
   if(parseAtomic(v.settings)&&nowData().connected&&nowData().fresh)configSupported=true;
   else if(!parseAtomic(v.settings))configSupported=false;
   update();
 });
 save?.addEventListener('click',e=>{
   if(!configSupported||!nowData().connected||!nowData().fresh){
     e.preventDefault();e.stopImmediatePropagation();
     alert('RH25 ยังไม่รองรับ Cloud Save สำหรับ Repeated Gust; โปรดใช้ Local AP หรือ RH25.1');update();
   }
 },true);
 // Keep all original RF safety warnings in the footer; replace only the obsolete version text.
 const foot=document.querySelector('footer');
 if(foot&&/SWG-DECODE Cloud HMI v2\.9\.16/.test(foot.textContent)){
   foot.textContent=foot.textContent.replace(/SWG-DECODE Cloud HMI v2\.9\.16 RF08-DIAG18 T009 · Firmware V0\.7\.19-RF08-DIAG18-T009 \(requires flash\)/,'SCS Cloud Dashboard RH25 · ESP32 Firmware = Live MQTT badge above');
 }
 window.addEventListener('swg-broker-connection-state',update);
 setInterval(update,1500);update();
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
})();