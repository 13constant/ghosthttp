import test from 'node:test'
import assert from 'node:assert/strict'
import {check} from '../scripts/check.mjs'

function har(url, body, time=100) {
  return {log:{entries:[{request:{method:'GET',url},time,response:{
    status:200,content:{mimeType:'application/json',text:JSON.stringify(body)}
  }}]}}
}
const a=har('https://api.test/v1/orders?id=abc',{id:1,user:'private-value'})
const b=har('https://staging.test/v2/orders?id=abc',{id:'1'},750)
test('HAR checks match explicitly across versions and hosts without returning values',()=>{
  const opts={'ignore-origin':true,'ignore-version':true,'max-p95-ms':'500'}
  const report=check(a,b,opts)
  assert.equal(report.compared,1)
  assert.equal(report.failures.length,2)
  assert.equal(report.failures[0].p95,750)
  assert.equal(report.failures[1].breaking,2)
  assert.doesNotMatch(JSON.stringify(report),/private-value|abc/)
})
test('missing coverage fails while nonbreaking values pass',()=>{
  assert.equal(check(a,b).failures[0].missing,1)
  assert.equal(check(a,a).failures.length,0)
  assert.throws(()=>check({log:{entries:[]}},a))
  const omitted=structuredClone(a)
  omitted.log.entries[0].response.content={text:'',comment:'Body recording disabled'}
  assert.throws(()=>check(a,omitted))
})
