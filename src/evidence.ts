import { proseText } from './runtime.js'

/** Local text evidence, computed over the same eligible snapshot as cosine search.
 * No second vector model, changes to diary IDs or persistent full text index. */
export type Evidence = { bm25: number; terms: Map<string, number>; rarePhrase: boolean }

const common = new Set('现在 当前 最新 目前 这个 那个 一下 怎么 怎样 什么 哪些 为什么 能否 是否 已经 时候 多少 一样 还有 可以 我们 需要 没有'.split(' '))

function termsOf(query: string) {
  const terms = new Set<string>()
  for (const token of query.toLowerCase().replace(/为什么|什么时候|什么|怎么|哪些|多少|怎样|现在|当前|这个|其他人|已经|的时候/g, ' ').match(/[\p{Script=Han}]+|[a-z0-9]+(?:[._-][a-z0-9]+)*/gu) ?? []) {
    if (!/^\p{Script=Han}/u.test(token)) {
      if (token.length > 1) terms.add(token)
    } else {
      for (const width of [2, 3]) {
        for (let i = 0; i + width <= token.length; i++) {
          const term = token.slice(i, i + width)
          if (!common.has(term)) terms.add(term)
        }
      }
    }
  }
  return [...terms].slice(-96)
}

export function textEvidence(query: string, chunks: { id: number; content: string }[]) {
  const docs = chunks.map(c => ({ id: c.id, text: c.content.toLowerCase() }))
  const avg = docs.reduce((sum, d) => sum + d.text.length, 0) / docs.length || 1
  const out = new Map<number, Evidence>()
  for (const term of termsOf(query)) {
    const hits = docs.filter(d => d.text.includes(term))
    const idf = Math.log(1 + (docs.length - hits.length + 0.5) / (hits.length + 0.5))
    for (const d of hits) {
      let tf = 0
      for (let i = d.text.indexOf(term); i >= 0; i = d.text.indexOf(term, i + term.length)) tf++
      const bm25 = idf * (2.2 * tf) / (tf + 1.2 * (0.25 + 0.75 * d.text.length / avg))
      let e = out.get(d.id)
      if (!e) {
        e = { bm25: 0, terms: new Map(), rarePhrase: false }
        out.set(d.id, e)
      }
      e.terms.set(term, idf)
      e.bm25 += bm25
      if (term.length >= 3 && hits.length <= docs.length / 20) e.rarePhrase = true
    }
  }
  return out
}

export function wantsCurrent(query: string) {
  return /现在|当前|最新|目前|现行|现役|如今|\b(?:latest|current|now)\b/i.test(query)
    && !/以前|当时|最早|历史|旧版|之前|\bv?\d+\.\d+|previous|original/i.test(query)
}

/** Leave raw/native scores inspectable. The two independent signals saturate,
 * so neither repeated terms nor an unrelated recent entry can dominate. */
export function evidenceBonus(e: Evidence | undefined, covered?: Set<string>) {
  if (!e) return 0
  let strongest = 0
  let novel = 0
  let total = 0
  for (const [term, weight] of e.terms) {
    if (!covered?.has(term)) {
      novel += weight
      if (!/^\d+$/.test(term)) strongest = Math.max(strongest, weight)
    }
    total += weight
  }
  // Do not promote a build number, timestamp or digest on numeric substrings alone.
  if (!total || ![...e.terms.keys()].some(t => !/^\d+$/.test(t))) return 0
  // Prefer a second, specific clue over repeating an already covered phrase.
  const distinct = covered?.size && e.terms.size >= 3 ? Math.max(0, 1 - Math.exp(3 - strongest)) : 0
  return 0.20 * (e.bm25 / (e.bm25 + 6)) * (0.5 + 0.5 * novel / total) + 0.08 * distinct
}

/** Query-aware passage for a long entry. Always return a contiguous quotation. */
export function passage(body: string, evidence: Evidence | undefined, width: number) {
  const text = proseText(body)
  if (text.length <= width || !evidence) return text.slice(0, width) + (text.length > width ? '…' : '')
  const lower = text.toLowerCase()
  let best = 0
  let score = 0
  const last = text.length - width
  for (let i = 0; ; i = Math.min(last, i + Math.max(1, Math.floor(width / 2)))) {
    const part = lower.slice(i, i + width)
    let value = 0
    for (const [term, weight] of evidence.terms) if (part.includes(term)) value += weight
    if (value > score) { best = i; score = value }
    if (i === last) break
  }
  return (best ? '…' : '') + text.slice(best, best + width) + (best < last ? '…' : '')
}
