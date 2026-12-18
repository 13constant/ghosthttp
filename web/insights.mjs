export function percentile(entries, p) {
  const values=entries.map(e=>e.duration).sort((a,b)=>a-b)
  return values[Math.ceil(p*values.length)-1] ?? 0
}

// Keep versions, methods and origins separate. Collapse only whole ID segments.
export function endpoint(entry) {
  const u=new URL(entry.url)
  const path=u.pathname.split('/').map(part=>
    /^(?:\d+|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(part)?':id':part
  ).join('/')
  return {key:entry.method+' '+u.origin+path,method:entry.method,origin:u.origin,path}
}

export function aggregate(entries) {
  const groups=new Map()
  for (const e of entries) {
    const route=endpoint(e)
    if (!groups.has(route.key)) groups.set(route.key,{...route,samples:[],errors:0})
    const g=groups.get(route.key)
    g.samples.push(e)
    if(e.status>=400) g.errors++
  }
  return [...groups.values()].map(g=>({
    ...g,count:g.samples.length, rate:g.errors/g.samples.length,
    p50:percentile(g.samples,.5),p95:percentile(g.samples,.95),
    latest:g.samples.reduce((a,b)=>Date.parse(a.started)>Date.parse(b.started)?a:b)
  }))
}

export function matches(e, search) {
  if(!search) return true
  const text=[e.method,e.url,e.status,e.id,e.traceId,e.requestId,e.failure].join(' ').toLowerCase()
  return search.trim().toLowerCase().split(/\s+/).every(token=>{
    const [,field,value]=token.match(/^(host|method|status|min|trace|id|path):(.+)$/)||[]
    switch (field) {
      case 'host': return new URL(e.url).host.toLowerCase()===value
      case 'path': return new URL(e.url).pathname.toLowerCase().includes(value)
      case 'method': return e.method.toLowerCase()===value
      case 'status': return /^[1-5]xx$/.test(value)?String(e.status)[0]===value[0]:String(e.status)===value
      case 'min': return e.duration>=Number(value)
      case 'trace': return e.traceId?.toLowerCase()===value
      case 'id': return [e.id,e.requestId].some(id=>id?.toLowerCase()===value)
      default: return text.includes(token)
    }
  })
}

export function inWindow(entry, seconds, now=Date.now()) {
  return !seconds || Date.parse(entry.started)>=now-seconds*1000
}

export function asCurl(e) {
  // Quote every argument for a POSIX shell. Never use the captured Host,
  // transfer framing or a credential placeholder as an outgoing header.
  if (e.request.omitted) throw new Error('The request body was omitted from this recording.')
  const quote=value=>"'"+value.replaceAll("'","'\\''")+"'"
  const args=['curl --globoff --request '+quote(e.method)]
  for (const [name,values] of Object.entries(e.request.headers)) {
    if (/^(authorization|cookie|host|content-length|content-encoding|connection|transfer-encoding|proxy-authorization|upgrade|trailer|expect)$/i.test(name)) continue
    for(const value of values) {
      if(!/\[REDACTED\]|%5BREDACTED%5D/i.test(value)) args.push('--header '+quote(name+': '+value))
    }
  }
  if(e.request.body) args.push('--data-raw '+quote(e.request.body))
  args.push('--url '+quote(e.url))
  return args.join(' \\\n  ')
}
