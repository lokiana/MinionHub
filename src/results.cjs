// Older cards recorded the worker's delivery as a comment, followed by the
// office starting a review. A clarification or an interrupted run is not a delivery.
function resultVersions(task) {
  const batches = new Map()
  for (const file of task.outputs || []) {
    const id = file.batchId || file.id
    if (!batches.has(id)) batches.set(id, [])
    batches.get(id).push(file)
  }
  const versions = []
  let candidate
  for (const comment of task.comments || []) {
    if (comment.result) {
      const { batchId, request, body, summaryOnly, imageBase, referenceFileIds } = comment.result
      versions.push({ id: comment.id, commentId: comment.id, time: comment.time, author: comment.author,
        ...(referenceFileIds!=null && {referenceFileIds}),
        request, body, summaryOnly, ...(imageBase && { imageBase }), capturedAt: comment.result.capturedAt, files: batches.get(batchId) || [] })
      batches.delete(batchId)
    } else if (candidate && comment.author === 'Офис' && comment.text.startsWith('Агент проверяет результат:')) {
      versions.push({ id: candidate.id, commentId: candidate.id, author: candidate.author,
        time: candidate.time, body: candidate.text, files: [], legacy: true })
    }
    if (comment.author !== 'Офис' || !comment.text.startsWith('Изменены файлы проекта:')) {
      candidate = comment.agentId && comment.source!=='admin-chat' && !comment.outcome && !comment.result ? comment : null
    }
  }
  // Old file batches have no reliable link to a particular comment or date.
  const archived = [...batches].map(([id, files]) => ({ id, files }))
  const linked = archived.length ? versions.filter(v => !v.legacy || task.kind === 'code') : versions
  return [...archived, ...linked]
}

function followUpItems(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/)
  const title = value => value.trim().replace(/\*\*|__/g, '').replace(/\s+#+$/, '').slice(0, 180)
  const numbered = lines.flatMap((line, index) => {
    const match = /^(?:#{2,6}\s+)?\s{0,3}\d+[.)]\s+(.+)/.exec(line)
    return match ? [{ index, label: match[1] }] : []
  })
  const headings = lines.flatMap((line, index) => {
    const match = /^#{2,6}\s+(.+)$/.exec(line)
    return match ? [{ index, label: match[1] }] : []
  })
  if (numbered.length > 1 || headings.length > 1) {
    const entries = numbered.length > 1 ? numbered : headings
    return entries.map(({ index, label }, i) => {
      const [name, ...parts] = label.split(/\s+[—–-]\s+/)
      const tail = lines.slice(index + 1, entries[i + 1]?.index ?? lines.length)
      const end = tail.findIndex(line => /^#{1,6}\s/.test(line))
      const detail = [parts.join(' — '), ...tail.slice(0, end < 0 ? tail.length : end)].join('\n').trim()
      return { title: title(name), description: detail }
    }).filter(item => item.title)
  }
  const rows = lines.filter(line => /^\s*\|.*\|\s*$/.test(line)).map(line => line.trim().slice(1, -1).split('|').map(cell => cell.trim()))
  const divider = rows.findIndex(row => row.every(cell => /^:?-{3,}:?$/.test(cell)))
  if (divider > 0) return rows.slice(divider + 1).filter(row => row.length === rows[divider].length).map(row => {
    if (/^\d+$/.test(row[0])) row.shift()
    return { title: title(row[0] || ''), description: row.slice(1).filter(Boolean).join(' · ') }
  }).filter(item => item.title)
  return lines.flatMap(line => {
    const match = /^[-*+]\s+(\S.*)$/.exec(line)
    if (!match) return []
    const [name, ...parts] = match[1].split(/\s+[—–-]\s+/)
    return [{ title: title(name), description: parts.join(' — ') }]
  }).filter(item => item.title)
}

module.exports = { resultVersions, followUpItems }
