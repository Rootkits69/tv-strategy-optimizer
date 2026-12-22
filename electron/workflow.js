const field = id => document.getElementById(id);
const presetStore = "strategy-optimizer.presets.v1";
let presets = JSON.parse(localStorage.getItem(presetStore) || "[]");
let fixedValues = {}, extractionInfo=null;
function restoreConditions(w){if(w){fixedValues=w.fixedValues||{};field("intervals").value=w.intervals||"";field("periods").value=w.periods||"30"}}
function workflowOptions() {
  const list = id => [...new Set(field(id).value.split(",").map(x => x.trim()).filter(Boolean))];
  const intervals = list("intervals"), periods = list("periods");
  if (intervals.some(x => !/^(30s|[1-9]\d{0,3})$/.test(x))) throw Error("Enter intervals in minutes or 30s.");
  if (!periods.length || periods.some(x => !["7","30","90","365"].includes(x))) throw Error("Choose periods from 7, 30, 90 and 365 days.");
  return {intervals: intervals.length ? intervals : ["current"], periods, fixedValues};
}
function snapshot() {
  if (!templateRows.length) throw Error("Extract parameters first.");
  const search = collectUiState().paramState;
  return {schemaVersion:1, name:field("presetName").value.trim() || "Strategy parameters", createdAt:new Date().toISOString(),
    strategy:extractionInfo?.strategy??null,symbol:extractionInfo?.symbol??null,timeframe:extractionInfo?.timeframe??null,extractedAt:extractionInfo?.extractedAt??null,
    chart:chartUrlInput.value, conditions:workflowOptions(), parameters:templateRows.map(row => ({
      group:extractionInfo?.parameters.find(p=>p.parameter===row.parameter)?.group??null,
      bounds:{min:extractionInfo?.parameters.find(p=>p.parameter===row.parameter)?.min??null,max:extractionInfo?.parameters.find(p=>p.parameter===row.parameter)?.max??null},
      id:row.parameter,label:row.label,type:row.type,occurrence:row.occurrence,value:fixedValues[row.parameter] ?? row.defaultValue,
      options:parseOptionList(row.options),search:search[row.parameter]
    }))};
}
function loadPreset(doc) {
  if (doc?.schemaVersion !== 1 || !Array.isArray(doc.parameters)) throw Error("Expected a schemaVersion 1 parameter file.");
  if(!templateRows.length)throw Error("Extract the destination chart before importing.");
  if(!doc.conditions || !Array.isArray(doc.conditions.intervals)||!doc.conditions.intervals.length||doc.conditions.intervals.some(v=>! /^(current|30s|[1-9]\d{0,3})$/.test(v))||!Array.isArray(doc.conditions.periods)||!doc.conditions.periods.length||doc.conditions.periods.some(v=>!["7","30","90","365"].includes(String(v))))throw Error("Invalid intervals or testing periods.");
  const next = collectUiState().paramState, fixed = {...fixedValues}, changes=[], skipped=[], seen=new Set();
  for (const p of doc.parameters) {
    if (seen.has(p.id)) throw Error("Duplicate parameter: "+p.id);
    seen.add(p.id);
    const row=templateRows.find(r=>r.parameter===p.id && r.label===p.label && r.type===p.type);
    if (!row || p.verified===false) {skipped.push(p.label || p.id);continue;}
    const s=p.search, options=row.type==="checkbox"?["false","true"]:parseOptionList(row.options);
    if (!s || typeof s.enabled!=="boolean" || typeof p.value==="object" || p.value==null) throw Error("Invalid value or optimization status for "+p.label);
    if(row.type==="numeric"){
      const values=s.mode==="list"?String(s.list).split("|"):s.mode==="range"?[s.start,s.end,s.step]:[s.single];
      if(!["single","list","range"].includes(s.mode)||[p.value,...values].some(v=>String(v).trim()===""||!Number.isFinite(Number(v))) || s.mode==="range" && (+s.step<=0 || +s.end<+s.start)) throw Error("Invalid numerical search for "+p.label);
    }
    const bounds=extractionInfo?.parameters.find(r=>r.parameter===p.id);
    if (row.type==="numeric" && bounds) {
      const vals=[p.value,...(s.mode==="range"?[s.start,s.end]:s.mode==="list"?String(s.list).split("|"):[s.single])];
      if(vals.some(v=>(bounds.min!=null && bounds.min!=="" && +v<+bounds.min)||(bounds.max!=null && bounds.max!=="" && +v>+bounds.max)))throw Error("Outside chart bounds: "+p.label);
    }
    if(options.length && (!options.includes(String(p.value)) || !Array.isArray(s.selectedOptions) || s.selectedOptions.some(x=>!options.includes(x)))) throw Error("Unsupported option for "+p.label);
    if(JSON.stringify(next[p.id])!==JSON.stringify(s)||String(p.value)!==String(fixed[p.id]??row.defaultValue)) changes.push(p.label+" → "+p.value+" "+JSON.stringify(s));
    next[p.id]=s;fixed[p.id]=String(p.value);
  }
  const absent=templateRows.filter(r=>!seen.has(r.parameter)).map(r=>r.label);
  if(!seen.size||doc.parameters.every(p=>!templateRows.some(r=>r.parameter===p.id&&r.label===p.label&&r.type===p.type)))throw Error("No matching parameters on this chart.");
  if(!window.confirm(["Apply matching settings?",...changes,"Unmatched in file: "+skipped.join(", "),"Preserved on chart: "+absent.join(", ")].join("\n"))) return false;
  uiState.paramState=next; fixedValues=fixed;
  field("intervals").value=(doc.conditions?.intervals||[]).filter(x=>x!=="current").join(", ");
  field("periods").value=(doc.conditions?.periods||["30"]).join(", ");
  field("presetName").value=doc.name; renderParamList(); scheduleUiStateSave(); return true;
}
function menu(selected) {
  for(const id of ["presetChoice","compareChoice"]){
    field(id).replaceChildren(new Option("Choose preset…",""),...presets.map(p=>new Option((p.favorite?"★ ":"")+p.name,p.key)));
    field(id).value=selected||"";
  }
}
function save(doc) {
  const existing=presets.find(p=>p.name===doc.name);
  if(existing && !window.confirm("Replace "+doc.name+"?"))return;
  if(existing){const {history,...revision}=existing;doc.history=[...(history||[]),revision].slice(-10)}
  doc.key=existing?.key||crypto.randomUUID();presets=presets.filter(p=>p.key!==doc.key).concat(doc);
  localStorage.setItem(presetStore,JSON.stringify(presets));menu(doc.key);
}
const chosen=()=>presets.find(p=>p.key===field("presetChoice").value);
function action(id,fn){field(id).addEventListener("click",async()=>{try{await fn()}catch(e){window.alert(e.message)}})}
action("savePreset",()=>save(snapshot()));
action("exportPreset",()=>{const doc=snapshot(),link=document.createElement("a");link.href=URL.createObjectURL(new Blob([JSON.stringify(doc,null,2)],{type:"application/json"}));link.download=doc.name+".json";link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000)});
action("importPreset",()=>field("presetFile").click());
field("presetFile").onchange=async e=>{try{loadPreset(JSON.parse(await e.target.files[0].text()))}catch(err){window.alert(err.message)}finally{e.target.value=""}};
field("presetChoice").onchange=()=>{try{if(chosen())loadPreset(chosen())}catch(e){window.alert(e.message)}};
action("managePresets",()=>{const p=chosen();if(!p)throw Error("Choose a saved preset first.");field("presetNotes").value=p.notes||"";field("presetTags").value=p.tags||"";field("presetFavorite").checked=!!p.favorite;field("presetDialog").showModal()});
action("updatePreset",()=>{Object.assign(chosen(),{name:field("presetName").value.trim()||chosen().name,notes:field("presetNotes").value,tags:field("presetTags").value,favorite:field("presetFavorite").checked});localStorage.setItem(presetStore,JSON.stringify(presets));menu(chosen().key);field("presetDialog").close()});
action("duplicatePreset",()=>save({...chosen(),name:chosen().name+" copy"}));
action("deletePreset",()=>{if(window.confirm("Delete "+chosen().name+"?")){presets=presets.filter(p=>p!==chosen());localStorage.setItem(presetStore,JSON.stringify(presets));menu();field("presetDialog").close()}});
action("runPreset",()=>{if(loadPreset(chosen())){field("presetDialog").close();startBtn.click()}});
action("comparePreset",()=>{const other=presets.find(p=>p.key===field("compareChoice").value);if(!other)return;field("presetDifferences").textContent=chosen().parameters.filter(p=>JSON.stringify(p)!==JSON.stringify(other.parameters.find(q=>q.id===p.id))).map(p=>p.label).join("\n")||"Identical parameters"});
let listedResults=[];
field("minProfit").oninput=()=>renderStrategyViewer();
field("contextFilter").oninput=()=>{
 const q=field("contextFilter").value.toLowerCase(),select=field("viewerFileSelect");
 const files=listedResults.filter(f=>[f.name,f.context].join(" ").toLowerCase().includes(q));
 select.replaceChildren(...files.map(f=>new Option(f.name,f.name)));refreshStrategyViewer();
};
let comparison=null;
async function showTrial(name,n){
 const d=await window.optimizerApp.trialFiles(name,n),body=field("trialBody");body.replaceChildren();
 const add=(tag,text)=>{const el=document.createElement(tag);el.textContent=text??"";body.append(el);return el};
 const legacyRow=viewerData.rows.find(r=>r.testNumber===n);
 if(!d.available){d.preset={strategy:viewerData.strategy,symbol:viewerData.symbol,timeframe:viewerData.timeframe,dateRange:viewerData["Testing period"]};d.metrics={warnings:[d.message],metrics:legacyRow?.metrics||{},fromTradeList:{}};d.report=[];d.trades={headers:[],rows:[]};d.annotation={};}
 add("h2","Trial "+n);add("p",[d.preset.strategy,d.preset.symbol,d.preset.timeframe,d.preset.dateRange].filter(Boolean).join(" · "));
 if(!d.available){const notice=add("p",d.message);notice.className="viewer-legacy-note";}
 add("pre",(d.metrics.warnings||[]).join("\n"));
 if(d.image){const img=add("img");img.src=d.image;img.alt="Captured strategy equity curve"}
 const table=add("table"),col=d.trades.headers.findIndex(x=>/cumulative.*pnl/i.test(x));
 if(col>=0){const series=d.trades.rows.slice().sort((a,b)=>parseInt(a[0])-parseInt(b[0])).map(r=>Number(String(r[col]).split("\n")[0].replaceAll(",","").replace("−","-")));if(series.length && series.every(Number.isFinite)){
 const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");svg.setAttribute("viewBox","0 0 600 120");svg.style.width="100%";svg.setAttribute("aria-label","Cumulative P&L by trade");
 const lo=series.reduce((a,b)=>Math.min(a,b)),hi=series.reduce((a,b)=>Math.max(a,b));
 const points=series.map((v,i)=>[i*600/Math.max(1,series.length-1),114-(v-lo)*108/(hi-lo||1)]);
 const line=document.createElementNS(svg.namespaceURI,"polyline");line.setAttribute("points",points.map(p=>p.join(",")).join(" "));line.setAttribute("stroke","#54d8b4");line.setAttribute("fill","none");svg.append(line);body.append(svg);
 const cursor=document.createElementNS(svg.namespaceURI,"circle");cursor.setAttribute("r","4");cursor.setAttribute("fill","#fff");svg.append(cursor);
 const slider=add("input");slider.type="range";slider.min=0;slider.max=series.length-1;const value=add("output");slider.oninput=()=>{value.textContent="Trade "+(+slider.value+1)+" · cumulative P&L "+series[slider.value];cursor.setAttribute("cx",points[slider.value][0]);cursor.setAttribute("cy",points[slider.value][1])};slider.oninput();
 }}
 for(const cells of [d.trades.headers,...d.trades.rows]){const tr=table.insertRow();for(const v of cells)tr.insertCell().textContent=v}
 if(!d.available){const settingTable=add("div");settingTable.className="viewer-settings-grid";for(const setting of legacyRow?.settings||[]){const item=document.createElement("div");item.className="viewer-setting";const label=document.createElement("span");label.textContent=setting.name;const value=document.createElement("strong");value.textContent=setting.value;item.append(label,value);settingTable.append(item)}}
 if(d.available){add("pre",JSON.stringify(d.metrics.metrics.fromTradeList||{},null,2));add("pre",d.report.join("\n"));const note=add("textarea");note.placeholder="Notes, tags and labels";note.value=d.annotation.notes||"";
 add("button","Save annotation").className="btn btn-secondary";body.lastChild.onclick=()=>window.optimizerApp.annotate(name,n,{notes:note.value});}
 if(comparison){const t=add("table");for(const [key,v] of Object.entries(d.metrics.metrics)){const tr=t.insertRow();for(const val of [key,comparison.label+": "+comparison.metrics[key],"This trial: "+v])tr.insertCell().textContent=val}}
 add("button","Pin for comparison").onclick=()=>{comparison={label:name+" #"+n,metrics:d.metrics.metrics};field("trialDialog").close()};
 add("button","Run again with these settings").onclick=async()=>{try{const preset=await window.optimizerApp.trialPreset(name,n);if(loadPreset(preset)){field("trialDialog").close();startBtn.click()}}catch(e){showWorkflowNotice(e.message,"error")}};
 field("trialDialog").showModal();
}
function showWorkflowNotice(message,type="success"){
 const stack=field("toastStack"),item=document.createElement("div");item.className="toast"+(type==="error"?" error":"");item.textContent=message;stack.append(item);setTimeout(()=>item.remove(),6000);
}
menu();
document.addEventListener("click",async event=>{
 const b=event.target.closest("button");if(!b)return;
 try {
 if(b.dataset.resumeResult){await window.optimizerApp.resumeResult(b.dataset.resumeResult);setActiveSection("runs")}
 if(b.dataset.exportResult)await window.optimizerApp.exportResult(b.dataset.exportResult);
 if(b.dataset.trialAction){
 const row=viewerData.rows.find(r=>r.rank===Number(b.dataset.rank));
 if(b.dataset.trialAction==="copy")await navigator.clipboard.writeText(row.settings.map(p=>p.name+" = "+p.value).join("\n"));
 if(b.dataset.trialAction==="apply"){const result=await window.optimizerApp.applyTrial(viewerFileSelect.value,row.testNumber);if(!result.ok)showWorkflowNotice(result.message,"error")}
 if(b.dataset.trialAction==="details")await showTrial(viewerFileSelect.value,row.testNumber);
 if(b.dataset.trialAction==="preset"){
 const doc=await window.optimizerApp.trialPreset(viewerFileSelect.value,row.testNumber);save(doc);
 }}
 }catch(e){showWorkflowNotice(e.message,"error")}
});
