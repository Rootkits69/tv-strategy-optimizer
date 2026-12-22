const {randomBytes, createHash} = require('node:crypto');
const key = randomBytes(32).toString('base64url');
console.log('Activation key (give this only to the intended user):\n' + key);
console.log('\nAdd this SHA256 hash to the CLIENT_KEY_HASHES array on Render:\n' + createHash('sha256').update(key).digest('hex'));
