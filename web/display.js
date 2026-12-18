import { icon } from './icons.js'
import { parseJSON } from './diff.mjs'
import { percentile } from './insights.mjs'

export const $ = selector => document.querySelector(selector)
export const all = selector => [...document.querySelectorAll(selector)]
export const esc = text => String(text).replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]))
export const time = date => new Date(date).toLocaleTimeString('en-GB', { hour12:false })
export const ms = duration => (duration > 0 && duration < 1 ? '<1' : Math.round(duration)) + ' ms'
export function size(bytes) {
  if (bytes < 1024) return bytes + ' B'
  return bytes < 1048576 ? (bytes/1024).toFixed(1) + ' KB' : (bytes/1048576).toFixed(1) + ' MB'
}
export function path(url) {
  const u = new URL(url)
  return u.pathname + u.search
}
export const button = (id, name, title) => `<button class="icon" id="${id}" title="${title}" aria-label="${title}">${icon(name)}</button>`
export const empty = (image, title, text='', action='') => `<div class="empty">${icon(image)}<h2>${esc(title)}</h2>${text ? '<p>'+esc(text)+'</p>' : ''}${action}</div>`
export const method = m => `<span class="method ${/^[A-Z]+$/.test(m) ? m : ''}">${esc(m)}</span>`
const messages = {200:'OK',201:'Created',202:'Accepted',204:'No Content',301:'Moved',302:'Found',304:'Not Modified',400:'Bad Request',401:'Unauthorized',403:'Forbidden',404:'Not Found',405:'Not Allowed',409:'Conflict',422:'Unprocessable',429:'Rate Limited',500:'Server Error',502:'Bad Gateway',503:'Unavailable',504:'Timeout'}
export function status(n, full = false) {
  return `<span class="status ${n>=400?'bad':n>=300?'warn':n>=200?'good':'info'}">${n}${full && messages[n] ? '<span class="reason">'+messages[n]+'</span>' : ''}</span>`
}

function spark(values, i, description) {
  if (values.length < 2) return ''
  const min = Math.min(...values), max = Math.max(...values)
  const points = values.map((v,k) => [k*150/(values.length-1), max===min ? 24 : 40-34*(v-min)/(max-min)])
  let d = 'M' + points[0].join(' ')
  for (let j=1; j<points.length; j++) {
    const [x,y] = points[j], [px,py] = points[j-1], mid = (x + px)/2
    d += ` C${mid},${py} ${mid},${y} ${x},${y}`
  }
  return `<svg class="spark" viewBox="0 0 150 50" preserveAspectRatio="none" role="img" aria-label="${description}">
    <title>${description}</title>
    <defs><linearGradient id="g${i}" x1="0" y1="0" x2="0" y2="1">
    <stop stop-color="currentColor" stop-opacity=".26"/><stop offset="1" stop-color="currentColor" stop-opacity=".01"/></linearGradient></defs>
    <path d="${d} V50 H0 Z" fill="url(#g${i})"/>
    <path d="${d}" stroke="currentColor" stroke-width="1.9" fill="none" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>`
}

export function showStats(entries) {
  const sum = (list, fn) => list.reduce((s,e) => s + fn(e),0)
  const failure = e => Number(e.status>=400)
  const n = entries.length
  const recent = entries.slice(0,24).sort((a,b)=>Date.parse(a.started)-Date.parse(b.started))
  const latency = [], rates = [], bytes = [], counts = []
  let rate=0
  for (const [i,e] of recent.entries()) {
    const batch = recent.slice(Math.max(0,i-2),i+1)
    const until = Date.parse(e.started)
    counts.push(recent.slice(0,i+1).filter(r => Date.parse(r.started) >= until-30000).length)
    rate = i===0 ? failure(e) : .75*rate + .25*failure(e)
    rates.push(rate)
    latency.push(sum(batch,r=>r.duration)/batch.length)
    bytes.push(e.size)
  }
  const cards = [
    ['activity','Total requests',n.toLocaleString(),counts,'Requests in the preceding 30 seconds'],
    ['alert','Error rate',n ? (100*sum(entries,failure)/n).toFixed(1)+'%' : '—',rates,'Exponentially weighted share of 4xx and 5xx responses'],
    ['clock','P95 latency',n ? ms(percentile(entries,.95)) : '—',latency,'Recent rolling average duration'],
    ['data','Data received',size(sum(entries,e=>e.size)),bytes,'Recent response bytes']
  ]
  $('#stats').innerHTML = cards.map(([symbol,label,value,points,desc],i) => `<article class="stat">
    <div class="label">${icon(symbol)}${label}</div><strong>${esc(value).replace(/ (\w+)$/, '<small>$1</small>')}</strong>
    ${spark(points,i,desc)}</article>`).join('')
}

function highlight(json) {
  const token = /"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/g
  let output='', at=0
  for (const match of json.matchAll(token)) {
    const s=match[0], end=match.index+s.length
    const kind = s[0] === '"' ? (json[end] === ':' ? 'key':'string') : /^[-0-9]/.test(s) ? 'numeric' : 'literal'
    output += esc(json.slice(at,match.index)) + '<span class="'+kind+'">'+esc(s)+'</span>'
    at=end
  }
  return output + esc(json.slice(at))
}

export function bodyView(msg, raw, full) {
  let text=msg.body, json=false
  try {
    const value=parseJSON(text)
    json=true
    if (!raw && text.length < 150000) {
      const pretty=JSON.stringify(value,null,2)
      if (pretty.length < 400000) text=pretty
    }
  } catch {}
  const large=text.length>400000 || text.split('\n',5001).length>5000
  if (!msg.body) return { html:empty('braces', msg.omitted || 'No body',msg.omitted ? 'The body was omitted from the recording.' : 'This message has no content.'), text:'' }
  const lines = (json ? highlight : esc)
  const code = raw || large ? esc(text) : lines(text).split('\n').map(line=>`<span class="line">${line}</span>`).join('')
  const html=`<div class="toolbar">
    <div class="group"><button id="pretty" class="${raw?'':'active'}">Pretty</button><button id="raw" class="${raw?'active':''}">Raw</button></div>
    <div class="spacer"></div><span class="format">${json?icon('braces')+' JSON':'Text'}</span><span class="divider"></span>
    ${button('copy-body','copy','Copy body')}${button('expand',full?'shrink':'expand',full?'Restore inspector':'Expand inspector')}
    </div><div class="code ${raw||large?'raw':''}"><pre>${code}</pre></div>`
  return {html,text}
}
export function details(title, values) {
  return `<h3>${title}</h3><dl>${Object.entries(values).map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(Array.isArray(v)?v.join('\n'):v)}</dd>`).join('')||'<dt>None</dt>'}</dl>`
}
