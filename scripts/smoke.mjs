import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { check } from './check.mjs'

// Only use the server and history directory created by this test.
const dir = await mkdtemp(join(tmpdir(), 'ghosthttp-smoke-'))
const child = spawn(resolve(process.argv[2]), ['-ui', '0', '-proxy', '0', '-data', dir, '-no-open'], {
  stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true
})
const stopped = once(child, 'exit')
let output = ''
child.stdout.on('data', data => { output += data })
try {
  for (let i = 0; !output.includes('Press Ctrl+C') && i < 100; i++) await delay(100)
  const addresses = output.match(/http:\/\/127\.0\.0\.1:\d+/g)
  assert.equal(addresses?.length, 2, output)
  const [ui, proxy] = addresses
  const api = async (route, body) => {
    const res = await fetch(ui+'/api/'+route, {
      headers: {'X-GhostHTTP':'1','Content-Type':'application/json'},
      method: body ? 'POST' : 'GET', body: JSON.stringify(body), signal: AbortSignal.timeout(5000)
    })
    assert.ok(res.ok, route+' returned '+res.status)
    return res.json()
  }
  for (const path of ['/','/app.js','/style.css','/diff.mjs','/display.js','/insights.mjs','/panels.js','/icons.js']) {
    const res = await fetch(ui+path)
    assert.ok(res.ok)
    if (path.endsWith('js')) assert.match(res.headers.get('content-type'), /javascript/)
    await res.text()
  }
  const result = await fetch(proxy+'/v1/users/42', {headers:{Authorization:'Bearer test-value','X-Request-Id':'req-123'}})
  assert.equal((await result.json()).id,42)
  const {entries} = await api('state')
  assert.equal(entries.length,1)
  const [e] = entries
  assert.equal(e.requestId,'req-123')
  assert.equal(e.redactions,1)
  const next = await api('replay',{id:e.id,method:'GET',url:e.url.replace('/v1/','/v2/')})
  assert.equal(next.parent,e.id)
  assert.equal(JSON.parse(next.response.body).display_name,'Alex Morgan')
  const har = await api('export',{ids:[e.id,next.id]})
  assert.equal(har.log.entries.length,2)
  assert.ok(!JSON.stringify(har).includes('test-value'))
  const baseline=await api('export',{ids:[e.id]})
  const candidate=await api('export',{ids:[next.id]})
  const report=check(baseline,candidate,{'ignore-version':true})
  assert.equal(report.failures[0].breaking,2)
  console.log('Verified embedded frontend, capture, correlation ID, redaction, replay and HAR on '+process.platform)
} finally {
  child.kill('SIGINT')
  await stopped
  await rm(dir,{recursive:true,force:true})
}
