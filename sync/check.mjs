// Exercise a disposable encrypted profile. Never touch a viewer's profile.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
const endpoint=process.argv[2];
const id=()=>randomBytes(32).toString('hex');
const slot=id(), pair=id(), data=randomBytes(128).toString('base64url');
async function call(op, key, status, other={}){
  const result=await fetch(endpoint,{method:'POST',headers:{Origin:'https://gnaidu05.github.io','Content-Type':'application/json'},body:JSON.stringify({slot:key,op,...other})});
  assert.equal(result.status,status,op+' returned '+result.status);
  assert.equal(result.headers.get('Access-Control-Allow-Origin'),'https://gnaidu05.github.io');
  return result.json();
}
await call('read',slot,404);
await call('new',slot,200,{data});
try {
  assert.equal((await call('read',slot,200)).data,data);
  await call('write',slot,200,{version:1,data});
  await call('write',slot,409,{version:1,data});
  await call('invite',pair,200,{data});
  assert.equal((await call('claim',pair,200)).data,data);
  await call('claim',pair,404);
} finally {await call('delete',slot,200)}
await call('read',slot,404);
console.log('Disposable profile, conflict protection, single-use pairing and deletion passed.');
