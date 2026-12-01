import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// Owner, 1 December 2026: "remove critical issues". npm audit's critical for production:
// bitcoinjs-lib 7.0.0-rc.0-7.0.1 (GHSA-8vv3-6qpc-gpw6, a duplicated merkle node validates a forged transaction list).
test('the lockfile installs no bitcoinjs-lib the critical advisory names',()=>{
 const lock=JSON.parse(readFileSync(new URL('../package-lock.json',import.meta.url),'utf8'));
 const versions=Object.entries(lock.packages).filter(([path])=>path.endsWith('node_modules/bitcoinjs-lib')).map(([,p])=>p.version);
 assert.ok(versions.length,'bitcoinjs-lib is in the lockfile');
 for(const version of versions)assert.doesNotMatch(version,/^7\.0\.[01](?:$|-)/,'bitcoinjs-lib '+version);
});
