function requireOptimizationRows(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('No parameters selected. Go to Parameters, enable at least one parameter, and choose Range or List to test multiple values. Single mode runs one backtest.');
  }
  return rows;
}
module.exports = { requireOptimizationRows };
