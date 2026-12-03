import io, os, re, time, uuid, datetime as dt
from typing import Optional
import numpy as np
from dotenv import load_dotenv
from fastapi import FastAPI, UploadFile, File, Form, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from pymongo import MongoClient, TEXT
import strategies as S

load_dotenv(override=True)
app = FastAPI(title="RAG Compare")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@app.exception_handler(Exception)
async def unhandled(request: Request, exc: Exception):
    # show the real cause in the UI instead of a bare "Internal Server Error"
    return JSONResponse({"detail": f"{type(exc).__name__}: {str(exc)[:300]}"}, status_code=502)


_client = None
_s3 = None
NL = chr(10)
MB = 1024 * 1024
RETENTION_DAYS = 7


def cfg(k, d=""):
    v = (os.getenv(k, "") or "").strip().strip(chr(34) + chr(39)).strip()  # tolerate stray spaces/quotes in .env
    return v or d


def mongo_ok():
    uri = cfg("MONGODB_URI")
    return bool(uri) and "user:pass" not in uri


def db():
    global _client
    if not mongo_ok():
        raise HTTPException(503, "MONGODB_URI not set in backend/.env")
    if _client is None:
        _client = MongoClient(cfg("MONGODB_URI"), serverSelectionTimeoutMS=5000)
    return _client[cfg("MONGODB_DB", "ragdemo")]


def ensure_indexes(d):
    d.chunks.create_index([("text", TEXT)], name="text_idx")
    d.chunks.create_index("doc_id")
    # files are deleted after RETENTION_DAYS: Mongo removes docs + chunks when expires_at passes
    d.docs.create_index("expires_at", expireAfterSeconds=0, name="ttl_docs")
    d.chunks.create_index("expires_at", expireAfterSeconds=0, name="ttl_chunks")


# ---------- file rules (keep in sync with LIMITS in frontend/src/App.jsx) ----------
# ext -> (kind, mime, max_bytes, max_seconds, max_pages)
RULES = {
    "txt": ("text", "text/plain; charset=utf-8", 1 * MB, None, None),
    "pdf": ("text", "application/pdf", 10 * MB, None, 50),
    "png": ("image", "image/png", 5 * MB, None, None),
    "jpg": ("image", "image/jpeg", 5 * MB, None, None),
    "jpeg": ("image", "image/jpeg", 5 * MB, None, None),
    "webp": ("image", "image/webp", 5 * MB, None, None),
    "mp3": ("audio", "audio/mpeg", 10 * MB, 60, None),
    "wav": ("audio", "audio/wav", 10 * MB, 60, None),
    "mp4": ("video", "video/mp4", 20 * MB, 30, None),
}
MAX_FILES_PER_KIND = 20
KIND_LABEL = {"text": "text/PDF files", "image": "images", "audio": "audio files", "video": "videos"}


def _magic_ok(ext, b):
    if ext == "png":
        return b[:8] == bytes([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
    if ext in ("jpg", "jpeg"):
        return b[:3] == bytes([0xFF, 0xD8, 0xFF])
    if ext == "webp":
        return b[:4] == b"RIFF" and b[8:12] == b"WEBP"
    if ext == "wav":
        return b[:4] == b"RIFF" and b[8:12] == b"WAVE"
    if ext == "mp3":
        return b[:3] == b"ID3" or (len(b) > 1 and b[0] == 0xFF and (b[1] & 0xE0) == 0xE0)
    if ext == "mp4":
        return b[4:8] == b"ftyp"
    if ext == "pdf":
        return b[:5] == b"%PDF-"
    if ext == "txt":
        return b"\x00" not in b[:4096]
    return False


def _seconds(ext, data):
    try:
        if ext == "mp3":
            from mutagen.mp3 import MP3
            return MP3(io.BytesIO(data)).info.length
        if ext == "wav":
            from mutagen.wave import WAVE
            return WAVE(io.BytesIO(data)).info.length
        from mutagen.mp4 import MP4
        return MP4(io.BytesIO(data)).info.length
    except Exception:
        raise HTTPException(400, "Could not read the length of this file. Is it a valid, unencrypted file?")


def validate(name, data):
    """Returns (kind, ext, mime). Raises HTTPException(400) with a clear message if the file breaks a rule."""
    ext = name.lower().rsplit(".", 1)[-1] if "." in name else ""
    if ext not in RULES:
        raise HTTPException(400, f"{name}: type .{ext or '?'} is not allowed. Use TXT, PDF, PNG, JPG, WEBP, MP3, WAV or MP4.")
    kind, mime, max_bytes, max_s, max_pages = RULES[ext]
    if not data:
        raise HTTPException(400, f"{name}: the file is empty.")
    if len(data) > max_bytes:
        raise HTTPException(400, f"{name}: {len(data) / MB:.1f} MB is over the {max_bytes // MB} MB limit for .{ext} files.")
    if not _magic_ok(ext, data[:16] if ext != "txt" else data):
        raise HTTPException(400, f"{name}: the content is not really a .{ext} file.")
    if ext == "txt":
        try:
            data.decode("utf-8")
        except UnicodeDecodeError:
            raise HTTPException(400, f"{name}: text files must be UTF-8.")
    if max_s:
        s = _seconds(ext, data)
        if s > max_s:
            raise HTTPException(400, f"{name}: {s:.0f}s is longer than the {max_s}s limit for .{ext} files.")
    if max_pages:
        import pdfplumber
        try:
            with pdfplumber.open(io.BytesIO(data)) as pdf:
                n = len(pdf.pages)
        except Exception:
            raise HTTPException(400, f"{name}: could not read this PDF (corrupt or password protected).")
        if n > max_pages:
            raise HTTPException(400, f"{name}: {n} pages is over the {max_pages}-page limit.")
    return kind, ext, mime


# ---------- S3 ----------
def s3_ok():
    return all(cfg(k) for k in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "S3_BUCKET", "S3_REGION", "S3_USER_NAME"))


def s3_put(data, ext, mime):
    """Upload to rag-demo/<name>/<random>.<ext> (the only prefix the key may write). Returns (key, public_url)."""
    global _s3
    if not s3_ok():
        raise HTTPException(503, "S3 is not configured: fill AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, S3_BUCKET, S3_REGION, S3_USER_NAME in backend/.env")
    import boto3
    from botocore.exceptions import ClientError
    if _s3 is None:
        _s3 = boto3.client("s3", aws_access_key_id=cfg("AWS_ACCESS_KEY_ID"),
                           aws_secret_access_key=cfg("AWS_SECRET_ACCESS_KEY"), region_name=cfg("S3_REGION"))
    who = re.sub(r"[^a-z0-9_-]", "", cfg("S3_USER_NAME").lower()) or "user"
    key = f"rag-demo/{who}/{uuid.uuid4().hex}.{ext}"
    try:
        _s3.put_object(Bucket=cfg("S3_BUCKET"), Key=key, Body=data, ContentType=mime)  # no ACL, always ContentType
    except ClientError as e:
        code = e.response.get("Error", {}).get("Code", "")
        hint = {"AccessDenied": " (key must start with rag-demo/ and no ACL may be sent)",
                "SignatureDoesNotMatch": " (check AWS keys in .env for typos, spaces or quotes)"}.get(code, "")
        raise HTTPException(502, f"S3 upload failed: {code}{hint}")
    return key, f"https://{cfg('S3_BUCKET')}.s3.{cfg('S3_REGION')}.amazonaws.com/{key}"


# ---------- parsing ----------
# extract_blocks returns a list of ("text", str) or ("table", [[cell, ...], ...])
def _inside(o, b, t=2):
    return o["x0"] >= b[0] - t and o["x1"] <= b[2] + t and o["top"] >= b[1] - t and o["bottom"] <= b[3] + t


def _clean(c):
    return (c or "").replace(NL, " ").strip()


def extract_blocks(ext: str, data: bytes):
    blocks = []
    if ext == "pdf":
        import pdfplumber
        with pdfplumber.open(io.BytesIO(data)) as pdf:
            for page in pdf.pages:
                tables = page.find_tables()
                boxes = [t.bbox for t in tables]
                rest = page.filter(lambda o: not any(_inside(o, bx) for bx in boxes)) if boxes else page
                txt = (rest.extract_text() or "").strip()
                if txt:
                    blocks.append(("text", txt))
                for t in tables:
                    rows = [[_clean(c) for c in r] for r in t.extract()]
                    rows = [r for r in rows if any(r)]
                    if len(rows) > 1:
                        blocks.append(("table", rows))
    else:
        blocks.append(("text", data.decode("utf-8", errors="ignore")))
    return blocks


# ---------- embeddings (Gemini embedding 2 puts text, images, audio and video in ONE vector space) ----------
def _embed_contents(contents, task):
    key = cfg("GEMINI_API_KEY")
    if not key:
        raise HTTPException(503, "GEMINI_API_KEY not set in backend/.env")
    from google import genai
    from google.genai import types
    c = genai.Client(api_key=key)
    res = []
    step = 50 if len(contents) and not getattr(contents[0].parts[0], "inline_data", None) else 1
    for i in range(0, len(contents), step):
        for attempt in range(4):  # retry short rate limits (429) with backoff
            try:
                r = c.models.embed_content(
                    model=cfg("GEMINI_EMBED_MODEL", "gemini-embedding-2"),
                    contents=contents[i:i + step],
                    config=types.EmbedContentConfig(task_type=task, output_dimensionality=int(cfg("EMBED_DIM", "768"))),
                )
                break
            except Exception as e:
                if "per day" in str(e):  # daily quota: retrying is pointless
                    m = re.search(r"retry in ([0-9hms.]+)", str(e))
                    raise HTTPException(429, "Gemini DAILY free-tier embedding quota (1000 requests/day) is used up"
                                             + (f"; resets in about {m.group(1).split('.')[0]}s" if m else "")
                                             + ". Wait, or enable billing / use another API key.")
                if "429" not in str(e) or attempt == 3:
                    if "429" in str(e):
                        raise HTTPException(429, "Gemini rate limit/quota exceeded. Wait a minute and retry, or check your Gemini API quota/billing.")
                    raise
                time.sleep(3 * 2 ** attempt)
        res += [e.values for e in r.embeddings]
    if len(res) != len(contents):
        raise HTTPException(500, f"Embedding count mismatch: got {len(res)} for {len(contents)} inputs")
    arr = np.array(res, dtype=np.float32)
    arr /= np.linalg.norm(arr, axis=1, keepdims=True) + 1e-9
    return arr.tolist()


def embed(texts, task):
    from google.genai import types
    # one Content per text: a plain list of strings is merged into ONE embedding by this model
    return _embed_contents([types.Content(parts=[types.Part(text=t)]) for t in texts], task)


def embed_media(data, mime, task):
    from google.genai import types
    return _embed_contents([types.Content(parts=[types.Part.from_bytes(data=data, mime_type=mime)])], task)[0]


def embed_mixed(data, mime, caption, task):
    """Picture and its caption in ONE request -> one aggregated vector."""
    from google.genai import types
    return _embed_contents([types.Content(parts=[types.Part.from_bytes(data=data, mime_type=mime), types.Part(text=caption)])], task)[0]


def embed_items(items):
    """Vectors for strategy items, in order. Text items go in batches; media one request each."""
    vecs = [None] * len(items)
    tix = [i for i, it in enumerate(items) if it["src"][0] == "text"]
    if tix:
        for i, v in zip(tix, embed([items[i]["src"][1] for i in tix], "RETRIEVAL_DOCUMENT")):
            vecs[i] = v
    for i, it in enumerate(items):
        k = it["src"][0]
        if k == "media":
            vecs[i] = embed_media(it["src"][1], it["src"][2].split(";")[0], "RETRIEVAL_DOCUMENT")
        elif k == "mixed":
            vecs[i] = embed_mixed(it["src"][1], it["src"][2], it["src"][3], "RETRIEVAL_DOCUMENT")
    return vecs


# ---------- Claude / Gemini helpers used by strategies ----------
class Tools:
    def claude(self, system, user, image=None):
        key = cfg("ANTHROPIC_API_KEY")
        if not key:
            raise HTTPException(503, "ANTHROPIC_API_KEY not set in backend/.env")
        import anthropic, base64
        content = [{"type": "text", "text": user}]
        if image:
            content.insert(0, {"type": "image", "source": {"type": "base64", "media_type": image[1].split(";")[0],
                                                           "data": base64.b64encode(image[0]).decode()}})
        r = anthropic.Anthropic(api_key=key).messages.create(
            model=cfg("ANTHROPIC_MODEL", "claude-sonnet-5-5"), max_tokens=600, system=system,
            messages=[{"role": "user", "content": content}])
        return "".join(b.text for b in r.content if b.type == "text").strip()

    def transcribe(self, data, mime):
        """[(seconds, speaker, text)] from Gemini. Empty list if there is no speech."""
        from google import genai
        from google.genai import types
        c = genai.Client(api_key=cfg("GEMINI_API_KEY"))
        prompt = ("Transcribe the speech. One line per sentence, exactly in this format: [MM:SS] text. "
                  "If there is no speech, output exactly NO_SPEECH.")
        r, last = None, ""
        # busy/unavailable models (429/500/503) are common: retry, then fall back to the lite model
        for model in (cfg("GEMINI_TRANSCRIBE_MODEL", "gemini-3.5-flash"), "gemini-3.5-flash-lite"):
            for attempt in range(3):
                try:
                    r = c.models.generate_content(model=model, contents=[types.Part.from_bytes(data=data, mime_type=mime.split(";")[0]), prompt])
                    break
                except Exception as e:
                    last = str(e)[:160]
                    if not any(code in last for code in ("429", "500", "503", "UNAVAILABLE")):
                        raise HTTPException(502, f"Transcription failed: {last}")
                    time.sleep(2 * (attempt + 1))
            if r is not None:
                break
        if r is None:
            raise HTTPException(503, f"The transcription model is busy right now. Try again in a minute, or pick another audio strategy. ({last[:80]})")
        out = []
        for ln in (r.text or "").splitlines():
            m = re.match(r"^\s*\[?(\d{1,2}):(\d{2})\]?\s*(.+)$", ln)
            if m:
                out.append((int(m.group(1)) * 60 + int(m.group(2)), None, m.group(3).strip()))
        return out


TOOLS = Tools()


# ---------- retrieval ----------
FIELDS = {"text": 1, "doc_name": 1, "kind": 1, "url": 1, "mime": 1, "parent": 1, "start": 1, "end": 1, "emb": 1, "strategy": 1, "doc_id": 1}


MEDIA_KINDS = ["image", "audio", "video", "page"]
TEXTLIKE = ("text", "page")


def vector_search(d, qvec, k, kinds=None):
    """Returns (rows, engine). Row score = cosine similarity (-1..1).
    kinds: only return chunks of these kinds (needs the `kind` filter field on vector_index; run setup_indexes.py)
    engine: atlas-vector-search | python-cosine-fallback | empty"""
    try:
        if not has_search_index(d, "vector_index"):
            raise RuntimeError("vector_index not ready")
        rows = list(d.chunks.aggregate([
            {"$vectorSearch": {"index": "vector_index", "path": "embedding", "queryVector": qvec,
                               "numCandidates": max(200, k * 10), "limit": k,
                               **({"filter": {"kind": {"$in": kinds}}} if kinds else {})}},
            {"$project": {**FIELDS, "score": {"$meta": "vectorSearchScore"}}},
        ]))
        if rows:
            for r in rows:
                r["score"] = 2 * r["score"] - 1  # Atlas cosine score is (1+cos)/2; convert back to cosine
            return rows, "atlas-vector-search"
    except Exception:
        pass
    docs = list(d.chunks.find({"kind": {"$in": kinds}} if kinds else {}, {**FIELDS, "embedding": 1}))
    if not docs:
        return [], "empty"
    m = np.array([x["embedding"] for x in docs], dtype=np.float32)
    s = m @ np.array(qvec, dtype=np.float32)
    idx = np.argsort(-s)[:k]
    return [{**{f: docs[i].get(f) for f in ("_id", "text", "doc_name", "kind", "url", "mime", "parent", "start", "end", "emb", "strategy", "doc_id")}, "score": float(s[i])}
            for i in idx], "python-cosine-fallback"


def has_search_index(d, name):
    """True only if the Atlas index exists and is READY ($search on a missing index silently returns nothing)."""
    try:
        return any(i.get("name") == name and i.get("queryable") for i in d.chunks.list_search_indexes())
    except Exception:
        return False


def keyword_search(d, q, k):
    """Returns (rows, engine). engine: atlas-search-bm25 | mongo-$text-fallback"""
    if has_search_index(d, "text_index"):
        try:
            # IDs/codes like BLT-4061-D get split by the analyzer, so also match them as exact phrases, boosted
            ids = re.findall(r"[A-Za-z]+(?:-[A-Za-z0-9]+)+", q)
            should = [{"text": {"query": q, "path": "text"}}]
            should += [{"phrase": {"query": i, "path": "text", "score": {"boost": {"value": 10}}}} for i in ids]
            rows = list(d.chunks.aggregate([
                {"$search": {"index": "text_index", "compound": {"should": should, "minimumShouldMatch": 1}}},
                {"$limit": k},
                {"$project": {**FIELDS, "score": {"$meta": "searchScore"}}},
            ]))
            return rows, "atlas-search-bm25"
        except Exception:
            pass
    try:
        rows = list(d.chunks.find({"$text": {"$search": q}}, {**FIELDS, "score": {"$meta": "textScore"}})
                    .sort([("score", {"$meta": "textScore"})]).limit(k))
        return rows, "mongo-$text-fallback"
    except Exception:
        return [], "none"


def rrf(lists, k, c=60, weights=None):
    weights = weights or [1.0] * len(lists)
    sc, byid = {}, {}
    for lst, w in zip(lists, weights):
        for rank, r in enumerate(lst):
            sc[r["_id"]] = sc.get(r["_id"], 0) + w / (c + rank + 1)
            byid.setdefault(r["_id"], r)
    top = sorted(sc, key=lambda x: -sc[x])[:k]
    return [{**byid[i], "score": sc[i]} for i in top]


def fuse(v, kw, k, kw_weight=3.0):
    """Weighted RRF, plus: a keyword hit that clearly dominates (>=2x the next score, e.g. an exact ID match) is pinned first."""
    out = rrf([v, kw], k, weights=[1.0, kw_weight])
    if len(kw) >= 2 and kw[0].get("score", 0) >= 2 * kw[1].get("score", 0):
        top = kw[0]
        out = [{**top, "score": out[0]["score"] if out else top.get("score", 0)}] + [r for r in out if r["_id"] != top["_id"]]
        out = out[:k]
    return out


# ---------- score cutoff ----------
# Minimum cosine similarity for a result to be shown. Measured with Gemini embedding 2: a relevant text hit scores
# ~0.8, unrelated text <=0.5; a matching image ~0.43 vs unrelated <=0.32; matching audio ~0.72 vs unrelated <=0.58.
# Cross-type scores (text->image) are lower than same-type ones, and audio sits higher than images, so each type has
# its own cutoff. Attaching a file and finding the same type (image->image) uses MIN_SCORE_FILE. Tune in .env.
CUTOFF_DEFAULT = {"text": 0.60, "image": 0.40, "audio": 0.66, "video": 0.40}


def cutoff(qkind, r):
    rkind = r.get("emb") or r.get("kind") or "text"   # what the VECTOR is made of (a described image is text-embedded)
    rkind = "image" if rkind == "page" else rkind
    if r.get("emb") == "text" and (r.get("kind") or "text") not in TEXTLIKE:  # image/audio/video found through its description or transcript
        return float(cfg("MIN_SCORE_TEXTMEDIA", "0.65"))
    if qkind == rkind and rkind != "text":
        return float(cfg("MIN_SCORE_FILE", "0.80"))
    return float(cfg("MIN_SCORE_" + rkind.upper(), str(CUTOFF_DEFAULT.get(rkind, 0.6))))


def keep(rows, qkind):
    return [r for r in rows if r["score"] >= cutoff(qkind, r)]


def is_text(r):
    return (r.get("kind") or "text") in TEXTLIKE


def pub(r, extra=None):
    big = r.get("parent")
    return {"id": str(r["_id"]), "doc": r["doc_name"], "text": big or r.get("text") or "", "matched": (r.get("text") if big else None),
            "kind": r.get("kind") or "text", "url": r.get("url"), "mime": r.get("mime"), "start": r.get("start"), "end": r.get("end"),
            "strategy": r.get("strategy"), "caption": (r.get("text") or "") if (r.get("kind") or "text") not in TEXTLIKE else None,
            "score": round(float(r.get("score", 0)), 4), **(extra or {})}


def dedupe_text(hits):
    """Parent-and-child: several matching children share one parent, so send each parent once."""
    seen, out = set(), []
    for h in hits:
        if h["text"] not in seen:
            seen.add(h["text"])
            out.append(h)
    return out


# ---------- chat ----------
def answer(question, ctx):
    key = cfg("ANTHROPIC_API_KEY")
    if not key:
        raise HTTPException(503, "ANTHROPIC_API_KEY not set in backend/.env")
    import anthropic
    context = "\n\n".join(f"[{i+1}] ({c['doc']})\n{c['text']}" for i, c in enumerate(ctx)) or "(no context found)"
    r = anthropic.Anthropic(api_key=key).messages.create(
        model=cfg("ANTHROPIC_MODEL", "claude-sonnet-5-5"), max_tokens=1024,
        system="Answer using only the provided context. Cite sources like [1]. If the context lacks the answer, say so.",
        messages=[{"role": "user", "content": f"Context:\n{context}\n\nQuestion: {question}"}],
    )
    return "".join(b.text for b in r.content if b.type == "text")


def reply(question, texts, media):
    """Claude writes the answer from retrieved TEXT only. With no text, no Claude call is made."""
    if texts:
        return answer(question, texts)
    if media:
        return f"{len(media)} media result{'s' if len(media) != 1 else ''} above the similarity threshold. No text chunk passed the threshold, so no LLM answer was generated."
    return "No chunks passed the similarity threshold for this query."


# ---------- routes ----------
@app.get("/api/health")
def health():
    return {"mongo": mongo_ok(), "gemini": bool(cfg("GEMINI_API_KEY")), "anthropic": bool(cfg("ANTHROPIC_API_KEY")),
            "s3": s3_ok()}


@app.get("/api/limits")
def limits():
    return {"retention_days": RETENTION_DAYS, "max_files_per_kind": MAX_FILES_PER_KIND,
            "types": {e: {"kind": r[0], "max_mb": r[2] // MB, "max_seconds": r[3], "max_pages": r[4]} for e, r in RULES.items()}}


@app.get("/api/docs")
def list_docs():
    return [{"id": x["_id"], "name": x["name"], "kind": x.get("kind", "text"), "url": x.get("url"), "mime": x.get("mime"),
             "size": x.get("size"), "chunks": x["chunks"], "at": x["at"], "strategy": x.get("strategy"),
             "expires_at": x["expires_at"].replace(tzinfo=dt.timezone.utc).isoformat() if x.get("expires_at") else None}
            for x in db().docs.find().sort("at", -1)]


@app.get("/api/strategies")
def strategies():
    return S.STRATEGIES


def _duration(ext, data):
    return _seconds(ext, data)


def build_items(kind, ext, mime, data, name, strat, caption):
    if kind == "text":
        blocks = extract_blocks(ext, data)
        return S.build_text(strat["text"], blocks)
    if kind == "image":
        return S.build_image(strat["image"], data, mime.split(";")[0], caption, TOOLS)
    dur = _seconds(ext, data)
    if kind == "audio":
        return S.build_audio(strat["audio"], data, ext, mime.split(";")[0], dur, TOOLS)
    return S.build_video(strat["video"], data, ext, mime.split(";")[0], dur, TOOLS)


@app.post("/api/docs")
async def upload(files: list[UploadFile] = File(...), text_strategy: str = Form("fixed"), image_strategy: str = Form("whole"),
                 audio_strategy: str = Form("whole"), video_strategy: str = Form("whole"), caption: str = Form("")):
    """Each file is validated, chunked with the chosen strategy, embedded, stored in S3, then saved in MongoDB.
    One bad file does not stop the others."""
    d = db()
    ensure_indexes(d)
    strat = {"text": text_strategy, "image": image_strategy, "audio": audio_strategy, "video": video_strategy}
    for k, v in strat.items():
        S.check(k, v)
    if len(files) > MAX_FILES_PER_KIND:
        raise HTTPException(400, f"Upload at most {MAX_FILES_PER_KIND} files at a time.")
    counts = {}
    for x in d.docs.find({}, {"kind": 1}):
        k = x.get("kind", "text")
        counts[k] = counts.get(k, 0) + 1
    ok, errors = [], []
    for f in files:
        name = os.path.basename(f.filename or "file")
        try:
            data = await f.read()
            kind, ext, mime = validate(name, data)
            if counts.get(kind, 0) >= MAX_FILES_PER_KIND:
                raise HTTPException(400, f"{name}: limit reached. You can keep at most {MAX_FILES_PER_KIND} {KIND_LABEL[kind]}. Delete one first.")
            if not s3_ok():
                raise HTTPException(503, "S3 is not configured: fill the AWS_* and S3_* values in backend/.env and restart the backend.")
            sid = strat[kind]
            now = dt.datetime.now(dt.timezone.utc)
            exp = now + dt.timedelta(days=RETENTION_DAYS)
            items = build_items(kind, ext, mime, data, name, strat, caption)
            if len(items) > S.MAX_ITEMS:
                raise HTTPException(400, f"{name}: this strategy makes {len(items)} pieces (limit {S.MAX_ITEMS}, each costs one embedding request). Pick a coarser strategy.")
            vecs = embed_items(items)
            key, url = s3_put(data, ext, mime)
            doc_id = uuid.uuid4().hex
            m = mime.split(";")[0]
            base = {"doc_id": doc_id, "doc_name": name, "mime": m, "url": url, "expires_at": exp, "strategy": sid}
            d.chunks.insert_many([{**base, "kind": it.get("kind") or kind, "emb": it["emb"], "text": it["text"], "parent": it.get("parent"),
                                   "start": it.get("start"), "end": it.get("end"), "embedding": v, "n": i}
                                  for i, (it, v) in enumerate(zip(items, vecs))])
            d.docs.insert_one({"_id": doc_id, "name": name, "kind": kind, "mime": m, "url": url, "s3_key": key, "strategy": sid,
                               "size": len(data), "chunks": len(items), "at": now.isoformat(), "expires_at": exp})
            counts[kind] = counts.get(kind, 0) + 1
            ok.append({"id": doc_id, "name": name, "kind": kind, "chunks": len(items)})
        except HTTPException as e:
            errors.append({"name": name, "message": e.detail})
    return {"ok": ok, "errors": errors}


@app.delete("/api/docs/{doc_id}")
def delete_doc(doc_id: str):
    # removes it from the knowledge base. (The S3 key has no delete permission; S3 cleans the object up on its own schedule.)
    d = db()
    d.chunks.delete_many({"doc_id": doc_id})
    d.docs.delete_one({"_id": doc_id})
    return {"ok": True}


class Q(BaseModel):
    question: str
    k: Optional[int] = 5


MEDIA_MAX = 6
POOL = 40  # candidates fetched before splitting into text / media


def search_all(d, qvec, qkind):
    """Text and media are searched separately: text always scores higher than media for the same question, so one
    shared top-N would be filled with text and hide every image/audio/video."""
    rows, eng = vector_search(d, qvec, POOL)
    media, _ = vector_search(d, qvec, 30, kinds=MEDIA_KINDS)
    seen = {r["_id"] for r in rows}
    return keep(rows + [m for m in media if m["_id"] not in seen], qkind), eng


def split_media(rows):
    """Best piece per file only (a long video/audio can match in several pieces)."""
    seen, out = set(), []
    for r in sorted([r for r in rows if not is_text(r)], key=lambda r: -r["score"]):
        if r.get("doc_id") not in seen:
            seen.add(r.get("doc_id"))
            out.append(r)
    return out[:MEDIA_MAX]


@app.post("/api/chat/traditional")
def chat_traditional(q: Q):
    d = db()
    rows, eng = search_all(d, embed([q.question], "RETRIEVAL_QUERY")[0], "text")
    texts = dedupe_text([pub(r) for r in rows if is_text(r)])[:q.k]
    media = [pub(r) for r in split_media(rows)]
    return {"answer": reply(q.question, texts, media), "sources": texts, "media": media, "engines": {"vector": eng}}


@app.post("/api/chat/hybrid")
def chat_hybrid(q: Q):
    d = db()
    rows, veng = search_all(d, embed([q.question], "RETRIEVAL_QUERY")[0], "text")
    v = [r for r in rows if is_text(r)]
    kw, keng = keyword_search(d, q.question, q.k * 3)
    kw = [r for r in kw if is_text(r)]  # a media file's description is shown as a picture/player, not sent to Claude as text
    vrank = {r["_id"]: i + 1 for i, r in enumerate(v)}   # 1-based rank in each retriever's own list
    if keng == "atlas-search-bm25" and kw:
        # A word-match alone is weak evidence ("video", "mobile" also appear in an unrelated handbook). Keep it only if
        # the meaning search agrees, or it clearly stands out (dominant, e.g. an exact ID/name), or it scores high.
        floor, top = float(cfg("MIN_KEYWORD_SCORE", "4.0")), kw[0]["score"]
        dominant = len(kw) < 2 or top >= 2 * kw[1]["score"]
        kw = [r for i, r in enumerate(kw) if r["_id"] in vrank or r["score"] >= floor or (i == 0 and dominant and top >= 1.5)]
    krank = {r["_id"]: i + 1 for i, r in enumerate(kw)}
    texts = [pub(r, {"via": "both" if r["_id"] in vrank and r["_id"] in krank else "vector" if r["_id"] in vrank else "keyword",
                     "rank": n + 1, "vector_rank": vrank.get(r["_id"]), "keyword_rank": krank.get(r["_id"])})
             for n, r in enumerate(fuse(v[:q.k * 3], kw, q.k, float(cfg("HYBRID_KW_WEIGHT", "3"))))]
    texts = dedupe_text(texts)
    media = [pub(r) for r in split_media(rows)]
    return {"answer": reply(q.question, texts, media), "sources": texts, "media": media,
            "engines": {"vector": veng, "keyword": keng}}


@app.post("/api/chat/file")
async def chat_file(file: UploadFile = File(...)):
    """Chat by file: attach an image / audio / video / text / PDF and get similar items back. Nothing is stored."""
    d = db()
    name = os.path.basename(file.filename or "file")
    data = await file.read()
    kind, ext, mime = validate(name, data)
    if kind == "text":
        pieces = S.build_text("fixed", extract_blocks(ext, data))
        qvec = embed([pieces[0]["text"]], "RETRIEVAL_QUERY")[0]  # first ~500 words stand for the whole file
    else:
        qvec = embed_media(data, mime.split(";")[0], "RETRIEVAL_QUERY")
    rows, eng = search_all(d, qvec, kind)
    if kind != "text":
        # Cross-type vector scores are all high and close together (an image scores 0.6+ against EVERY video), so they are noise.
        # Keep only same-type near matches by vector...
        rows = [r for r in rows if (r.get("emb") or r.get("kind")) == kind]
        if kind == "image":
            # ...and find the meaning of the picture: Claude names it, and that label is searched like a typed question.
            label = TOOLS.claude("Name the main subject of this image with a short generic phrase, like 'Cat' or 'Red car' or 'Sunset over the sea'. Output only the phrase.",
                                 "What is this?", image=(data, mime.split(";")[0]))
            more, _ = search_all(d, embed([label], "RETRIEVAL_QUERY")[0], "text")
            best = {r["_id"]: r for r in rows}
            for r in more:
                if r["_id"] not in best or r["score"] > best[r["_id"]]["score"]:
                    best[r["_id"]] = r
            rows = sorted(best.values(), key=lambda r: -r["score"])
    items = [pub(r) for r in rows if r.get("doc_name") != name][:8]
    texts = dedupe_text([i for i in items if i["kind"] in TEXTLIKE])[:5]
    media = [pub(r) for r in split_media([r for r in rows if r.get("doc_name") != name])]
    n = len(texts) + len(media)
    msg = (f"{n} result{'s' if n != 1 else ''} similar to {name}." if n
           else f"No results above the similarity threshold for {name}.")
    return {"answer": msg, "sources": texts, "media": media, "engines": {"vector": eng}}
