import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const executable = resolve(process.argv[2])
const firefox = process.env.FIREFOX || ({
  win32: 'C:\\Program Files\\Mozilla Firefox\\firefox.exe',
  darwin: '/Applications/Firefox.app/Contents/MacOS/firefox'
}[process.platform] || 'firefox')
const temp = await mkdtemp(join(tmpdir(), 'ghosthttp-browser-'))
const profile = await mkdtemp(join(temp,'profile-'))
const processes = []
const start = (command,args,stream,pattern) => new Promise((ok,no)=>{
  const child=spawn(command,args,{windowsHide:true,stdio:['ignore','pipe','pipe']})
  processes.push(child)
  const timeout=setTimeout(()=>no(Error('Timed out starting '+command)),60000)
  let log=''
  child[stream].on('data',chunk=>{
    log+=chunk
    const m=log.match(pattern)
    if(m) {clearTimeout(timeout);ok(m)}
  })
  child.on('error',err=>{clearTimeout(timeout);no(err)})
  child.on('exit',()=>{clearTimeout(timeout);no(Error(command+' exited before ready'))})
})
let socket, seq=0
const pending=new Map()
const errors=[]
const command=(method,params={})=>new Promise((resolve,reject)=>{
  const id=++seq
  // Firefox announces the WebSocket before it has finished first-run setup.
  // Hosted Windows machines can take considerably longer with a fresh profile.
  const timer=setTimeout(()=>{
    pending.delete(id)
    reject(Error('Timeout in '+method))
  },method==='session.new'?60000:20000)
  pending.set(id,msg=>{
    clearTimeout(timer)
    if(msg.type==='error') reject(Error(msg.message))
    else resolve(msg.result)
  })
  socket.send(JSON.stringify({method,params,id}))
})
try {
  const [,ui,proxy] = await start(executable,['-no-open','-data',join(temp,'data'),'-ui','0','-proxy','0'],
    'stdout',/Dashboard\s+(http:\/\/127\.0\.0\.1:\d+)\s+Proxy\s+(http:\/\/127\.0\.0\.1:\d+)\s/)
  const [,ws]=await start(firefox,['-headless','-no-remote','-profile',profile,'--remote-debugging-port','0','about:blank'],
    'stderr',/WebDriver BiDi listening on (ws:\/\/127\.0\.0\.1:\d+)/)
  socket=new WebSocket(ws+'/session')
  await new Promise((ok,no)=>{
    const timer=setTimeout(()=>no(Error('Timed out connecting to Firefox')),20000)
    socket.onopen=()=>{clearTimeout(timer);ok()}
    socket.onerror=err=>{clearTimeout(timer);no(err)}
  })
  socket.onmessage=event=>{
    const msg=JSON.parse(event.data)
    if(msg.type==='event') {
      if(msg.params.level==='error') errors.push(msg.params.text)
      return
    }
    pending.get(msg.id)?.(msg)
    pending.delete(msg.id)
  }
  await command('session.new',{capabilities:{}})
  await command('session.subscribe',{events:['log.entryAdded']})
  const {contexts:[{context}]}=await command('browsingContext.getTree')
  async function evaluate(expression) {
    const result=await command('script.evaluate',{expression,target:{context},awaitPromise:true})
    if(result.type!=='success')throw Error(result.exceptionDetails.text)
    return result.result.value
  }
  async function wait(expression) {
    for(let i=0;i<80;i++){
      if(await evaluate(expression))return
      await delay(80)
    }
    throw Error('Missing '+expression+' '+errors.join(' '))
  }
  const click=async selector=>{
    const target=`document.querySelector(${JSON.stringify(selector)})`
    await wait(target+' !== null')
    await evaluate(target+'.click()')
    await delay(110)
  }
  const viewport=async (width,height)=>{
    await command('browsingContext.setViewport',{context,viewport:{width,height}})
    await delay(140)
  }
  const screenshot=async name=>{
    if (!process.argv.includes('--screenshots')) return
    const image=await command('browsingContext.captureScreenshot',{context})
    await writeFile('.test-'+name+'.png',Buffer.from(image.data,'base64'))
  }
  await viewport(1440,900)
  await command('browsingContext.navigate',{context,url:ui+'/',wait:'complete'})
  await wait("document.querySelector('#content')?.textContent.includes('Alex Morgan')")
  await screenshot('traffic')
  await click('[data-tab=Timing]')
  assert.equal(await evaluate("document.querySelectorAll('.phase').length"),4)
  await screenshot('timing')
  await click('[data-find=trace]')
  assert.equal(await evaluate("document.querySelectorAll('.row').length"),3)
  await click('[data-nav=endpoints]')
  await screenshot('endpoints')
  await click('#errors-only')
  assert.ok(await evaluate("document.querySelectorAll('.service').length>=1"))
  await click('.service')
  await wait("!!document.querySelector('#remove-scope')")
  await click('#remove-scope')
  await click('.row')
  await click('[data-tab=History]')
  await wait("document.querySelectorAll('.version').length>=2")
  await click('#replay')
  await evaluate("document.querySelector('#replay-url').value='http://api.ghost.test/v2/users/42'")
  await click('#submit')
  await wait("document.querySelector('#content')?.textContent.includes('display_name')")
  await click('#compare')
  await wait("document.body.innerText.includes('2 potential breaking changes')")
  await screenshot('compare')
  await click('[data-nav=traffic]')
  await click('#more-filters')
  await evaluate("document.querySelector('#minimum').value='300'")
  await click('#submit')
  await wait("!!document.querySelector('#remove-scope')")
  await click('#remove-scope')
  for(const width of [1152,960,390]){
    await viewport(width,800)
    await screenshot('width-'+width)
    const overflow=await evaluate("Array.from(document.querySelectorAll('.top,.filters,.tabs,.actions,.grid-row,.log-heading')).filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>el.className).join(',')")
    assert.equal(overflow,'','overflow at '+width+'px in '+overflow)
    assert.equal(await evaluate('document.documentElement.scrollWidth'),width)
  }
  await viewport(1366,768)
  await click('#samples')
  await wait("document.body.innerText.includes('Waiting for requests')")
  await click('#settings')
  await click('#omit-bodies')
  await click('#submit')
  await wait("!document.querySelector('#modal').open")
  const traffic=await fetch(proxy+'/v1/users/42?api_key=private-value',{headers:{Authorization:'Bearer private-value'}})
  assert.equal(traffic.status,200)
  await wait("document.querySelector('#content')?.textContent.includes('Body recording disabled')")
  await click('[data-tab=Headers]')
  await wait("document.querySelector('#content')?.textContent.includes('[REDACTED]')")
  assert.ok(!(await evaluate("document.body.innerText.includes('private-value')")))
  await click('#replay')
  await evaluate("const verb=document.querySelector('#verb');verb.value='POST';verb.dispatchEvent(new Event('input'))")
  assert.ok(await evaluate("document.querySelector('#approve').required"))
  await click('#cancel')
  await click('#clear')
  await click('#submit')
  await wait("document.body.innerText.includes('Waiting for requests')")
  assert.deepEqual(errors,[])
  console.log('Browser checks passed on '+process.platform)
} finally {
  if(socket?.readyState===1) await command('session.end').catch(()=>{})
  socket?.close()
  for(const child of processes) child.kill()
  await delay(500)
  await rm(temp,{recursive:true,force:true,maxRetries:10,retryDelay:150})
}
