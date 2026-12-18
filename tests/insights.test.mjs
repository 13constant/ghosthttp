import test from 'node:test'
import assert from 'node:assert/strict'
import { aggregate, endpoint, inWindow, matches, percentile, asCurl } from '../web/insights.mjs'

const sample = {
  method:'GET', url:'https://api.test/v1/orders/12?limit=3', status:503, duration:1950,
  id:'ab7', traceId:'dead12', requestId:'req17', started:'2026-02-20T10:00:00Z'
}
test('groups IDs and isolates versions, methods and origins',()=>{
  const other={...sample,url:'https://api.test/v1/orders/21',duration:75,status:200}
  const groups=aggregate([sample,other,{...sample,method:'PUT'},{...other,url:'https://api.test/v2/orders/12'},{...other,url:'https://dev.test/v1/orders/12'}])
  assert.equal(groups.length,4)
  assert.equal(groups[0].rate,.5)
  assert.equal(groups[0].p50,75)
  assert.equal(groups[0].p95,1950)
  assert.equal(endpoint({...sample,url:'https://api.test/users/cec76045-a75c-4ad8-bdb2-a3853957a1c1'}).path,'/users/:id')
  assert.equal(percentile(Array.from({length:100},(_,i)=>({duration:i+1})),.95),95)
})

test('query terms intersect and time windows expire',()=>{
  assert.ok(matches(sample,'GET path:orders method:get min:1000 status:5xx trace:DEAD12 id:req17 host:api.test'))
  assert.ok(!matches(sample,'status:200'))
  assert.ok(!matches(sample,'min:2000'))
  assert.ok(!matches(sample,'host:dev.test'))
  assert.ok(!matches(sample,'trace:dead'))
  assert.ok(inWindow(sample,300,Date.parse(sample.started)+300000))
  assert.ok(!inWindow(sample,300,Date.parse(sample.started)+300001))
})

test('quotes shell arguments and drops credential and transport headers',()=>{
  const e={...sample, request:{body:"O'Brien",headers:{Authorization:['Bearer private'],Cookie:['session=private'],'Content-Length':['123'],'X-Token':['[REDACTED]'],'X-Info':["it's me"]}}}
  const cmd=asCurl(e)
  assert.doesNotMatch(cmd,/private|REDACTED|Content-Length/)
  assert.ok(cmd.includes("O'\\''Brien"))
  assert.ok(cmd.includes("it'\\''s me"))
  assert.throws(()=>asCurl({...e,request:{omitted:'Body recording disabled'}}))
})
