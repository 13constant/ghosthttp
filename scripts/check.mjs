import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { compare } from '../web/diff.mjs'
import { percentile } from '../web/insights.mjs'

// Offline contract checks share the dashboard's response comparison rules.
// Never send a request or print the contents of a request or response.
function index(har, options) {
  const entries=har?.log?.entries
  if (!Array.isArray(entries)) throw Error('Expected a HAR log with an entries array')
  const groups=new Map()
  for(const {request,response,time} of entries) {
    const u=new URL(request.url)
    if(!['http:','https:'].includes(u.protocol) || !request.method || !Number.isInteger(response.status) ||
        !Number.isFinite(time) || time<0) throw Error('Invalid HTTP entry')
    const path=options['ignore-version'] ? u.pathname.replace(/\/v\d+\//i,'/v*/') : u.pathname
    const label=request.method+' '+(options['ignore-origin']?'':u.origin)+path
    const key=JSON.stringify([label,u.search])
    const content=response.content
    if (!groups.has(key)) groups.set(key,{label,samples:[]})
    if (!content || content.encoding || typeof content.text!=='string' || (content.comment && !content.text) ||
        (!content.text && content.size>0)) throw Error('Expected complete HAR entries with unencoded response text')
    if(content.text && /json/i.test(content.mimeType)) JSON.parse(content.text)
    groups.get(key).samples.push({
      status:response.status,duration:time,
      response:{headers:{'Content-Type':[content.mimeType||'']},body:content.text}
    })
  }
  return groups
}

export function check(before,after,options={}) {
  const baseline=index(before,options)
  const candidate=index(after,options)
  if (!baseline.size) throw Error('Baseline is empty')
  const limit=Number(options['max-p95-ms']??Infinity)
  if (options['max-p95-ms']!==undefined && (!Number.isFinite(limit)||limit<=0)) throw Error('Invalid latency budget')
  const failures=[]
  let compared=0
  for (const [key,{label,samples}] of baseline) {
    const next=candidate.get(key)?.samples||[]
    if(next.length<samples.length) failures.push({endpoint:label,missing:samples.length-next.length})
    const p95=percentile(next,.95)
    if(p95>limit) failures.push({endpoint:label,p95,limit})
    for(let i=0;i<Math.min(samples.length,next.length);i++){
      const result=compare(samples[i],next[i])
      if(result.notes.some(note=>note.includes('deeper than'))) throw Error('Response exceeds comparison depth')
      compared++
      if(result.breaking) failures.push({
        endpoint:label,occurrence:i+1,breaking:result.breaking,
        fields:result.changes.filter(c=>c.risk).map(({path,label})=>({path,change:label}))
      })
    }
  }
  return {compared,failures}
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const {values,positionals}=parseArgs({allowPositionals:true,options:{
      'ignore-version':{type:'boolean'},'ignore-origin':{type:'boolean'},'max-p95-ms':{type:'string'}
    }})
    if(positionals.length!==2) throw Error('Expected two HAR paths')
    const [before,after]=await Promise.all(positionals.map(async file=>JSON.parse(await readFile(file,'utf8'))))
    const result=check(before,after,values)
    console.log(JSON.stringify(result,null,2))
    if(result.failures.length)process.exitCode=1
  } catch {
    console.error('Usage: node scripts/check.mjs baseline.har candidate.har [--ignore-version] [--ignore-origin] [--max-p95-ms 500]')
    console.error('Provide a nonempty baseline and complete GhostHTTP archives with valid, unencoded response data.')
    process.exitCode=2
  }
}
