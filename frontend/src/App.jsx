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
    const ord = n === 1 ? 'the best match' : `match number ${n}`
    let t = `Source ${n} is ${ord} for your question, out of ${sources.length} passages found.`
    if (src.rank != null)
      t += `\n\nMeaning search placed it: ${src.vector_rank ? '#' + src.vector_rank : 'not found'}` +
           `\nWord search placed it: ${src.keyword_rank ? '#' + src.keyword_rank : 'not found'}`
    return t
  }
  const cite = (nums, key) => nums.map((n, k) => {
    const src = sources[n - 1]
    if (!src) return <span key={key + '-' + k}>[{n}]</span>
    return (
      <button key={key + '-' + k} type="button" className="cite" onClick={() => onCite?.(n - 1)}
        title={`${why(src, n)}\n\nFile: ${src.doc}\nClick to read this passage`}>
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
    <a href={d.url} target="_blank" rel="noreferrer" title={d.name + ' · chunking: ' + shortOf(d)}>
      {d.kind === 'image'
        ? <img src={d.url} alt={d.name} loading="lazy" />
        : <><video src={d.url + '#t=0.1'} preload="metadata" muted playsInline /><span className="playbadge">{Icon.play}</span></>}
    </a>
    <span className="tile-tag" title="Chunking used for this file">{shortOf(d)}</span>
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
        {busy ? <div className="spinner" /> : Icon.plus}
        <span>{busy ? 'Chunking, embedding & uploading…' : 'Add files'}</span>
        <small>Text, PDF, images, audio, video</small>
        <input ref={input} type="file" multiple hidden accept={ACCEPT}
          onChange={e => { upload(e.target.files); e.target.value = '' }} />
      </div>

      <div className="next" title="Strategies are chosen when a file is added. Existing files keep theirs.">
        <b>Next files use</b>
        <span>{['text', 'image', 'audio', 'video'].map(k => `${PICK_LABELS[k]}: ${stratLabel(all, k, chosen(k)) || '…'}`).join(' · ')}</span>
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
  const lines = text.split('\n').map(l => l.trim()).filter(l => l && !/^[|\s:-]+$/.test(l))
  if (!lines.length) return ''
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
    tone: 'strong', label: 'Strong match',
    detail: `Picked because both searches found it: searching by meaning ranked it ${ordinal(s.vector_rank)}, searching for your exact words ranked it ${ordinal(s.keyword_rank)}.`,
  }
  if (s.via === 'keyword') return {
    tone: 'words', label: 'Matches your words',
    detail: `Picked because it contains your exact words (word search ranked it ${ordinal(s.keyword_rank)}). Search by meaning did not find it.`,
  }
  if (s.via === 'vector') return {
    tone: 'meaning', label: 'Similar meaning',
    detail: `Picked because it is about the same thing as your question (meaning search ranked it ${ordinal(s.vector_rank)}). It does not contain your exact words.`,
  }
  const pct = Math.round(s.score * 100)
  return {
    tone: 'meaning', label: `${pct}% similar`,
    detail: `Picked because its meaning is ${pct}% similar to your question. This panel only searches by meaning, not by exact words.`,
  }
}

/* ---------- media results ---------- */
const clock = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`
function MediaGrid({ items }) {
  return (
    <div className="media">
      <div className="media-title">Matching files</div>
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
                <b>{Math.round(m.score * 100)}%</b>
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
                  {k === 'vector' ? 'Meaning search' : 'Word search'}{v.includes('fallback') ? ' (basic mode)' : ' ✓'}
                </span>
              ))}
            </div>
            {res.sources.length > 0 && <details className="srcs" open={openSrcs} onToggle={e => setOpenSrcs(e.currentTarget.open)}>
              <summary>{res.sources.length} passages found · Source 1 is the best match · click one to read it</summary>
              {res.sources.map((s, i) => (
                <details key={s.id} id={`src-${t.id}-${i}`} className="src" open={openIdx === i}
                  onToggle={e => { if (e.currentTarget.open) setOpenIdx(i); else if (openIdx === i) setOpenIdx(null) }}>
                  <summary>
                    <div className="src-top">
                      <span className="n" title="Source number (1 = best match)">{s.rank ?? i + 1}</span>
                      <span className="doc">{s.doc}</span>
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
          <div className="blank"><p>Answers appear here.</p></div>
        )}
        {turns.map(t => <Turn key={t.id} t={t} accent={accent} />)}
        <div ref={bottom} />
      </div>
    </section>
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
  return (
    <div className="app">
      <Sidebar health={health} />
      <main className={started ? 'main active' : 'main'}>
        <div className="health">
          {[['mongo', 'MongoDB'], ['s3', 'S3'], ['gemini', 'Gemini'], ['anthropic', 'Claude']].map(([k, label]) => (
            <span key={k} className={'pill ' + (health[k] ? 'on' : 'off')}><i />{label}</span>
          ))}
        </div>

        {!started && (
          <div className="hero">
            <span className="star">✺</span>
            <h1>What are you looking for?</h1>
            <p>Ask about your files, or attach one to find similar ones. Two retrieval methods answer side by side.</p>
          </div>
        )}

        <div className={'panels' + (started ? '' : ' hidden')}>
          <Panel title="Traditional RAG" subtitle="Finds passages that mean the same thing" badge="By meaning"
            accent="#5b7fd6" endpoint="/api/chat/traditional" ask={ask} />
          <Panel title="Hybrid RAG" subtitle="By meaning and by exact words, combined" badge="Meaning + words"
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
            <input value={q} onChange={e => setQ(e.target.value)} autoFocus disabled={!!att}
              placeholder={att ? 'Press send to find files similar to the attachment…' : 'Ask a question, e.g. “show me a cat”'} />
          </div>
          <div className="composer-bar">
            <button type="button" className="clip" onClick={() => pick.current.click()} title="Attach an image, audio, video, text or PDF to find similar files">{Icon.plus}</button>
            <input ref={pick} type="file" hidden accept={ACCEPT} onChange={e => { attach(e.target.files[0]); e.target.value = '' }} />
            <button className="send" disabled={!att && !q.trim()} title="Send (Enter)">{Icon.send}</button>
          </div>
        </form>
      </main>
    </div>
  )
}
