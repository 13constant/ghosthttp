import test from 'node:test'
import assert from 'node:assert/strict'
import { compare, parseJSON } from '../web/diff.mjs'

const entry=(body,status=200,mime='application/json')=>({
  status, response:{body,headers:{'Content-Type':[mime]}}
})
const json=obj=>entry(JSON.stringify(obj))

test('reports removed properties and type changes separately from additions and values',()=>{
  const a=json({users:[{id:1,name:'A',role:'editor'}]})
  const b=json({users:[{id:'1',display_name:'A',role:'owner'}]})
  const diff=compare(a,b)
  assert.equal(diff.breaking,2)
  assert.equal(diff.total,4)
  assert.deepEqual(diff.changes.filter(c=>c.risk).map(c=>c.path),['$.users[0].id','$.users[0].name'])
})

test('ignores JSON formatting, property order, and redacted values',()=>{
  const a=entry('{"x": 1, "token":"[REDACTED]"}')
  const b=json({token:null,x:1})
  assert.equal(compare(a,b).total,0)
  assert.equal(compare(a,entry('{"token": "[REDACTED]", "x":1}')).total,0)
})

test('distinguishes HTTP, media type, missing body, and array membership changes',()=>{
  const diff=compare(json({data:[1,2]}),entry('',204,''))
  assert.equal(diff.breaking,3)
  assert.equal(compare(json([1,2]),json([1])).breaking,0)
  assert.equal(compare(json({n:null}),json({n:42})).breaking,1)
})

test('limits rendering without dropping the count or hiding a late removal',()=>{
  const left=Object.fromEntries(Array.from({length:600},(_,i)=>[i,0]))
  const right=Object.fromEntries(Object.keys(left).map(k=>[k,1]))
  const diff=compare(json({...left,required:true}),json(right))
  assert.equal(diff.total,601)
  assert.equal(diff.changes.length,500)
  assert.equal(diff.changes[0].path,'$.required')
})

test('preserves precision of integer IDs beyond the safe range',{skip:!JSON.rawJSON},()=>{
  const original='{"id":9007199254740992}'
  assert.equal(JSON.stringify(parseJSON(original)),original)
  const diff=compare(entry(original),entry('{"id":9007199254740993}'))
  assert.equal(diff.total,1)
  assert.equal(diff.breaking,0)
  assert.equal(compare(entry(original),entry('{"id":1}')).breaking,0)
})
