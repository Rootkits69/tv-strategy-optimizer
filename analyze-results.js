const {readResultsTable} = require('./results');
async function analyze(file, limit = 1) {
  if (!file) throw new Error('Usage: node analyze-results.js <results.csv> [top-count]');
  if (!Number.isInteger(limit) || limit < 1) throw new Error('top-count must be a positive integer');
  const {header,records} = await readResultsTable(file);
  const names = ['Net Profit ($)', 'Max Drawdown ($)', 'Win Rate (%)', 'Profit Factor'];
  for (const name of names) {
    const index = header.indexOf(name);
    if (index < 0) continue;
    const rows = records.filter(row => row.length === header.length && String(row[index]).trim() && Number.isFinite(Number(row[index])));
    rows.sort((a,b) => (name === 'Max Drawdown ($)' ? 1 : -1) * (Number(a[index])-Number(b[index])));
    console.log('\n' + name);
    console.table(rows.slice(0,limit).map(row => Object.fromEntries(header.map((h,i)=>[h,row[i]]))));
  }
  if (!records.length) console.log('No completed results.');
}
if (require.main === module) analyze(process.argv[2], Number(process.argv[3] || 1)).catch(error => {console.error(error.message); process.exitCode=1;});
module.exports = {analyze};
