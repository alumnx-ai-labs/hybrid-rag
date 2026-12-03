import { useEffect, useRef, useState } from 'react'

const api = async (url, opts) => {
  const r = await fetch(url, opts)
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.detail || r.statusText)
  return j
}

/* ---------- file rules (keep in sync with RULES in backend/main.py) ---------- */
const MB = 1024 * 1024
const LIMITS = { // ext: [kind, max MB, max seconds]
  txt: ['text', 1], pdf: ['text', 10],
  png: ['image', 5], jpg: ['image', 5], jpeg: ['image', 5], webp: ['image', 5],
  mp3: ['audio', 10, 60], wav: ['audio', 10, 60], mp4: ['video', 20, 30],
}
const MAX_PER_KIND = 20
const ACCEPT = Object.keys(LIMITS).map(e => '.' + e).join(',')
const extOf = name => (name.includes('.') ? name.split('.').pop().toLowerCase() : '')

const mediaSeconds = file => new Promise(resolve => {
  const el = document.createElement(LIMITS[extOf(file.name)][0] === 'video' ? 'video' : 'audio')
  const url = URL.createObjectURL(file)
  const done = v => { URL.revokeObjectURL(url); resolve(v) }
  el.preload = 'metadata'
  el.onloadedmetadata = () => done(el.duration)
  el.onerror = () => done(null) // let the server decide
  el.src = url
})

// returns '' if the file is fine, otherwise a clear message
async function checkFile(f) {
  const L = LIMITS[extOf(f.name)]
  if (!L) return `${f.name}: type .${extOf(f.name) || '?'} is not allowed. Use TXT, PDF, PNG, JPG, WEBP, MP3, WAV or MP4.`
  if (f.size > L[1] * MB) return `${f.name}: ${(f.size / MB).toFixed(1)} MB is over the ${L[1]} MB limit for .${extOf(f.name)} files.`
  if (L[2]) {
    const s = await mediaSeconds(f)
    if (s && s > L[2]) return `${f.name}: ${Math.round(s)}s is longer than the ${L[2]}s limit for .${extOf(f.name)} files.`
  }
  return ''
}

const KIND_COLOR = { text: '#8b8d98', image: '#8e4ec6', audio: '#f76808', video: '#e5484d' }
const fileKind = d => {
  if (d.kind === 'text') return extOf(d.name) === 'pdf' ? ['PDF', '#e5484d'] : ['TXT', '#8b8d98']
  return [d.kind.toUpperCase().slice(0, 3), KIND_COLOR[d.kind]]
}

// minimal rich text: paragraphs, bullet lists, **bold**, and [n] citations rendered as source chips
function Rich({ text, sources = [], onCite }) {
  const why = (src, n) => {
    let t = `Source ${n}: rank ${n} of ${sources.length} retrieved chunks.`
    if (src.rank != null)
      t += `\n\nVector rank: ${src.vector_rank ? '#' + src.vector_rank : 'not retrieved'}` +
           `\nBM25 rank: ${src.keyword_rank ? '#' + src.keyword_rank : 'not retrieved'}`
    return t
  }
  const cite = (nums, key) => nums.map((n, k) => {
    const src = sources[n - 1]
    if (!src) return <span key={key + '-' + k}>[{n}]</span>
    return (
      <button key={key + '-' + k} type="button" className="cite" onClick={() => onCite?.(n - 1)}
        title={`${why(src, n)}\n\nFile: ${src.doc}\nClick to inspect the chunk`}>
        Source {n}
      </button>
    )
  })
  const inline = s => s.split(/(\*\*[^*]+\*\*|\[\d+(?:\s*,\s*\d+)*\])/g).map((p, i) => {
    if (p.startsWith('**') && p.endsWith('**')) return <strong key={i}>{p.slice(2, -2)}</strong>
    const m = p.match(/^\[(\d+(?:\s*,\s*\d+)*)\]$/)
    return m ? cite(m[1].split(',').map(x => parseInt(x, 10)), i) : p
  })
  return text.split(/\n{2,}/).map((block, i) => {
    const lines = block.split('\n')
    if (lines.every(l => /^\s*[-*]\s+/.test(l)))
      return <ul key={i}>{lines.map((l, j) => <li key={j}>{inline(l.replace(/^\s*[-*]\s+/, ''))}</li>)}</ul>
    return <p key={i}>{lines.map((l, j) => <span key={j}>{inline(l)}{j < lines.length - 1 && <br />}</span>)}</p>
  })
}

const Icon = {
  upload: <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 16V4m0 0L7 9m5-5l5 5M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3" /></svg>,
  search: <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4-4" /></svg>,
  plus: <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>,
  clip: <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 11.5l-8.6 8.6a5 5 0 01-7-7l8.6-8.6a3.3 3.3 0 014.7 4.7l-8.6 8.6a1.7 1.7 0 01-2.4-2.4l7.9-7.9" /></svg>,
  play: <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>,
  note: <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18V5l12-2v13M9 18a3 3 0 11-6 0 3 3 0 016 0zm12-2a3 3 0 11-6 0 3 3 0 016 0z" /></svg>,
  send: <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14m0 0l-6-6m6 6l-6 6" /></svg>,
  trash: <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 12a1 1 0 001 1h8a1 1 0 001-1l1-12M9 7V4h6v3" /></svg>,
}

/* ---------- sidebar ---------- */
const Thumb = ({ d, onDel }) => (
  <div className="tile">
    <a className="tile-img" href={d.url} target="_blank" rel="noreferrer" title={d.name}>
      {d.kind === 'image'
        ? <img src={d.url} alt={d.name} loading="lazy" />
        : <><video src={d.url + '#t=0.1'} preload="metadata" muted playsInline /><span className="playbadge">{Icon.play}</span></>}
    </a>
    <div className="tile-cap">
      <span className="tile-name" title={d.name}>{d.name}</span>
      <span className="tile-tag" title="Chunking used for this file">{shortOf(d)}</span>
    </div>
    <button className="tile-del" onClick={() => onDel(d.id)} title="Remove">{Icon.trash}</button>
  </div>
)

const SHORT = { whole: 'Whole', caption: 'Caption', describe: 'Describe', ocr: 'OCR', fixed: 'Fixed', recursive: 'Recursive',
  structure: 'Structure', parent_child: 'Parent/child', silence: 'Silence', transcript: 'Transcript', overlap: 'Overlap', scene: 'Scenes' }
const shortOf = d => (SHORT[d.strategy] || (d.kind === 'text' ? 'Fixed' : 'Whole')) + (d.kind !== 'text' && d.chunks > 1 ? ' · ' + d.chunks + ' parts' : '')
const PICK_LABELS = { text: 'Text & PDF', image: 'Image', audio: 'Audio', video: 'Video' }
const stratLabel = (all, kind, id) => all[kind]?.find(s => s.id === id)?.label

function Sidebar({ health }) {
  const [docs, setDocs] = useState([])
  const [busy, setBusy] = useState(false)
  const [errs, setErrs] = useState([])
  const [drag, setDrag] = useState(false)
  const [all, setAll] = useState({})
  const [pick, setPick] = useState(() => {
    try { return JSON.parse(localStorage.getItem('pick')) || {} } catch { return {} }
  })
  const [caption, setCaption] = useState('')
  const input = useRef()

  const load = () => api('/api/docs').then(setDocs).catch(e => setErrs([e.message]))
  useEffect(() => {
    load(); api('/api/strategies').then(setAll).catch(() => {})
    // keep the list current: files can be added from elsewhere (another tab, a script)
    const t = setInterval(load, 8000)
    window.addEventListener('focus', load)
    return () => { clearInterval(t); window.removeEventListener('focus', load) }
  }, [])
  const chosen = k => pick[k] || all[k]?.[0]?.id
  const choose = (k, v) => setPick(p => { const n = { ...p, [k]: v }; localStorage.setItem('pick', JSON.stringify(n)); return n })

  const upload = async picked => {
    const files = [...picked]
    if (!files.length) return
    setErrs([])
    if (files.length > MAX_PER_KIND) return setErrs([`Pick at most ${MAX_PER_KIND} files at a time.`])
    const problems = [], good = []
    const have = {}
    docs.forEach(d => { have[d.kind] = (have[d.kind] || 0) + 1 })
    for (const f of files) {
      const msg = await checkFile(f)
      const kind = LIMITS[extOf(f.name)]?.[0]
      if (msg) problems.push(msg)
      else if (kind === 'image' && chosen('image') === 'caption' && !caption.trim()) problems.push(`${f.name}: type a caption first (Image + caption).`)
      else if ((have[kind] || 0) >= MAX_PER_KIND) problems.push(`${f.name}: you already have ${MAX_PER_KIND} ${kind} files. Remove one first.`)
      else { good.push(f); have[kind] = (have[kind] || 0) + 1 }
    }
    if (good.length) {
      setBusy(true)
      const fd = new FormData()
      good.forEach(f => fd.append('files', f))
      ;['text', 'image', 'audio', 'video'].forEach(k => fd.append(k + '_strategy', chosen(k) || ''))
      fd.append('caption', caption)
      try {
        const r = await api('/api/docs', { method: 'POST', body: fd })
        r.errors.forEach(e => problems.push(e.message))
      } catch (e) { problems.push(e.message) }
      setBusy(false)
      await load()
    }
    setErrs(problems)
  }
  const del = id => api('/api/docs/' + id, { method: 'DELETE' }).then(load)

  const of = k => docs.filter(d => d.kind === k)
  const images = of('image'), videos = of('video'), audios = of('audio'), texts = of('text')
  const tag = d => stratLabel(all, d.kind, d.strategy)

  return (
    <aside className="side">
      <div className="side-head">
        <h2>Knowledge base</h2>
        <span className="count">{docs.length} file{docs.length === 1 ? '' : 's'}</span>
      </div>

      <div className={'drop' + (drag ? ' on' : '') + (busy ? ' busy' : '')}
        onClick={() => !busy && input.current.click()}
        onDragOver={e => { e.preventDefault(); setDrag(true) }}
        onDragLeave={() => setDrag(false)}
        onDrop={e => { e.preventDefault(); setDrag(false); upload(e.dataTransfer.files) }}>
        {busy ? <div className="spinner" /> : Icon.upload}
        <strong>{busy ? 'Chunking, embedding & uploading…' : 'Upload files'}</strong>
        <small>Text, PDF, images, audio, video</small>
        <input ref={input} type="file" multiple hidden accept={ACCEPT}
          onChange={e => { upload(e.target.files); e.target.value = '' }} />
      </div>

      <div className="next" title="Strategies are chosen when a file is added. Existing files keep theirs.">
        <b>Next files use</b>
        {['text', 'image', 'audio', 'video'].map(k => (
          <div key={k} className="next-row"><span>{PICK_LABELS[k]}</span><em>{stratLabel(all, k, chosen(k)) || '…'}</em></div>
        ))}
      </div>

      <details className="fold">
        <summary>Chunking strategy</summary>
        {Object.keys(PICK_LABELS).map(k => (
          <label key={k} className="strat">
            <span>{PICK_LABELS[k]}</span>
            <select value={chosen(k) || ''} onChange={e => choose(k, e.target.value)}>
              {(all[k] || []).map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
            <small>{all[k]?.find(s => s.id === chosen(k))?.desc}</small>
            {k === 'image' && chosen('image') === 'caption' &&
              <input className="cap" value={caption} onChange={e => setCaption(e.target.value)} placeholder="Caption, e.g. Red running shoe, size 9" />}
          </label>
        ))}
        <p className="hint"><b>Changing a strategy only affects files you add afterwards.</b> Files already in the list keep how they were chunked (shown under each file). To re-chunk a file, remove it and add it again.</p>
      </details>

      <details className="fold">
        <summary>Limits</summary>
        <ul className="rules">
          <li>TXT up to 1 MB · PDF up to 10 MB, 50 pages</li>
          <li>PNG, JPG, WEBP up to 5 MB</li>
          <li>MP3, WAV up to 10 MB, 60 s</li>
          <li>MP4 up to 20 MB, 30 s</li>
          <li>Up to {MAX_PER_KIND} files of each type</li>
          <li>Files are public and deleted after 7 days</li>
        </ul>
      </details>
      {health.s3 === false && <div className="err">S3 is not set up yet. Add the AWS keys to backend/.env and restart the backend.</div>}
      {errs.length > 0 && <div className="err">{errs.map((m, i) => <div key={i}>{m}</div>)}</div>}

      <div className="lists">
        {images.length > 0 && <>
          <h4>Images</h4>
          <div className="grid">{images.map(d => <Thumb key={d.id} d={d} onDel={del} />)}</div>
        </>}
        {videos.length > 0 && <>
          <h4>Videos</h4>
          <div className="grid">{videos.map(d => <Thumb key={d.id} d={d} onDel={del} />)}</div>
        </>}
        {audios.length > 0 && <>
          <h4>Audio</h4>
          <ul className="docs">{audios.map(d => (
            <li key={d.id} className="aud">
              <div className="aud-top">
                <span className="fname" title={d.name}>{d.name}<small>Chunking: {tag(d) || 'Whole file'}{d.chunks > 1 ? ` · ${d.chunks} parts` : ''}</small></span>
                <button className="icon-btn" onClick={() => del(d.id)} title="Remove">{Icon.trash}</button>
              </div>
              <audio controls preload="none" src={d.url} />
            </li>))}
          </ul>
        </>}
        {texts.length > 0 && <>
          <h4>Documents</h4>
          <ul className="docs">{texts.map(d => (
            <li key={d.id}>
              <a className="fname" href={d.url || undefined} target="_blank" rel="noreferrer" title={d.name}>{d.name}
                <small>Chunking: {tag(d) || 'Fixed-size'} · {d.chunks} chunk{d.chunks === 1 ? '' : 's'}</small></a>
              <button className="icon-btn" onClick={() => del(d.id)} title="Remove">{Icon.trash}</button>
            </li>))}
          </ul>
        </>}
        {!docs.length && <div className="empty">Nothing here yet.</div>}
      </div>
    </aside>
  )
}

/* ---------- source helpers (plain-language explanations) ---------- */
const words = q => (q.toLowerCase().match(/[a-z0-9][a-z0-9-]{2,}/g) || [])
  .filter(w => !['what', 'the', 'and', 'for', 'who', 'how', 'does', 'did', 'was', 'are', 'its', 'with', 'from', 'that', 'this', 'which', 'when', 'where'].includes(w))

// the line of the passage that best matches the question (so you can see WHY it was picked)
function bestLine(text, question) {
  const ws = words(question)
  let lines = text.split('\n').map(l => l.trim()).filter(l => l && !/^[|\s:-]+$/.test(l))
  if (!lines.length) return ''
  if (lines[0].startsWith('|') && lines.length > 1) lines = lines.slice(1) // table chunk: skip the repeated header row
  let best = lines[0], score = -1
  lines.forEach(l => {
    const low = l.toLowerCase()
    const sc = ws.filter(w => low.includes(w)).length
    if (sc > score) { best = l; score = sc }
  })
  return best.replace(/\s*\|\s*/g, '  ·  ').replace(/^\s*·\s*|\s*·\s*$/g, '').slice(0, 220)
}

function Marked({ text, question }) {
  const ws = words(question).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (!ws.length || !text) return text
  return text.split(new RegExp('(' + ws.join('|') + ')', 'gi')).map((p, i) =>
    ws.some(w => new RegExp('^' + w + '$', 'i').test(p)) ? <mark key={i}>{p}</mark> : p)
}

const ordinal = n => n + (['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) ? 0 : (n % 10 < 4 ? n % 10 : 0)])

function reason(s) {
  if (s.via === 'both') return {
    tone: 'strong', label: 'Vector + BM25',
    detail: `Retrieved by both retrievers (vector rank #${s.vector_rank}, BM25 rank #${s.keyword_rank}) and fused with weighted Reciprocal Rank Fusion.`,
  }
  if (s.via === 'keyword') return {
    tone: 'words', label: 'BM25 only',
    detail: `Retrieved by BM25 keyword search only (rank #${s.keyword_rank}). Vector search did not return it above the similarity threshold.`,
  }
  if (s.via === 'vector') return {
    tone: 'meaning', label: 'Vector only',
    detail: `Retrieved by vector search only (rank #${s.vector_rank}). No BM25 term match.`,
  }
  return {
    tone: 'meaning', label: `cos ${s.score.toFixed(3)}`,
    detail: `Cosine similarity ${s.score.toFixed(3)} between the query embedding and the chunk embedding.`,
  }
}

/* ---------- media results ---------- */
const clock = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`
function MediaGrid({ items }) {
  return (
    <div className="media">
      <div className="media-title">Media results</div>
      <div className="media-grid">
        {items.map(m => {
          const part = m.start != null && m.strategy && m.strategy !== 'whole'
          const src = part ? `${m.url}#t=${m.start},${m.end}` : m.url
          return (
            <figure key={m.id} className={'mi ' + m.kind}>
              {m.kind === 'image' && <a href={m.url} target="_blank" rel="noreferrer"><img src={m.url} alt={m.doc} loading="lazy" /></a>}
              {m.kind === 'video' && <video src={src} controls preload="metadata" playsInline />}
              {m.kind === 'audio' && <audio src={src} controls preload="none" />}
              <figcaption>
                <span title={m.doc}>{m.doc}</span>
                <b>cos {m.score.toFixed(3)}</b>
              </figcaption>
              <div className="mi-sub">Chunking: {SHORT[m.strategy] || (m.kind === 'text' ? 'Fixed' : 'Whole')}{part ? ` · plays ${clock(m.start)}–${clock(m.end)}` : ''}</div>
              {m.caption && <div className="mi-sub clip2" title={m.caption}>{m.caption}</div>}
            </figure>
          )
        })}
      </div>
    </div>
  )
}

/* ---------- chat panel ---------- */
function Turn({ t, accent }) {
  const { res } = t
  const [openSrcs, setOpenSrcs] = useState(false)
  const [openIdx, setOpenIdx] = useState(null)
  const showSource = i => {
    setOpenSrcs(true); setOpenIdx(i)
    setTimeout(() => document.getElementById(`src-${t.id}-${i}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 60)
  }
  return (
    <div className="turn">
      <div className="q"><span>{t.preview && <img className="q-img" src={t.preview} alt="" />}{t.attach && <i className="q-tag">Find similar to</i>}{t.question}</span></div>
      <div className="a">
        <div className="avatar" style={{ background: accent }}>AI</div>
        <div className="a-body">
          {t.loading && <div className="typing"><i /><i /><i /></div>}
          {t.err && <div className="err">{t.err}</div>}
          {res && <>
            <div className="answer"><Rich text={res.answer} sources={res.sources} onCite={showSource} /></div>
            {res.media?.length > 0 && <MediaGrid items={res.media} />}
            <div className="meta">
              {Object.entries(res.engines || {}).map(([k, v]) => (
                <span key={k} className={'chip ' + (v.includes('fallback') ? 'warn' : 'ok')} title={v}>
                  {k === 'vector' ? 'Vector' : 'BM25'}: {v}
                </span>
              ))}
            </div>
            {res.sources.length > 0 && <details className="srcs" open={openSrcs} onToggle={e => setOpenSrcs(e.currentTarget.open)}>
              <summary>{res.sources.length} chunks retrieved · ranked by {res.engines?.keyword ? 'RRF score' : 'cosine similarity'} · click to inspect</summary>
              {res.sources.map((s, i) => (
                <details key={s.id} id={`src-${t.id}-${i}`} className="src" open={openIdx === i}
                  onToggle={e => { if (e.currentTarget.open) setOpenIdx(i); else if (openIdx === i) setOpenIdx(null) }}>
                  <summary>
                    <div className="src-top">
                      <span className="n" title="Rank">{s.rank ?? i + 1}</span>
                      <span className="doc">{s.doc}</span>
                      <span className="src-strat" title="Chunking strategy of this file">{SHORT[s.strategy] || 'Fixed'}</span>
                      <b className={'why ' + reason(s).tone}>{reason(s).label}</b>
                    </div>
                    <div className="peek"><Marked text={bestLine(s.text, t.question)} question={t.question} /></div>
                  </summary>
                  <div className="why-detail">{reason(s).detail}</div>
                  <pre>{s.text}</pre>
                </details>
              ))}
            </details>}
          </>}
        </div>
      </div>
    </div>
  )
}

function Panel({ title, subtitle, badge, accent, endpoint, ask }) {
  const [turns, setTurns] = useState([])
  const bottom = useRef()

  useEffect(() => {
    if (!ask.n) return
    const id = ask.n
    const patch = p => setTurns(ts => ts.map(t => (t.id === id ? { ...t, ...p } : t)))
    setTurns(ts => [...ts, { id, question: ask.question, preview: ask.preview, attach: !!ask.promise, loading: true }])
    // a file search is run once by <App/> and shared by both panels; a text question goes to this panel's endpoint
    ;(ask.promise || api(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: ask.question }),
    })).then(res => patch({ res, loading: false }))
      .catch(e => patch({ err: e.message, loading: false }))
  }, [ask.n])

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }) }, [turns])

  return (
    <section className="panel" style={{ '--accent': accent }}>
      <header>
        <div className="title">
          <span className="dot" />
          <div><h3>{title}</h3><p>{subtitle}</p></div>
        </div>
        <div className="head-right">
          <span className="badge">{badge}</span>
          {turns.length > 0 && <button className="ghost" onClick={() => setTurns([])}>Clear</button>}
        </div>
      </header>
      <div className="body">
        {!turns.length && (
          <div className="blank">
            <div className="blank-ico">{Icon.search}</div>
            <p>Ask a question, or attach a file to find similar ones.</p>
            <small>Try “show me a cat” or open the Sample questions tab.</small>
          </div>
        )}
        {turns.map(t => <Turn key={t.id} t={t} accent={accent} />)}
        <div ref={bottom} />
      </div>
    </section>
  )
}

/* ---------- sample questions tab ---------- */
// Every card was run against a knowledge base built only from learner_pack/ (results noted in "What to observe").
const TAGS = { win: 'Hybrid wins', rank: 'Hybrid ranks higher', tie: 'Both answer', fail: 'Both struggle', ok: 'Works, with a caveat', oos: 'Out of scope', chunk: 'Chunking', media: 'Media', file: 'Query by file' }
const SAMPLES = [
  { group: 'Exact identifiers: Hybrid wins', blurb: 'Part numbers, incident IDs and error codes carry little semantic content, so their embeddings are weak. BM25 matches the exact token. In our run Traditional failed all three; Hybrid answered all three.', items: [
    { tag: 'win', q: 'What is the unit price of part BLT-4061-D?', a: 'USD 2.57 (Bolt size L, Orsini Works)', needs: '1_documents/2_parts_catalog.pdf',
      see: 'Traditional answers that the context does not include BLT-4061-D: the chunk with that row was not in its top 5. In Hybrid the same chunk is vector rank 17 but BM25 rank 1, so RRF puts it first. Hover the Source chip to see both ranks.' },
    { tag: 'win', q: 'What was the root cause of incident INC-2026-0101?', a: 'A bad deploy that was rolled back (billing-api, SEV1)', needs: '1_documents/3_incident_log.pdf',
      see: 'Traditional retrieves other incident ranges (it lists INC-2026-0001 to 0007, 0015 to 0021 …) because every log chunk looks alike to the embedding. Hybrid: the right chunk is vector rank 6, BM25 rank 1.' },
    { tag: 'win', q: 'Which incident had error ERR-6771, and how was it resolved?', a: 'INC-2026-0140, resolved by tuning the retry policy', needs: '1_documents/3_incident_log.pdf',
      see: 'A reverse lookup by error code. Traditional reports that no incident has ERR-6771. Hybrid finds it through BM25 and the LLM answers with the incident, service and fix.' },
  ] },
  { group: 'Same answer, different ranking', blurb: 'Both panels answer correctly, but the evidence sits at different ranks. With a smaller top-k, the lower rank would be lost.', items: [
    { tag: 'rank', q: 'Who supplies part BLT-4166-D, and what is its lead time?', a: 'Brightline Parts, 3 days', needs: '1_documents/2_parts_catalog.pdf',
      see: 'Traditional cites Source 4; Hybrid cites Source 1 (tag "Vector + BM25"). Open the sources: the near-identical part BLT-4166-B (Orsini Works) also appears, which is exactly what confuses embeddings.' },
  ] },
  { group: 'Both answer', blurb: 'Plain-language and name questions. Dense retrieval handles paraphrases, so Hybrid matches Traditional here; it is not always better.', items: [
    { tag: 'tie', q: 'Which department is EMP-10855 in, and where is the office?', a: 'Marta Okoye: Legal, Lisbon', needs: '1_documents/1_employee_directory.pdf',
      see: 'Both answer correctly in our run. This is luck for vector search: across 100 ID lookups in our benchmark, vector search had the right chunk in its top 5 only about 44% of the time, Hybrid about 99%. Try other IDs from the PDF.' },
    { tag: 'tie', q: 'What is the extension of Sarah Hartman?', a: '5198 (EMP-10288)', needs: '1_documents/1_employee_directory.pdf',
      see: 'Names have meaning to embeddings, so both panels find it. Both also mention the near-duplicate "Sarah Hartmann" (one letter different, a different person): the LLM separates them only because the right chunk was retrieved.' },
    { tag: 'tie', q: 'What should I do if my laptop is stolen?', a: 'Report it to security within one hour', needs: '1_documents/4_employee_handbook.pdf or 2_chunking_demo/handbook_long.txt',
      see: 'Both answer. The documents say "lost or stolen laptop"; the shared words help BM25 a little, but vector search alone already ranks the right chunk first.' },
    { tag: 'tie', q: 'Can I work from abroad for a month?', a: 'More than 20 days a year in another country needs approval (Helix Dynamics)', needs: '1_documents/4_employee_handbook.pdf',
      see: 'The handbook never says "abroad" or "month"; it says "another country" and "20 days". The right chunk is still vector rank 1. Both answers say the context only partly answers it: a correct, grounded answer, not a failure.' },
    { tag: 'tie', q: 'How much time off do new parents get?', a: '16 weeks at full pay for each parent', needs: '1_documents/4_employee_handbook.pdf',
      see: 'The handbook says "parental leave", not "new parents" or "time off". A pure paraphrase: both panels retrieve it at rank 1.' },
    { tag: 'tie', q: 'Is there money for me to attend a conference?', a: 'Yes: a yearly learning budget of 1200 dollars', needs: '1_documents/4_employee_handbook.pdf',
      see: '"Money" and "attend" are not in the text ("learning budget", "courses, books and conferences"). Both answer. Compare the source lists: Traditional ranks the Orbit Labs handbook first, Hybrid ranks the Helix handbook (the one with the answer) first.' },
  ] },
  { group: 'Counting over a whole file', blurb: 'Retrieval returns the top 5 chunks. A question that needs every row cannot be answered reliably from 5 chunks.', items: [
    { tag: 'fail', q: 'How many SEV1 incidents were there in total?', a: 'Needs a count over the whole log', needs: '1_documents/3_incident_log.pdf',
      see: 'In our run Traditional said 9 and Hybrid said 15: each counted only the rows in its own 5 chunks, and both said the total is probably incomplete. The fix is not better chunking but a different tool (a database count).' },
    { tag: 'fail', q: 'Which supplier has the most parts?', a: 'Needs a count over the whole catalog', needs: '1_documents/2_parts_catalog.pdf',
      see: 'The two panels named different suppliers (Altona Metals vs Brightline Parts) because they retrieved different pages. Neither answer can be trusted. Good example of a confident-sounding answer built on partial context.' },
    { tag: 'ok', q: 'Who was the top scorer of the Continental Cup?', a: 'Tomas Kasprzak (Ostrava Isles), 5 goals', needs: '1_documents/continental_cup_stats.pdf',
      see: 'Looks like counting but works: the player table is small (6 chunks) and the top chunks include the scorer rows, so both panels answer correctly. Whether "counting" works depends on whether all relevant rows fit in the top-k.' },
  ] },
  { group: 'Out of scope', blurb: 'RAG answers from your files only. The similarity threshold and the prompt stop the LLM from answering from its own memory.', items: [
    { tag: 'oos', q: 'What is the capital of France?', a: 'Not in the files', needs: 'any files',
      see: '"No chunks passed the similarity threshold", and the LLM is never called, even though it knows the answer. That is the intended behaviour of a grounded system.' },
    { tag: 'oos', q: 'quantum physics', a: 'Not in the files', needs: 'any files',
      see: 'One weak chunk (cos ≈ 0.61, a handbook) passes the threshold, so the LLM is called, and it says the context has nothing on quantum physics. The threshold is the first filter; the "answer only from context" instruction is the second.' },
  ] },
  { group: 'Comparing chunking strategies', blurb: 'Add 2_chunking_demo/handbook_long.txt three times: Fixed-size, Structure-aware, and Parent and child. Then compare which copy ranks highest.', items: [
    { tag: 'chunk', q: 'Who is allowed to work remotely and how many days?', a: 'Up to three days a week with manager approval', needs: 'handbook_long.txt × 3 strategies',
      see: 'In Traditional, look at the cos score per copy: Parent and child ≈ 0.79, Structure-aware ≈ 0.76, Fixed-size ≈ 0.75 (last). The fixed-size chunk mixes remote work, expenses and security, which dilutes its vector. Traditional also pulls in the second handbook and compares both companies.' },
    { tag: 'chunk', q: 'When do expense claims need a receipt?', a: 'For any amount above twenty-five dollars (Orbit Labs)', needs: 'handbook_long.txt × 3 strategies',
      see: 'Same pattern: Parent and child ≈ 0.80, Structure-aware ≈ 0.76, Fixed-size ≈ 0.72. Focused chunks match a focused question better. Note that Traditional reports two different rules (the two handbooks disagree) while Hybrid answers from Orbit Labs only.' },
  ] },
  { group: 'Pictures, sound and video', blurb: 'Media is retrieved with multimodal embeddings and shown as results. The LLM only receives text chunks. Each file must be added with the strategy named under "Needs".', items: [
    { tag: 'media', q: 'a sunset over the sea', a: 'sunset.png', needs: '3_media/sunset.png with Image + caption ("Orange sunset over the sea")',
      see: 'Returned at cos ≈ 0.49 with no text chunks, so no LLM answer is generated. The picture and its caption are embedded together into one vector.' },
    { tag: 'media', q: 'a bar chart of monthly sales', a: 'sales_chart.png', needs: '3_media/sales_chart.png with Describe, then embed',
      see: 'Returned at cos ≈ 0.54. At upload Claude wrote a short description, embedded together with the image; the card shows that description.' },
    { tag: 'media', q: 'What are the delivery hours at loading dock B?', a: 'dock_sign.png (7am – 3pm)', needs: '3_media/dock_sign.png with Text inside image (OCR)',
      see: 'A text question retrieves a picture at cos ≈ 0.84: the words in the sign were extracted at upload and embedded as text. Add the same picture with "Whole image" and it is no longer found by this question.' },
    { tag: 'media', q: 'What should I do if there is a fire?', a: 'The answer is in safety_announcement.wav', needs: '3_media/safety_announcement.wav with Transcript',
      see: 'The audio is found (cos ≈ 0.76) and its transcript is shown, but the written answer says the documents have nothing about fire. That is correct: the LLM only reads text chunks, not media transcripts. Play the clip to hear the answer.' },
    { tag: 'media', q: 'someone talking about the beach and seagulls', a: 'beach_welcome.wav', needs: '3_media/beach_welcome.wav with Whole file',
      see: 'Found at cos ≈ 0.70 with no transcript at all: the audio itself was embedded. Audio has the highest baseline similarity, so its threshold (MIN_SCORE_AUDIO) is the strictest.' },
    { tag: 'media', q: 'a video with a green screen', a: 'three_scenes.mp4, 0:08 – 0:12', needs: '3_media/three_scenes.mp4 with Scene cuts',
      see: 'Scene cuts split the video into 3 parts (red, blue, green). Only the green part matches, and the player starts at 0:08 and stops at 0:12. With "Whole video" you would get the full clip instead.' },
    { tag: 'file', q: 'Attach 3_media/sunset_query.png with the paperclip', a: 'sunset.png', needs: 'sunset.png uploaded; do not upload sunset_query.png', noRun: true,
      see: 'A different sunset picture finds sunset.png at cos ≈ 0.91. Image-to-image similarity is only reliable for very similar pictures; for other attachments the app labels the picture first and searches with that label.' },
  ] },
]

function Samples({ onRun }) {
  let n = 0
  return (
    <div className="samples">
      <h2>Sample questions</h2>
      <p className="samples-intro">Each question was run against a knowledge base built only from the learner pack. Click <b>Ask this</b> to run it in both panels, then compare with the notes. Files under “Needs” are in <code>learner_pack/</code>; the strategy named there must be selected when the file is added.</p>
      {SAMPLES.map(g => (
        <section key={g.group} className="sgroup">
          <h3>{g.group}</h3>
          <p className="sblurb">{g.blurb}</p>
          {g.items.map(it => { n += 1; return (
            <article key={it.q} className="scard">
              <header>
                <span className="snum">{n}</span>
                <span className="sq">{it.q}</span>
                <span className={'stag ' + it.tag}>{TAGS[it.tag]}</span>
                {!it.noRun && <button className="srun" onClick={() => onRun(it.q)}>Ask this</button>}
              </header>
              <div className="smeta">
                {it.a && <span><b>Expected</b> {it.a}</span>}
                <span><b>Needs</b> {it.needs}</span>
              </div>
              <div className="ssee"><b>What to observe</b><p>{it.see}</p></div>
            </article>
          ) })}
        </section>
      ))}
    </div>
  )
}

/* ---------- glossary tab ---------- */
const GLOSSARY = [
  { group: 'Retrieval basics', items: [
    ['RAG (Retrieval-Augmented Generation)', 'The LLM answers from passages retrieved from your files instead of from its own memory. Retrieval quality decides answer quality.', 'Both panels are RAG; they differ only in how chunks are retrieved.'],
    ['LLM', 'Large language model that writes the answer from the retrieved text.', 'Claude. It only receives text chunks; images, audio and video are shown as results, not sent to it.'],
    ['Chunk', 'A piece of a file that is embedded and retrieved on its own. Files are split because one vector cannot represent a long document well.', 'Shown as Source 1, Source 2… in answers. Media files can also be split into time pieces ("parts").'],
    ['Top-k', 'The number of best-scoring chunks passed to the LLM.', 'k = 5 text chunks per question, up to 6 media results.'],
    ['Source N', 'A citation: the answer used the chunk ranked N in this panel\'s results.', 'Click a Source chip to open that chunk.'],
  ] },
  { group: 'Vector search (dense retrieval)', items: [
    ['Embedding', 'A list of numbers (a vector) produced by a model so that content with similar meaning gets nearby vectors.', 'Gemini embedding 2, 768 dimensions.'],
    ['Multimodal embedding', 'One model that embeds text, images, audio and video into the same vector space, so a text query can match an image.', 'Why "show me a cat" can return cat photos.'],
    ['Vector search', 'Retrieval that embeds the query and returns the chunks whose vectors are closest to it. Good at paraphrases; weak on IDs and rare codes.', 'The only retriever in the Traditional panel; one of two in Hybrid. Engine: Atlas Vector Search.'],
    ['Cosine similarity (cos)', 'Similarity between two vectors, from -1 to 1. Higher means more similar. Values are only comparable within the same model and modality.', 'Shown as "cos 0.43" on Traditional sources and media results.'],
    ['Similarity threshold', 'Minimum cosine score for a result to be kept, so unrelated content is not shown or sent to the LLM.', 'MIN_SCORE_TEXT, _IMAGE, _AUDIO, _VIDEO, _FILE, _TEXTMEDIA in backend/.env. Each modality has its own baseline, so each has its own threshold.'],
  ] },
  { group: 'Keyword search and fusion', items: [
    ['BM25', 'Classic keyword ranking: scores chunks by how often the query terms appear, weighted by how rare those terms are. Exact tokens like BLT-4166-D score very high.', 'The keyword retriever in the Hybrid panel. Engine: Atlas Search.'],
    ['Hybrid search', 'Running vector search and BM25 together and merging their ranked lists, to get both paraphrase matching and exact-term matching.', 'The Hybrid panel.'],
    ['Reciprocal Rank Fusion (RRF)', 'Merges ranked lists by summing 1 / (60 + rank) for each list a chunk appears in. Uses ranks, not raw scores, so the two retrievers\' different score scales don\'t matter.', 'Hybrid sources are ordered by RRF score.'],
    ['Weighted RRF', 'RRF where one list counts more. A dominant exact keyword hit is also pinned to rank 1.', 'BM25 counts 3x (HYBRID_KW_WEIGHT=3). Raised hybrid hit@5 from about 75% to 99% in our benchmark.'],
    ['Vector only / BM25 only / Vector + BM25', 'Which retriever(s) returned a chunk in the Hybrid panel.', 'Tag on each Hybrid source. Hover or open it to see each retriever\'s rank.'],
    ['Keyword threshold', 'A BM25-only hit must score high enough, or clearly beat the runner-up, to count; matches on filler words are dropped.', 'MIN_KEYWORD_SCORE in backend/.env.'],
  ] },
  { group: 'Chunking and ingest', items: [
    ['Chunking strategy', 'The rule used to split a file into chunks before embedding. Chosen per upload and saved with the file.', 'Sidebar → Chunking strategy. Each file shows which one it used.'],
    ['Fixed-size / Recursive / Structure-aware / Parent and child', 'Text strategies: cut every N words; split at paragraphs, then lines, then words; cut at headings; retrieve small child chunks but give the LLM the parent section.', 'Text & PDF strategies in the sidebar.'],
    ['OCR', 'Optical character recognition: reading the text inside an image.', 'Image strategy "Text inside image": Claude extracts the text at ingest and it is embedded as text.'],
    ['Transcript', 'Speech converted to text with timestamps.', 'Audio strategy "Transcript" (Gemini speech-to-text); each piece plays from its start time.'],
    ['Fixed / overlapping windows, scene cuts', 'Time-based splitting of audio and video: equal pieces, pieces that share a few seconds, or cuts where the shot changes.', 'Audio and Video strategies. Cutting uses ffmpeg.'],
  ] },
  { group: 'Measuring and engines', items: [
    ['hit@k', 'Share of test questions where the correct chunk is in the top k results.', 'Benchmark: vector hit@5 ≈ 44%, Hybrid ≈ 99% on 100 ID lookups.'],
    ['Query by file', 'Using an uploaded file as the query instead of text, to find similar items.', 'The paperclip in the composer. Nothing is stored.'],
    ['Engine labels', 'Which backend actually ran a search. A fallback means the Atlas index was missing or not ready.', 'atlas-vector-search, atlas-search-bm25; fallbacks: python-cosine-fallback, mongo-$text-fallback.'],
  ] },
]

function Glossary() {
  return (
    <div className="samples">
      <h2>Glossary</h2>
      <p className="samples-intro">The terms used in this app, what they mean, and where you see them.</p>
      {GLOSSARY.map(g => (
        <section key={g.group} className="sgroup">
          <h3>{g.group}</h3>
          <dl className="gloss">
            {g.items.map(([term, def, here]) => (
              <div key={term} className="gterm">
                <dt>{term}</dt>
                <dd>{def}<span className="ghere"><b>In this app</b> {here}</span></dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  )
}

/* ---------- app ---------- */
export default function App() {
  const [health, setHealth] = useState({})
  const [q, setQ] = useState('')
  const [ask, setAsk] = useState({ question: '', n: 0 })
  const [att, setAtt] = useState(null)   // attached file used as the "question"
  const [attErr, setAttErr] = useState('')
  const pick = useRef()
  const [tab, setTab] = useState('compare')
  useEffect(() => { api('/api/health').then(setHealth).catch(() => {}) }, [])

  const attach = async f => {
    if (!f) return
    setAttErr('')
    const msg = await checkFile(f)
    if (msg) return setAttErr(msg)
    if (att?.preview) URL.revokeObjectURL(att.preview)
    setAtt({ file: f, preview: LIMITS[extOf(f.name)][0] === 'image' ? URL.createObjectURL(f) : null })
  }
  const dropAtt = () => { if (att?.preview) URL.revokeObjectURL(att.preview); setAtt(null) }

  const submit = e => {
    e.preventDefault()
    if (att) { // chat by file: search once, show the same result in both panels
      const fd = new FormData()
      fd.append('file', att.file)
      const promise = api('/api/chat/file', { method: 'POST', body: fd })
      setAsk(a => ({ question: att.file.name, preview: att.preview, promise, n: a.n + 1 }))
      setAtt(null); setQ('')
      return
    }
    const question = q.trim()
    if (!question) return
    setAsk(a => ({ question, n: a.n + 1 }))
    setQ('') // clear the box as soon as the message is sent
  }

  const started = ask.n > 0
  const run = question => { setTab('compare'); setAsk(a => ({ question, n: a.n + 1 })) }
  return (
    <div className="app">
      <Sidebar health={health} />
      <main className="main">
        <div className="topbar">
          <div className="brand">
            <div>
              <h1>RAG Compare</h1>
              <p>Same question, two retrieval strategies, side by side.</p>
            </div>
          </div>
          <nav className="tabs">
            <button className={tab === 'compare' ? 'on' : ''} onClick={() => setTab('compare')}>Compare</button>
            <button className={tab === 'samples' ? 'on' : ''} onClick={() => setTab('samples')}>Sample questions</button>
            <button className={tab === 'glossary' ? 'on' : ''} onClick={() => setTab('glossary')}>Glossary</button>
          </nav>
          <div className="health">
            {[['mongo', 'MongoDB'], ['s3', 'S3'], ['gemini', 'Gemini'], ['anthropic', 'Claude']].map(([k, label]) => (
              <span key={k} className={'pill ' + (health[k] ? 'on' : 'off')}><i />{label}</span>
            ))}
          </div>
        </div>

        {tab === 'samples' && <Samples onRun={run} />}
        {tab === 'glossary' && <Glossary />}
        <div className={'view' + (tab === 'compare' ? '' : ' hidden')}>
        <div className="panels">
          <Panel title="Traditional RAG" subtitle="Dense vector retrieval · cosine similarity" badge="Vector"
            accent="#5b7fd6" endpoint="/api/chat/traditional" ask={ask} />
          <Panel title="Hybrid RAG" subtitle="Vector + BM25 keyword search · weighted RRF fusion" badge="Vector + BM25"
            accent="#3f9d8f" endpoint="/api/chat/hybrid" ask={ask} />
        </div>

        <form className="composer" onSubmit={submit}>
          {(att || attErr) && (
            <div className="attach-row">
              {att && (
                <span className="attach">
                  {att.preview ? <img src={att.preview} alt="" /> : <i>{LIMITS[extOf(att.file.name)][0]}</i>}
                  <span>{att.file.name}</span>
                  <button type="button" onClick={dropAtt} title="Remove attachment">×</button>
                </span>
              )}
              {attErr && <span className="err inline">{attErr}</span>}
            </div>
          )}
          <div className="composer-row">
            <button type="button" className="clip" onClick={() => pick.current.click()} title="Attach an image, audio, video, text or PDF to find similar files">{Icon.clip}</button>
            <input ref={pick} type="file" hidden accept={ACCEPT} onChange={e => { attach(e.target.files[0]); e.target.value = '' }} />
            <input value={q} onChange={e => setQ(e.target.value)} autoFocus disabled={!!att}
              placeholder={att ? 'Press send to find files similar to the attachment…' : 'Ask a question, e.g. “show me a cat”, or attach a file…'} />
            <button className="send" disabled={!att && !q.trim()} title="Send (Enter)">{Icon.send}</button>
          </div>
        </form>
        </div>
      </main>
    </div>
  )
}
