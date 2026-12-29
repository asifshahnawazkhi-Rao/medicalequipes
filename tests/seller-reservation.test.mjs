// SQLite model for the proposed uniqueness rule, not a PostgreSQL migration test.
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sellerPhone} from '../lib/seller-phone.ts';
import test from 'node:test';
import assert from 'node:assert/strict';

for(const [local,alternate] of [
 ['0300 1234567','+92-300-1234567'],
 ['923001234567','00923001234567'],
 ['021 12345678','+92 21 12345678'],
 ['0044 20 7946 0000','+442079460000'],
 ['+971 50 1234567','00971501234567']
])test('two connections, one normalized seller '+local, t=>{
 const root=mkdtempSync(join(tmpdir(),'wa-test-'));
 const connections=[0,1].map(()=>new DatabaseSync(join(root,'seller.db')));
 t.after(()=>{connections.forEach(c=>c.close());rmSync(root,{recursive:true,force:true})});
 for(const c of connections)c.function('phone_key',{deterministic:true},sellerPhone);
 const [a,b]=connections;
 a.exec('CREATE TABLE sellers(phone TEXT NOT NULL CHECK(phone_key(phone) IS NOT NULL)); CREATE UNIQUE INDEX phone_once ON sellers(phone_key(phone));');
 const add=c=>c.prepare('INSERT INTO sellers VALUES (?)');
 assert.equal(add(a).run(local).changes,1);
 assert.throws(()=>add(b).run(alternate),/UNIQUE constraint/);
 assert.throws(()=>add(b).run('abc'),/CHECK constraint/);
 assert.equal(add(b).run('03111234567').changes,1);
 assert.equal(a.prepare('SELECT count(*) AS n FROM sellers').get().n,2);
});
