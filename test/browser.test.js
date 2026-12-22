const {test}=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {readKeyStatsMetrics,clickFirstVisible}=require('../runner');
test('Windows Chromium reads redesigned metric cards and skips hidden controls',async()=>{
 const browser=await chromium.launch({headless:true});
 try {
 const page=await browser.newPage();
 await page.setContent('<button style="display:none">Settings</button><button onclick="this.textContent=\'Clicked\'">Settings</button><section><div><span>Total P&amp;L</span><b>−1,234.50 USD</b></div><div><span>Max drawdown</span><b>500 USD</b></div><div><span>Profit factor</span><b>0.75</b></div><div><span>Profitable trades</span><b>40% 4 / 10</b></div></section>');
 assert.equal(await clickFirstVisible(page,['button']),true);
 assert.equal(await page.getByText('Clicked').count(),1);
 const metrics=await readKeyStatsMetrics(page);
 assert.equal(metrics.netProfit,'-1,234.50');assert.equal(metrics.maxDrawdown,'500');assert.equal(metrics.totalTrades,'10');assert.equal(metrics.profitableTrades,'4');assert.equal(metrics.winRate,'40');assert.equal(metrics.profitFactor,'0.75');
 await page.getByText('40% 4 / 10').evaluate(el=>el.textContent='40%');
 assert.equal((await readKeyStatsMetrics(page)).totalTrades,null);
 } finally {await browser.close();}
});
