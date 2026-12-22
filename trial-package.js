const fs=require("fs"),path=require("path");

const metricsTab = '[role="tab"][id="Strategy report"]:visible, [role="tab"]:has([title="Metrics"]):visible, [role="tab"]:text-is("Metrics"):visible';
const tradesTab = '[role="tab"][id="List of Trades"]:visible, [role="tab"]:has([title="Trades"]):visible, [role="tab"]:text-is("Trades"):visible';

async function selectReportTab(page, selector) {
  const tab = page.locator(selector).first();
  await tab.waitFor({timeout: 5000});
  if (await tab.getAttribute("aria-selected") === "true") return;
  const profileTip = page.locator('#overlap-manager-root [class*="container-"]')
    .filter({has: page.getByText(/settings, quick search, and fullscreen mode have moved/i)})
    .getByRole("button", {name: "Got it", exact: true}).first();
  if (await profileTip.isVisible()) await profileTip.click({timeout: 2000}).catch(() => {});
  try {
    await tab.click({timeout: 2000});
  } catch (error) {
    if (error.name !== "TimeoutError") throw error;
    await tab.press("Enter", {timeout: 5000});
  }
  await page.locator(selector).and(page.locator('[aria-selected="true"]')).first().waitFor({timeout: 5000});
}

async function captureTrial(page,dir,n,preset,metrics){
 const dest=path.join(dir,"Tests","Test_"+String(n).padStart(5,"0"));
 fs.mkdirSync(path.dirname(dest),{recursive:true});
 const stage=fs.mkdtempSync(dest+".pending-"),warnings=[];
 if(preset.parameters.some(p=>p.verified===false))warnings.push("Some settings could not be read back from TradingView. Their values are blank.");
 const put=(name,data)=>fs.writeFileSync(path.join(stage,name),JSON.stringify(data,null,2));
 put("parameters.json",preset);
 try{
 const chart=page.locator('[class*="chartPanel-"]:visible').filter({has:page.getByText("Cumulative PnL",{exact:true})}).first();
 await chart.screenshot({path:path.join(stage,"equity_curve.png"),timeout:4000});
 }catch{warnings.push("Equity curve unavailable")}
 try{
 const legacySummary = await page.locator('[data-qa-id="strategy-report-summary"]:visible').allInnerTexts();
 const summary = legacySummary.length ? legacySummary : await page.locator('div[class*="containerCell-"]:visible').allInnerTexts();
 put("report.json", summary);
 await selectReportTab(page, tradesTab);
 const tradeGrid = page.locator('[role="table"]:visible, [role="grid"]:visible')
   .filter({has: page.getByRole("columnheader", {name: "Trade number", exact: true})});
 const table=tradeGrid.or(page.locator(".ka-table-wrapper:visible")).last();
 await table.waitFor({timeout:5000});
 const trades = await table.evaluate(async el => {
   const scrolls = node => node.clientHeight > 0 && node.scrollHeight > node.clientHeight &&
     /auto|scroll/.test(getComputedStyle(node).overflowY);
   let scroller = [el, ...el.querySelectorAll("div")].find(scrolls);
   for (let parent = el.parentElement; !scroller && parent && parent !== document.body; parent = parent.parentElement) {
     if (scrolls(parent)) scroller = parent;
   }
   const rows = new Map();
   if (scroller) scroller.scrollTop = 0;
   const deadline = Date.now() + 60000;
   do {
     await new Promise(resolve => setTimeout(resolve, 80));
     for (const row of el.querySelectorAll('tbody tr, [role="row"]')) {
       const cells = Array.from(row.querySelectorAll('td, [role="cell"], [role="gridcell"]'), cell => cell.innerText.trim());
       if (/^\d/.test(cells[0] || "")) rows.set(cells[0], cells);
     }
     if (!scroller || scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1) break;
     const previous = scroller.scrollTop;
     scroller.scrollTop += Math.max(1, Math.floor(scroller.clientHeight * 0.8));
     if (scroller.scrollTop === previous) break;
   } while (Date.now() < deadline);
   const headers = Array.from(el.querySelectorAll('thead th, [role="columnheader"]'), cell => cell.innerText.trim());
   return {headers, rows: [...rows.values()]};
 });
 put("trades.json",trades);
 const col=trades.headers.findIndex(h=>/^(net|total) (pnl|p&l)$/i.test(h));
 const pnl = trades.rows.map(row => {
   const amount = String(row[col]).split("\n")[0].trim().replace(/[\s,]/g, "").replace("−", "-");
   const match = amount.match(/^([+-]?\d+(?:\.\d+)?)(?:[A-Z]{3})?$/);
   return match ? Number(match[1]) : NaN;
 });
 if(col>=0 && pnl.length===Number(metrics.totalTrades) && pnl.every(Number.isFinite)){
   const wins=pnl.filter(v=>v>0), losses=pnl.filter(v=>v<0);
   const sum=values=>values.reduce((a,b)=>a+b,0);
   metrics.fromTradeList={winningTrades:wins.length,losingTrades:losses.length,breakEvenTrades:pnl.length-wins.length-losses.length,
     grossProfit:sum(wins),grossLoss:sum(losses),averageWin:wins.length?sum(wins)/wins.length:null,
     averageLoss:losses.length?sum(losses)/losses.length:null,averageTrade:pnl.length?sum(pnl)/pnl.length:null};
 }
 const quote=v=>'"'+String(v).replaceAll('"','""')+'"';
 fs.writeFileSync(path.join(stage,"trades.csv"),[trades.headers,...trades.rows].map(r=>r.map(quote).join(",")).join("\n"));
 if(trades.rows.length!==Number(metrics.totalTrades))warnings.push("Trade count mismatch: "+trades.rows.length+"/"+metrics.totalTrades);
 }catch(e){warnings.push("Trade list unavailable: "+e.message)}
 finally{
   try { await selectReportTab(page, metricsTab); }
   catch (error) { warnings.push("Could not restore Metrics tab: " + error.message); }
 }
 put("metrics.json",{metrics,warnings,status:warnings.length?"partial":"complete",capturedAt:new Date().toISOString()});
 if(fs.existsSync(dest))fs.renameSync(dest,dest+".uncommitted-"+Date.now());
 fs.renameSync(stage,dest);
 const {DatabaseSync}=require("node:sqlite"),db=new DatabaseSync(path.join(dir,"results.db"));
 try{
   db.exec("CREATE TABLE IF NOT EXISTS trials(id INTEGER PRIMARY KEY, symbol TEXT, timeframe TEXT, period TEXT, parameters TEXT, metrics TEXT, warnings TEXT)");
   db.prepare("INSERT OR REPLACE INTO trials VALUES(?,?,?,?,?,?,?)").run(n,preset.symbol??null,preset.timeframe??null,preset.dateRange??null,JSON.stringify(preset.parameters),JSON.stringify(metrics),JSON.stringify(warnings));
 }finally{db.close()}
 return warnings;
}
module.exports={captureTrial, metricsTab, selectReportTab};
