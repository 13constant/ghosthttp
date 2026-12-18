// Keep identifiers beyond Number.MAX_SAFE_INTEGER exact in modern browsers.
export function parseJSON(text) {
  return JSON.parse(text, (key, value, context) => {
    if (typeof value === 'number' && context?.source && JSON.rawJSON &&
        (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value))) {
      return JSON.rawJSON(context.source)
    }
    return value
  })
}
const kind = value => value === null ? 'null' : Array.isArray(value) ? 'array' : JSON.isRawJSON?.(value) ? 'number' : typeof value
const mime = response => (response.headers['Content-Type']?.[0] || '').split(';')[0].trim().toLowerCase()
const secret = '[REDACTED]'
const fieldPath = (base, key) => /^[a-zA-Z_$][\w$]*$/.test(key) ? base + '.' + key : base + '[' + JSON.stringify(key) + ']'

// This compares observed examples. Array membership is data, while a removed
// object property or a changed type can break a consumer.
export function compare(a, b) {
  const risks = [], ordinary = [], notes = new Set()
  let breaking = 0, total = 0
  function add(label, path, before, after, risk = false) {
    if (risk) breaking++
    total++
    const list=risk ? risks : ordinary
    if (list.length < 500) list.push({ label, path, before, after, risk })
  }
  function walk(left, right, path, depth = 0) {
    if (left === right) return
    if (JSON.isRawJSON?.(left) && JSON.isRawJSON?.(right) && left.rawJSON===right.rawJSON) return
    if (left === secret || right === secret) {
      notes.add('Redacted values were skipped.')
      return
    }
    if (depth > 100) {
      notes.add('Fields deeper than 100 levels were skipped.')
      return
    }
    if (kind(left) !== kind(right)) {
      add('Type changed', path, left, right, true)
    } else if (Array.isArray(left)) {
      if (left.length !== right.length) add('Length changed', path + '.length', left.length, right.length)
      for (let i = 0; i < Math.min(left.length, right.length); i++) {
        walk(left[i], right[i], path + '[' + i + ']', depth + 1)
      }
    } else if (kind(left) === 'object') {
      for (const key of Object.keys(left)) {
        const next = fieldPath(path, key)
        if (!Object.hasOwn(right, key)) add('Removed', next, left[key], undefined, true)
        else walk(left[key], right[key], next, depth + 1)
      }
      for (const key of Object.keys(right)) {
        if (!Object.hasOwn(left, key)) add('Added', fieldPath(path, key), undefined, right[key])
      }
    } else {
      add('Value changed', path, left, right)
    }
  }
  if (a.status !== b.status) add('Status changed', 'HTTP status', a.status, b.status, true)
  const x = a.response, y = b.response
  if (mime(x) !== mime(y)) add('Media type', 'Content-Type', mime(x), mime(y), Boolean(mime(x)))
  if (x.omitted || y.omitted) {
    notes.add('A body was omitted. Only status and media type were compared.')
  } else if (x.body !== y.body) {
    if (!y.body || !x.body) {
      add(y.body ? 'Body added' : 'Body removed', '$', x.body || undefined, y.body || undefined, !y.body)
    } else {
      try {
        walk(parseJSON(x.body), parseJSON(y.body), '$')
      } catch {
        add('Text changed', '$', x.body, y.body)
      }
    }
  }
  const changes = risks.concat(ordinary).slice(0,500)
  if (total > changes.length) notes.add('Showing 500 changes, with potential breaks first.')
  return { changes, breaking, total, notes: [...notes] }
}
