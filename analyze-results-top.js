require('./analyze-results').analyze(process.argv[2], Number(process.argv[3] || 10)).catch(error => {console.error(error.message); process.exitCode=1;});
