// Writes bench/falcon-vector.json: one Falcon-512 key and one signature, for the TALON half of the account benchmark.
// The signer is TALON's (Falcon from @noble/post-quantum), so this needs a TALON checkout next to this one:
//   node bench/falcon-vector.mjs            -> the key only (run the benchmark once to learn the digest it wants)
//   node bench/falcon-vector.mjs 0x<digest> -> the key and a signature over that digest
// TALON=<folder> points somewhere else. The benchmark itself reads only the JSON file.
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const talon = process.env.TALON || path.join(here, '..', '..', '..', 'talon');
const falcon = await import(pathToFileURL(path.join(talon, 'lib', 'falcon.js')).href);
const hex = (b) => '0x' + Buffer.from(b).toString('hex');

// a fixed key, so the account address (and with it the digest) stays the same from run to run
const seed = createHash('sha512').update('yew account benchmark, falcon-512').digest().subarray(0, 48);
const { publicKey, secretKey } = falcon.keygen(new Uint8Array(seed));
const out = { pkNtt: hex(falcon.publicKeyNtt(publicKey)), digest: '0x' + '00'.repeat(32), salt: '0x', s2: '0x' };
const digest = process.argv[2];
if (digest) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(digest)) throw new Error('digest must be 32 bytes of hex');
  const { salt, s2 } = falcon.sign(Buffer.from(digest.slice(2), 'hex'), secretKey);
  Object.assign(out, { digest: digest.toLowerCase(), salt: hex(salt), s2: hex(s2) });
}
writeFileSync(path.join(here, 'falcon-vector.json'), JSON.stringify(out, null, 1) + '\n');
console.log(digest ? 'signed ' + out.digest : 'key written; run the benchmark to get the digest');
