import test from 'node:test';
import assert from 'node:assert/strict';
const store=new Map();
globalThis.localStorage={getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v)};
const {ADVANCED_POLICY,parseObserved,makeDiff,createAdvancedPolicy}=await import('../webroot/js/advanced-policy.js');

test('allowlist mirrors supported policy surface and excludes unknown keys',()=>{
 assert.equal(ADVANCED_POLICY.length,39); assert.equal(new Set(ADVANCED_POLICY.map(x=>x.key)).size,39);
 assert.ok(ADVANCED_POLICY.every(x=>x.path.startsWith('/proc/sys/net/')));
 assert.equal(parseObserved('intruder=2\ntcp_ecn=2\ntcp_ecn=3').get('tcp_ecn'),'3'); assert.equal(parseObserved('intruder=2').has('intruder'),false);
});
test('diff validation rejects unsupported, unobserved and out of range values',()=>{
 const o=new Map([['tcp_ecn','1'],['tcp_fin_timeout','30']]); assert.deepEqual(makeDiff(o,{tcp_ecn:2,tcp_fin_timeout:30}),[{key:'tcp_ecn',before:'1',after:'2'}]);
 assert.throws(()=>makeDiff(new Map(),{alien:1}),/Unsupported/); assert.throws(()=>makeDiff(new Map(),{tcp_ecn:1}),/Unobserved/); assert.throws(()=>makeDiff(new Map([['tcp_ecn','1']]),{tcp_ecn:3}),/Invalid/);
});
test('saves only confirmed config edits and preserves unknown lines; cancelled confirmation is inert',async()=>{
 let file='future_key=hello\ntcp_ecn=1\ncomment\n', writes=0, approve=true;
 const policy=createAdvancedPolicy({moduleDir:'/module',execReadOnly:async cmd=>({stdout:cmd.includes('/proc/sys/')?'tcp_ecn=1\n':file}),execWrite:async cmd=>{writes++;assert.match(cmd,/mktemp/);assert.match(cmd,/mv -f/);assert.doesNotMatch(cmd,/\/proc\/sys/);file='future_key=hello\ncomment\ntcp_ecn=2\n';},confirmDiff:async()=>approve});
 await policy.probe();approve=false;assert.equal(await policy.save({tcp_ecn:2}),false);assert.equal(writes,0);approve=true;assert.equal(await policy.save({tcp_ecn:2}),true);assert.equal(writes,1);assert.match(file,/future_key=hello/);assert.match(file,/comment/);assert.match(file,/tcp_ecn=2/);
});
test('confirmed cancellation leaves file untouched',async()=>{let writes=0;const p=createAdvancedPolicy({moduleDir:'/module',execReadOnly:async()=>({stdout:'tcp_ecn=1\n'}),execWrite:async()=>writes++,confirmDiff:async()=>false});await p.probe();assert.equal(await p.save({tcp_ecn:2}),false);assert.equal(writes,0)});
