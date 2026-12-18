import { $, all, time, method, ms, status, empty, esc } from './display.js'
import { aggregate } from './insights.mjs'
import { icon } from './icons.js'

function bars(samples) {
  const list=samples.slice(0,25).reverse()
  const max=Math.max(1,...list.map(e=>e.duration))
  const rects=list.map((e,i)=>{
    const height=Math.max(2,24*e.duration/max)
    return `<rect x="${i*5}" y="${26-height}" width="3.5" height="${height}" rx="1" class="${e.status>=400?'bad':'good'}" fill="currentColor">
      <title>${time(e.started)} · ${e.status} · ${esc(ms(e.duration))}</title>
    </rect>`
  })
  return `<svg class="distribution" viewBox="0 0 125 28" aria-label="Recent durations scaled to the slowest request for this endpoint">${rects.join('')}</svg>`
}

export function endpoints(openRoute) {
  let entries=[], rank='p95', direction=-1, withErrors=false
  function render(next=entries) {
    entries=next
    const query=$('#route-search').value.toLowerCase().trim()
    const groups=aggregate(entries).filter(g=>(!withErrors||g.errors)&&g.key.toLowerCase().includes(query))
    const value=g=>rank==='latest'?Date.parse(g.latest.started):g[rank]
    groups.sort((a,b)=>direction*(rank==='path'?a.key.localeCompare(b.key):value(a)-value(b)))
    $('#route-count').textContent=groups.length+' routes'+(entries[0]?.demo?' · Sample data':'')
    all('[data-rank]').forEach(el=>{
      el.classList.toggle('sorted',el.dataset.rank===rank)
      el.querySelector('svg')?.remove()
      if (el.dataset.rank===rank) el.insertAdjacentHTML('beforeend',icon(direction<0?'arrowDown':'arrowUp'))
    })
    const rows=$('#endpoint-rows')
    rows.innerHTML=groups.map((g,i)=>`<button class="endpoint-grid service" data-group="${i}" title="Inspect ${esc(g.key)}">
      <span class="route-name">${method(g.method)}<span class="ellipsis"><b>${esc(g.path)}</b><small>${esc(g.origin)}</small></span></span>
      <span>${g.count}</span><span class="${g.rate?'bad':'muted'}">${g.errors} <small>(${Math.round(100*g.rate)}%)</small></span>
      <span>${esc(ms(g.p50))}</span><span class="${g.p95>=500?'warn':''}">${esc(ms(g.p95))}</span>
      ${bars(g.samples)}<span class="muted">${time(g.latest.started)}</span>${icon('chevronRight')}
    </button>`).join('')||empty('layers','No matching endpoints','Try another filter or time range.')
    rows.onclick=ev=>{
      const row=ev.target.closest('[data-group]')
      if(row) openRoute(groups[Number(row.dataset.group)])
    }
  }
  $('#route-search').oninput=()=>render()
  $('#errors-only').onclick=()=>{
    withErrors=!withErrors
    $('#errors-only').setAttribute('aria-pressed',String(withErrors))
    render()
  }
  all('[data-rank]').forEach(el=>el.onclick=()=>{
    const key=el.dataset.rank
    direction=key===rank?-direction:key==='path'?1:-1
    rank=key
    render()
  })
  return render
}

export function timingView(e, findRelated, copy) {
  const phases=[
    ['acquire','Connection','Pool wait, DNS, TCP and TLS'],
    ['send','Send request','Time until the request finished writing'],
    ['wait','Wait for response','Time from sending the request to receiving the first byte'],
    ['receive','Receive response','Time receiving and forwarding the response body']
  ]
  let offset=0
  const rows=e.timings?phases.map(([field,label,hint])=>{
    const duration=e.timings[field]
    const length=duration*100/(e.duration||1)
    const start=offset
    offset+=length
    return `<div class="phase" title="${hint}"><span>${label}</span>
      <svg viewBox="0 0 100 7" preserveAspectRatio="none">
        <rect x="${start}" width="${Math.max(.2,length)}" height="7" rx="0.7" fill="currentColor"/>
      </svg><code>${Number(duration.toFixed(2))} ms</code></div>`
  }).join(''):'<p class="help">Only total latency is available for this interaction.</p>'
  const ids=[['Trace ID',e.traceId,'trace'],['Request ID',e.requestId,'id']].filter(([,id])=>id)
  $('#content').innerHTML=`<div class="scroll timing">
    <div class="inline"><h3>Request timing</h3><div class="spacer"></div><strong>${esc(ms(e.duration))}</strong></div>
    ${e.failure?'<p class="notice">'+esc(e.failure)+'</p>':''}
    <div class="waterfall">${rows}</div>
    <p class="help">${esc(e.response.protocol)}${e.timings?' · '+(e.timings.reused?'Reused connection':'New connection'):''}${e.demo?' · Sample data':''}</p>
    <h3>Correlation</h3>
    ${ids.map(([label,id,field])=>`<div class="identity"><span>${label}</span>
        <div class="inline"><code>${esc(id)}</code>
        <button class="icon" data-copy="${field}" aria-label="Copy ${label}" title="Copy ${label}">${icon('copy')}</button>
        <button class="secondary" data-find="${field}">Find related</button></div></div>`).join('')||
      '<p class="help">No correlation ID was recorded. Send a traceparent, X-Request-ID or X-Correlation-ID header to link related calls.</p>'}
  </div>`
  for (const [,id,field] of ids) {
    $('[data-copy="'+field+'"]').onclick=()=>copy(id)
    $('[data-find="'+field+'"]').onclick=()=>findRelated(field+':'+id)
  }
}
