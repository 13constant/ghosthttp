import { icon } from './icons.js'
import { $, all, esc, time, ms, size, path, method, status, button, empty, showStats, bodyView, details } from './display.js'
import { compare } from './diff.mjs'
import { matches, inWindow, asCurl, endpoint } from './insights.mjs'
import { endpoints, timingView } from './panels.js'

let state, view = 'traffic', selected, current, filtered = [], page = 1, perPage = 10
let starred = false, sort = '', direction = 1, tab = 'Response', raw = false
let pair = [], comparing = 0, inspecting = 0, toastTimer, refreshing = 0
const modal = $('#modal')
const inspector = $('#inspector')
let host='', minimum=0, scope='', lastWindow=''
const showEndpoints=endpoints(group=>{
  navigate('traffic')
  scope=group.key
  page=1
  selected=undefined
  list()
})
const action = (id, label) => `<button class="secondary" id="${id}">${label}</button>`
function toast(message) {
  const el = $('#toast')
  clearTimeout(toastTimer)
  el.textContent = message
  el.hidden = false
  toastTimer = setTimeout(() => el.hidden = true, 3200)
}
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text)
    toast('Copied to clipboard')
  } catch { toast('Clipboard access is unavailable in this browser') }
}

async function api(route, data, verb, blob = false) {
  const response = await fetch('/api/'+route, {
    method:verb || (data ? 'POST' : 'GET'),
    headers:{'X-GhostHTTP':'1','Content-Type':'application/json'},
    body:data ? JSON.stringify(data) : undefined
  })
  if (!response.ok) throw new Error((await response.text()).trim() || response.statusText)
  if (response.status !== 204) return blob ? response.blob() : response.json()
}
const getEntry = id => api('entries/'+id)
async function update(route, data, verb) {
  await api(route, data, verb)
  await refresh(true)
}
function guard(fn) {
  return async (...args) => {
    try { await fn(...args) } catch(e) { toast(e.message) }
  }
}
function warning(message) {
  $('#warning').textContent = message
  $('#warning').hidden = !message
}

async function refresh(force=false) {
  const ticket = ++refreshing
  try {
    const next = await api('state?revision=' + (force ? '' : state?.revision || ''))
    if(ticket !== refreshing) return
    document.body.classList.remove('offline')
    warning((next || state)?.warning)
    if (!next) {
      if(state && $('#range').value!=='0' && lastWindow!==withinRange().map(e=>e.id).join(',')) render()
      return
    }
    if (state && next.hasReal !== state.hasReal) reset()
    state = next
    document.body.classList.toggle('paused', !!state.paused)
    $('#address').textContent = state.proxy
    $('#pause').disabled = false
    $('#pause').innerHTML = state.paused ? icon('play')+'Resume capture' : icon('pause')+'Pause capture'
    $('#pause').setAttribute('aria-label',state.paused?'Resume capture':'Pause capture')
    $('#connection').title = (state.paused ? 'Paused' : 'Recording')+' · '+(state.settings.target || 'Built-in sample API')+' · Configure proxy'
    $('#samples').hidden = !state.entries[0]?.demo
    $('#clear').disabled = !state.entries.length
    const old = $('#method').value
    const methods = new Set(['GET','POST','PUT','PATCH','DELETE',...state.entries.map(e=>e.method)])
    const picker=$('#method')
    if (picker.options.length!==methods.size+1 || [...methods].some((m,i)=>picker.options[i+1]?.value!==m)) {
      picker.replaceChildren(new Option('Method',''),...[...methods].map(m=>new Option(m,m)))
      if(methods.has(old)) picker.value = old
    }
    render()
  } catch(error) {
    if(ticket !== refreshing) return
    document.body.classList.add('offline')
    warning('Disconnected from GhostHTTP. Retrying…')
    console.error(error)
  }
}

function reset() {
  page=1
  sort=''
  direction=1
  starred=false
  scope=host=''
  minimum=0
  $('#method').value=$('#status').value=$('#search').value=''
}

function navigate(next, id, compareWith) {
  if (!state) return
  view=next
  if(id) selected=id
  if(view==='compare') pair=compareWith ? [id,compareWith] : choosePair()
  inspector.classList.remove('full')
  reset()
  render()
  if (['traffic','replays'].includes(view) && selected) {
    const index = filtered.findIndex(e=>e.id===selected)
    if (index>=perPage) {page=1+Math.floor(index/perPage);list()}
    if (current?.id!==selected) select(selected)
  }
}

function withinRange() {
  const seconds=Number($('#range').value)
  const now=Date.now()
  return state.entries.filter(e=>inWindow(e,seconds,now))
}

function render() {
  all('[data-nav]').forEach(el=>el.classList.toggle('active',el.dataset.nav===view))
  $('#workspace').hidden = !['traffic','replays'].includes(view)
  $('#comparison').hidden = view!=='compare'
  $('#endpoints').hidden = view!=='endpoints'
  $('.range').hidden = $('#stats').hidden = view==='compare'
  if (view==='compare') {
    // Preserve the chosen diff, scroll position and breaking-only filter as
    // new traffic comes in. The two selected recordings are immutable.
    if (pair.length===2 && pair.every((id,i)=>id && $('#pick-'+i)?.value===id && state.entries.some(e=>e.id===id))) {
      const remaining=new Set(state.entries.map(e=>e.id))
      for (const picker of [$('#pick-0'),$('#pick-1')]) {
        const present=new Set()
        for (const option of [...picker.options]) {
          if (!remaining.has(option.value)) option.remove()
          else present.add(option.value)
        }
        for (const e of state.entries.slice().reverse()) {
          if (!present.has(e.id)) picker.prepend(new Option(optionText(e),e.id))
        }
      }
      return
    }
    return showComparison()
  }
  const visible=withinRange()
  lastWindow=visible.map(e=>e.id).join(',')
  const entries=visible.filter(e=>view!=='replays'||e.parent)
  showStats(entries)
  if(view==='endpoints') return showEndpoints(entries)
  $('#heading').textContent = view==='replays' ? 'Replays' : 'Traffic log'
  layoutRows()
  if(current && tab==='History') renderTab()
}

function layoutRows() {
  if (!state || $('#workspace').hidden) return
  perPage = Math.max(4,Math.floor($('#rows').clientHeight/42))
  list()
}

function list() {
  if (!state) return
  const search = $('#search').value.toLowerCase().trim()
  const m = $('#method').value, s = $('#status').value
  $('#favorites').setAttribute('aria-pressed', String(starred))
  for(const el of [$('#method'),$('#status')]) el.parentNode.classList.toggle('filtered',!!el.value)
  const chips=[scope,host,minimum?'≥ '+minimum+' ms':''].filter(Boolean)
  $('#scope').hidden=!chips.length
  $('#scope').innerHTML=chips.length?`<span class="ellipsis">${esc(chips.join(' · '))}</span><button id="remove-scope">Clear ${icon('x')}</button>`:''
  if(chips.length) $('#remove-scope').onclick=()=>{host=scope='';minimum=0;page=1;list()}
  $('#more-filters').classList.toggle('applied',!!(host||minimum))
  filtered = withinRange().filter(e =>
    (view!=='replays' || e.parent) && (!m || m===e.method) && (!s || (s==='errors'?e.status>=400:s===String(e.status)[0])) &&
    (!starred || e.starred) && e.duration>=minimum && (!host||new URL(e.url).host===host) &&
    (!scope||endpoint(e).key===scope) && matches(e,search))
  if (sort) filtered.sort((a,b) => direction*(typeof a[sort] === 'string' ? a[sort].localeCompare(b[sort]) : a[sort]-b[sort]))
  all('[data-sort]').forEach(el=>{
    const active = sort === el.dataset.sort
    el.classList.toggle('sorted',active)
    el.querySelector('svg')?.remove()
    if (active) el.insertAdjacentHTML('beforeend',icon(direction===1?'arrowUp':'arrowDown'))
  })
  const total = filtered.length, pages = Math.ceil(total/perPage)
  page = Math.max(1,Math.min(page,pages))
  const start = (page-1)*perPage
  const rows = filtered.slice(start,start+perPage)
  $('#export').disabled = !total
  if (!rows.length) {
    if (!state.entries.length) {
      $('#rows').innerHTML = empty('activity',state.paused?'Capture paused':'Waiting for requests', 'Send traffic to http://'+state.proxy+' or configure your upstream API.', action('configure','Proxy settings'))
      $('#configure').onclick = settings
    } else if(view==='replays' && !state.entries.some(e=>e.parent)) {
      $('#rows').innerHTML = empty('history','No replays yet','Choose a request in Traffic and click Replay to send it again.',action('back','Browse traffic'))
      $('#back').onclick = ()=>navigate('traffic')
    } else {
      $('#rows').innerHTML = empty('search','No matching requests','Try another search or remove your filters.',action('reset','Clear filters'))
      $('#reset').onclick = ()=>{reset();$('#range').value='0';render()}
    }
  } else {
    $('#rows').innerHTML = rows.map(e=>`<div class="row grid-row ${selected===e.id?'selected':''}" role="button" tabindex="0" data-id="${e.id}" title="${esc(e.url)} · ${time(e.started)}">
      <button class="icon ${e.starred?'starred':''}" aria-label="${e.starred?'Unstar':'Star'} request" aria-pressed="${e.starred}">${icon('star')}</button>
      <time>${time(e.started)}</time>${method(e.method)}<span class="endpoint">${esc(path(e.url))}</span>${status(e.status)}
      <span class="number ${e.duration>=500?'slow':''}">${esc(ms(e.duration))}</span><span class="number">${size(e.size)}</span>
    </div>`).join('')
  }
  const first = Math.max(1,Math.min(page-1,pages-2))
  let pager=''
  for(let p=first;p<=Math.min(pages,first+2);p++) pager+=`<button class="${p===page?'active':''}" data-page="${p}">${p}</button>`
  $('#pagination').innerHTML = `${total ? (start+1)+'–'+(start+rows.length)+' of ' : ''}${total} request${total===1?'':'s'}
    <div class="spacer"></div><div class="pager">
    <button aria-label="Previous page" data-page="${page-1}" ${page===1?'disabled':''}>${icon('chevronLeft')}</button>${pager}
    <button aria-label="Next page" data-page="${page+1}" ${page>=pages?'disabled':''}>${icon('chevronRight')}</button></div>`
  if (!filtered.some(e=>e.id===selected)) select(rows[0]?.id)
}

async function select(id, mobile = false) {
  const ticket = ++inspecting
  selected = id
  current = null
  all('.row').forEach(row=>row.classList.toggle('selected',row.dataset.id===id))
  if (!id) {
    inspector.classList.remove('full')
    inspector.innerHTML=empty('braces','No request selected','Choose a request to inspect its headers and body.')
    return
  }
  try {
    const entry = await getEntry(id)
    if(ticket !== inspecting) return
    current=entry
    tab='Response'
    raw=false
    showInspector()
    if (mobile && matchMedia('(max-width:930px)').matches) inspector.scrollIntoView({behavior:'smooth'})
  } catch(e) {
    if (ticket===inspecting) inspector.innerHTML=empty('alert', e.message)
  }
}

function showInspector() {
  const e=current
  inspector.innerHTML = `<div class="actions"><div class="meta">
    ${status(e.status,true)}<span class="meta-bit">${icon('clock')}${esc(ms(e.duration))}</span>
    <span class="meta-bit">${icon('layers')}${size(e.size)}</span></div>
    <div class="spacer"></div>
    ${button('curl','terminal','Copy as cURL (POSIX shell)')}
    <button id="compare" class="secondary" aria-label="Compare responses" title="Compare responses">${icon('compare')}<span class="compare-text">Compare</span></button>
    <button id="replay" class="primary">${icon('play')}Replay</button></div>
    <div class="url">${method(e.method)}<code title="${esc(e.url)}">${esc(e.url)}</code>${button('copy-url','copy','Copy URL')}</div>
    <div class="tabs">${['Response','Request','Headers','Timing','History','Details'].map(label=>`<button data-tab="${label}">${label}</button>`).join('')}</div>
    <div id="content"></div>
    <footer>${icon('shield')}${e.redactions ? e.redactions+' sensitive '+(e.redactions===1?'value':'values')+' redacted' : 'Redaction enabled'}<div class="spacer"></div>
    <time title="${esc(new Date(e.started).toLocaleString())}">${e.demo?'Sample':'Captured'} at ${time(e.started)}</time></footer>`
  $('#copy-url').onclick=()=>copy(e.url)
  $('#curl').onclick=guard(()=>copy(asCurl(e)))
  $('#replay').onclick=()=>replay(e)
  $('#compare').onclick=()=>navigate('compare',e.id)
  all('[data-tab]').forEach(el=>el.onclick=()=>{tab=el.dataset.tab;renderTab()})
  renderTab()
}

// Group observed API versions by method and path, including replays to a
// different host. Keep the full URL visible so environments stay distinct.
function route(e) {
  return e.method+' '+new URL(e.url).pathname.replace(/\/v\d+\//i,'/v/')
}

function renderHistory(e, content) {
  const matches=state.entries.filter(other=>route(e)===route(other) || other.id===e.parent || other.parent===e.id)
  content.innerHTML=`<div class="scroll">
    <h3>Endpoint history</h3>
    <p class="help">Matching paths across versions and hosts, plus related replays. Compare any baseline with the selected response.</p>
    ${matches.map(v=>`<div class="version">
      <button class="open-version" data-open="${v.id}" title="${esc(v.url)}">
        <span class="inline">${status(v.status)} ${time(v.started)} · ${esc(ms(v.duration))} ${v.parent?'· Replay':''}</span>
        <code class="ellipsis">${esc(v.method+' '+v.url)}</code>
      </button>
      ${v.id===e.id?'<span class="good">Selected</span>':`<button class="secondary" data-baseline="${v.id}">${icon('compare')}Compare</button>`}
    </div>`).join('')}
  </div>`
  all('[data-baseline]').forEach(btn=>btn.onclick=()=>navigate('compare',btn.dataset.baseline,e.id))
  all('[data-open]').forEach(btn=>btn.onclick=()=>navigate('traffic',btn.dataset.open))
}

function renderTab() {
  const e=current
  const content=$('#content')
  all('[data-tab]').forEach(el=>el.classList.toggle('active',el.dataset.tab===tab))
  if(tab==='Headers') {
    content.innerHTML = '<div class="scroll">'+details('Response headers',e.response.headers)+details('Request headers',e.request.headers)+'</div>'
  } else if(tab==='Timing') {
    timingView(e,query=>{
      navigate('traffic')
      $('#search').value=query
      list()
      if(matchMedia('(max-width:930px)').matches) $('.log').scrollIntoView()
    },copy)
  } else if(tab==='History') {
    renderHistory(e,content)
  } else if(tab==='Details') {
    const fields = {
      'Request ID':e.id,'Recorded':new Date(e.started).toLocaleString(),
      'Source':e.parent?'Replay':e.demo?'Sample API':'Proxy','URL':e.url,
      'Request size':size(e.request.size),'Response size':size(e.size),'Protocol':e.response.protocol,
      'Duration':e.duration+' ms','Redactions':e.redactions
    }
    if(e.parent) fields['Original ID']=e.parent
    const original=state.entries.some(item=>item.id===e.parent)
    content.innerHTML = '<div class="scroll">'+details('Interaction',fields)+(original?action('original','Open original'):'')+'</div>'
    if(original) $('#original').onclick=()=>navigate('traffic',e.parent)
  } else {
    const {html,text}=bodyView(tab==='Request'?e.request:e.response,raw,inspector.classList.contains('full'))
    content.innerHTML=html
    if(!text) return
    $('#raw').onclick=()=>{raw=true;renderTab()}
    $('#pretty').onclick=()=>{raw=false;renderTab()}
    $('#copy-body').onclick=()=>copy(text)
    $('#expand').onclick=()=>{inspector.classList.toggle('full');renderTab()}
  }
}

function dialog(title, body, submit, onSubmit, destructive=false) {
  modal.innerHTML = `<form autocomplete="off">
    <div class="dialog-top"><h2 id="dialog-title">${title}</h2><button type="button" class="icon" id="close" aria-label="Close">${icon('x')}</button></div>
    ${body}<div class="error" role="alert" hidden></div>
    <div class="dialog-end"><button type="button" id="cancel" class="secondary">Cancel</button>
    <button class="${destructive?'danger':'primary'}" id="submit" type="submit">${submit}</button></div></form>`
  $('#cancel').onclick=$('#close').onclick=()=>modal.close()
  modal.onclose=()=>modal.replaceChildren()
  modal.querySelector('form').onsubmit=async ev=>{
    ev.preventDefault()
    const btn=$('#submit'), err=$('.error')
    if(btn.disabled) return
    btn.disabled=true
    err.hidden=true
    const previous=btn.innerHTML
    btn.textContent='Working…'
    try {
      await onSubmit()
      if(modal.contains(btn)) modal.close()
    } catch(error) {
      err.textContent=error.message
      err.hidden=false
      err.scrollIntoView({block:'nearest'})
    } finally {
      btn.disabled=false
      btn.innerHTML=previous
    }
  }
  modal.showModal()
}

function settings() {
  if (!state) return
  const cfg=state.settings
  const example=(navigator.platform.startsWith('Win')?'curl.exe':'curl')+' http://'+state.proxy+'/v1/users/42'
  dialog('Proxy settings',`
    <p>Set your API’s base URL, then point your client at <code>http://${state.proxy}</code>. Leave the target blank to use the built-in sample API.</p>
    <label for="target">Upstream API</label>
    <input class="input" type="url" id="target" placeholder="https://api.example.com" value="${esc(cfg.target)}" spellcheck="false">
    <p class="help">Use HTTP or HTTPS. Skip credentials and query parameters.</p>
    <label>Try the reverse proxy</label>
    <div class="example inline"><code>${example}</code><button type="button" class="icon" id="copy-example" aria-label="Copy example">${icon('copy')}</button></div>
    <p>For plain HTTP, you can also set your client's HTTP proxy to <code>${state.proxy}</code>. HTTPS requires the upstream URL above.</p>
    <label for="extra">Additional fields to redact</label>
    <input class="input" id="extra" value="${esc((cfg.extra||[]).join(', '))}" placeholder="email, phone, x-internal-id" spellcheck="false">
    <p class="help">Comma-separated header, query, JSON and form field names. Applies to new captures only.</p>
    <details class="help"><summary>Built-in redactions</summary>${esc(state.defaults.join(', '))}</details>
    <label><input type="checkbox" id="omit-bodies" ${state.noBodies||cfg.omitBodies?'checked':''} ${state.noBodies?'disabled':''}> Skip request and response bodies</label>
    <p class="help">Keep redacted URLs, headers, status, timings and sizes. ${state.noBodies?'Locked by the --no-bodies flag.':''}</p>
    ${state.safeReplay?'<p class="help">Safe replay is enabled. Only GET, HEAD and OPTIONS on the original origin are permitted.</p>':''}
    ${state.hasReal?'':`<label><input type="checkbox" id="demo" ${cfg.hideSamples?'':'checked'}> Show sample data when the target and history are empty</label>`}
    <div class="notice">History is stored locally in plain text. Review captures before sharing them. The oldest entries expire at 1,000 requests or 64 MiB.</div>
    <small class="muted">GhostHTTP ${esc(state.version)}</small>
  `,'Save settings',async()=>{
    await update('settings',{target:$('#target').value.trim(),extra:$('#extra').value.split(','),hideSamples:$('#demo')?!$('#demo').checked:cfg.hideSamples,omitBodies:state.noBodies?cfg.omitBodies:$('#omit-bodies').checked})
    toast('Settings saved')
  })
  $('#copy-example').onclick=async()=>{
    try {await navigator.clipboard.writeText(example);$('#copy-example').innerHTML=icon('check')}catch{$('.example code').focus()}
  }
}

function replay(e) {
  const headers=[]
  for(const [name,values] of Object.entries(e.request.headers)) {
    if(/^(host|content-length|content-encoding|connection|transfer-encoding|proxy-authorization|upgrade|trailer|expect)$/i.test(name)) continue
    for(const value of values) if(!/\[REDACTED\]|%5BREDACTED%5D/i.test(value)) headers.push(name+': '+value)
  }
  const options = [...new Set([e.method,'GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS'])]
  dialog('Replay request',`
    <p>${e.demo?'This replay stays in the sample API. Try changing /v1/users/42 to /v2/users/42 to compare versions.':'Review the destination, headers and body. Sending a replay can change data on the upstream server.'}</p>
    <label for="replay-url">Destination</label>
    <div class="inline"><div class="select"><select id="verb" aria-label="Request method">${options.map(m=>`<option>${esc(m)}</option>`).join('')}</select>${icon('chevronDown')}</div>
    <input class="input" id="replay-url" value="${esc(e.url)}" required type="url" spellcheck="false"></div>
    <label for="replay-headers">Headers</label>
    <textarea class="input" id="replay-headers" rows="4" spellcheck="false" placeholder="One header per line">${esc(headers.join('\n'))}</textarea>
    <p class="help">Sensitive headers were removed. Add fresh values if needed.</p>
    <label for="replay-body">Body</label>
    <textarea class="input" id="replay-body" rows="5" spellcheck="false" placeholder="No body" ${e.request.omitted?'required':''}>${esc(e.request.body)}</textarea>
    ${e.request.omitted?'<div class="notice">Original body omitted. Supply the request body to replay.</div>':''}
    ${e.url.includes('REDACTED')||e.request.body.includes('REDACTED')?'<div class="notice">Replace or remove redacted query and body values first.</div>':''}
    ${state.paused?'<div class="notice">Capture is paused. Explicit replays are still saved.</div>':''}
    <div id="review" class="notice" hidden>
      <div id="review-text"></div>
      <label id="approve-row"><input type="checkbox" id="approve"> I verified the method, destination, headers and body.</label>
    </div>
  `,icon('play')+'Send replay',async()=>{
    const headers=Object.create(null)
    for (const line of $('#replay-headers').value.split('\n')) {
      if(!line.trim()) continue
      const colon=line.indexOf(':'), name=line.slice(0,colon).trim()
      if(colon<1 || !/^[!#$%&'*+.^_|~0-9a-z-]+$/i.test(name)) throw new Error('Enter one header per line using Name: value.')
      ;(headers[name] ||= []).push(line.slice(colon+1).trim())
    }
    const result=await api('replay',{id:e.id,url:$('#replay-url').value.trim(),method:$('#verb').value,headers,body:$('#replay-body').value,confirmed:$('#approve').checked})
    await refresh(true)
    navigate('replays',result.id)
    toast('Replay complete · HTTP '+result.status)
  })
  function checkReplay() {
    const verb=$('#verb').value
    let dest
    try {dest=new URL($('#replay-url').value)} catch {}
    const different=dest?.origin!==new URL(e.url).origin
    const review=different||!['GET','HEAD','OPTIONS'].includes(verb)
    const blocked=review && state.safeReplay
    const confirm=review && !blocked && !e.demo
    $('#review').hidden=!blocked&&!confirm
    $('#approve-row').hidden=!confirm
    $('#approve').checked=false
    $('#approve').required=confirm
    $('#submit').disabled=blocked
    $('#review-text').textContent=blocked
      ? 'Safe replay allows GET, HEAD and OPTIONS on the original origin only.'
      : different ? 'The destination changed. Check that you intend to share this request with '+(dest?.host||'the new host')+'.'
      : verb+' can modify data on '+dest.host+'.'
  }
  for (const field of ['verb','replay-url','replay-headers','replay-body']) $('#'+field).oninput=checkReplay
  checkReplay()
}

function choosePair() {
  const list = state.entries
  const source = list.find(e=>e.id===selected) || list[0]
  if (!source) return []
  const original=list.find(e=>e.id===source.parent)
  if(original) return [original.id,source.id]
  const match = list.find(e=>e.parent===source.id) ||
    list.find(e=>e.id!==source.id && route(e)===route(source) && e.url!==source.url) ||
    list.find(e=>e.id!==source.id && route(e)===route(source)) ||
    list.find(e=>e.id!==source.id)
  return [source.id,match?.id]
}

function optionText(e) {
  return time(e.started)+' · '+e.method+' '+e.url+' · '+e.status+' · '+e.id.slice(-5)
}

function showComparison() {
  const panel=$('#comparison')
  if (state.entries.length<2) {
    panel.innerHTML=empty('compare','Two responses needed','Capture another request or replay one to compare versions.',action('back-compare','Browse traffic'))
    $('#back-compare').onclick=()=>navigate('traffic')
    return
  }
  if (pair.length!==2||pair.some(id=>!state.entries.some(e=>e.id===id))) pair=choosePair()
  const picker=(label,i)=>`<label>${label}<div class="select"><select id="pick-${i}">${state.entries.map(e=>
    `<option value="${e.id}" ${pair[i]===e.id?'selected':''}>${esc(optionText(e))}</option>`
  ).join('')}</select>${icon('chevronDown')}</div></label>`
  panel.innerHTML=`<div class="compare-title"><h1>Compare responses</h1><div class="spacer"></div>${action('back-compare','Back to traffic')}</div>
    <div class="compare-options">${picker('Baseline',0)}${button('swap','swap','Swap responses')}${picker('Candidate',1)}</div>
    <div id="results"></div>`
  $('#back-compare').onclick=()=>navigate('traffic')
  $('#swap').onclick=()=>{pair.reverse();showComparison()}
  for(const i of [0,1]) $('#pick-'+i).onchange=ev=>{pair[i]=ev.target.value;showDiff()}
  showDiff()
}

const showDiff = guard(async()=>{
  const ticket=++comparing
  const output=$('#results')
  if (pair[0]===pair[1]) {
    output.innerHTML=empty('compare','Choose two different requests')
    return
  }
  const [a,b]=await Promise.all(pair.map(getEntry))
  if(ticket!==comparing) return
  const {changes,breaking,total,notes}=compare(a,b)
  const value=v=>v===undefined?'—':esc(JSON.stringify(v).slice(0,2500))
  output.innerHTML=`<div class="diff-summary">
    <strong class="${breaking?'bad':'good'}">${icon(breaking?'alert':'success')} ${breaking} potential breaking change${breaking===1?'':'s'}</strong>
    <span class="muted">${total} total change${total===1?'':'s'}</span><div class="spacer"></div>
    <label><input type="checkbox" id="breaking"> Breaking only</label></div>
    <div class="diff-row diff-labels"><span>Change</span><span>Field</span><span>Baseline</span><span>Candidate</span></div>
    <div class="diff-body"><div id="changes"></div>
    <p class="help">${esc(notes.join(' '))} This compares observed responses. Optional fields and array order can affect the result.</p></div>`
  const rows=()=>{
    output.querySelector('#changes').innerHTML=changes.filter(c=>!output.querySelector('#breaking').checked||c.risk).map(c=>
      `<div class="diff-row"><b class="${c.risk?'bad':c.label==='Added'?'good':'info'}">${c.label}</b>
      <span>${esc(c.path)}</span><span>${value(c.before)}</span><span>${value(c.after)}</span></div>`).join('') ||
      empty('success',notes.length?'No matching changes found':total?'No breaking changes detected':'No differences detected')
  }
  output.querySelector('#breaking').onchange=rows
  rows()
})

all('[data-nav]').forEach(el=>el.onclick=()=>navigate(el.dataset.nav))
$('#range').onchange=()=>{page=1;if(state)render()}
$('#more-filters').onclick=()=>{
  if(!state) return
  const hosts=[...new Set(state.entries.map(e=>new URL(e.url).host))].sort()
  dialog('Filter requests',`
    <label for="filter-host">Host</label>
    <div class="select"><select id="filter-host"><option value="">All hosts</option>
    ${hosts.map(h=>`<option ${h===host?'selected':''}>${esc(h)}</option>`).join('')}</select>${icon('chevronDown')}</div>
    <label for="minimum">Minimum duration in milliseconds</label>
    <input type="number" class="input" id="minimum" min="0" step="any" value="${minimum}">
    <label>Search shortcuts</label>
    <p>Combine terms in the search box. All terms must match.</p>
    <div class="example inline"><code>method:get status:5xx min:500</code></div>
    <p>Also try <code>host:</code>, <code>path:</code>, <code>trace:</code> and <code>id:</code>. Use / to focus search and the arrow keys to inspect adjacent requests.</p>`,'Apply filters',()=>{
    host=$('#filter-host').value
    minimum=Number($('#minimum').value)
    page=1
    list()
  })
}
$('#settings').onclick=$('#connection').onclick=settings
$('#copy-address').onclick=()=>state && copy('http://'+state.proxy)
$('#pause').onclick=guard(async()=>{
  await update('recording',{paused:!state.paused})
  toast(state.paused?'Capture paused. Traffic will still pass through.':'Capture resumed')
})
$('#samples').onclick=guard(()=>update('settings',{...state.settings,hideSamples:true}))
$('#clear').onclick=()=>dialog('Clear history?',`<p>This will remove all ${state.entries.length} interactions, including replays and starred requests. This cannot be undone.</p>`,'Clear history',async()=>{
  reset()
  await update('history',null,'DELETE')
  navigate('traffic')
},true)
$('#export').onclick=guard(async()=>{
  const blob=await api('export',{ids:filtered.map(e=>e.id)},'POST',true)
  const link=document.createElement('a')
  link.href=URL.createObjectURL(blob)
  link.download='ghosthttp-'+new Date().toISOString().slice(0,10)+'.har'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),5000)
})
$('#favorites').onclick=()=>{starred=!starred;page=1;list()}
for (const id of ['search','method','status']) $('#'+id).oninput=()=>{page=1;list()}
all('[data-sort]').forEach(el=>el.onclick=()=>{
  const key=el.dataset.sort
  if(sort!==key) {sort=key;direction=1}
  else if(direction===1) direction=-1
  else sort=''
  page=1
  list()
})
$('#pagination').onclick=ev=>{
  const el=ev.target.closest('[data-page]')
  if(el){page=Number(el.dataset.page);selected=undefined;list()}
}
$('#rows').addEventListener('click',guard(async ev=>{
  const row=ev.target.closest('.row')
  if(!row) return
  const id=row.dataset.id
  if (ev.target.closest('button')) {
    await update('bookmark',{id,starred:!state.entries.find(e=>e.id===id).starred})
  } else await select(id,true)
}))
$('#rows').onkeydown=ev=>{
  if(['Enter',' '].includes(ev.key)&&ev.target.classList.contains('row')) {
    ev.preventDefault()
    ev.target.click()
  }
}
document.addEventListener('keydown',ev=>{
  if(modal.open) return
  if(ev.key==='Escape' && inspector.classList.contains('full')) {
    inspector.classList.remove('full')
    renderTab()
  }
  if (['INPUT','SELECT','TEXTAREA'].includes(ev.target.tagName)) return
  if(ev.key==='/' && view!=='compare') {
    ev.preventDefault()
    $(view==='endpoints'?'#route-search':'#search').focus()
  }
  if(!$('#workspace').hidden && ['ArrowUp','ArrowDown'].includes(ev.key) && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
    const index=filtered.findIndex(e=>e.id===selected)+(ev.key==='ArrowDown'?1:-1)
    if (!filtered[index]) return
    ev.preventDefault()
    page=1+Math.floor(index/perPage)
    list()
    select(filtered[index].id)
  }
})
new ResizeObserver(layoutRows).observe($('#rows'))
async function poll() {
  await refresh()
  setTimeout(poll, document.hidden ? 4000 : 1100)
}
poll()
