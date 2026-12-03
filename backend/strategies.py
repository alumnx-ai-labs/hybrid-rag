"""Chunking strategies. Each build_* returns a list of items:
   {text, parent, start, end, kind, emb, src}
     text   what is stored/searched (keyword index) and shown
     parent bigger text sent to Claude instead of `text` (parent-and-child)
     start/end  seconds, for audio/video pieces
     emb    what the vector is made from: text | image | audio | video  (decides the score cutoff)
     src    ("text", str) | ("media", bytes, mime) | ("mixed", bytes, mime, caption)
`t` is a toolbox from main.py: t.claude(system, user, image=None), t.transcribe(data, mime), t.cut(...)."""
import io, os, re, shutil, subprocess, tempfile
from fastapi import HTTPException

NL = chr(10)

# id, label, description. The first of each list is the default.
STRATEGIES = {
    "text": [
        {"id": "fixed", "label": "Fixed-size", "desc": "Cut every ~500 words with 50 words of overlap. Simple and fast, but can cut a sentence in half."},
        {"id": "recursive", "label": "Recursive", "desc": "Split at blank lines first, then lines, then words, so paragraphs stay together. Good for general text."},
        {"id": "structure", "label": "Structure-aware", "desc": "Cut at headings and sections so each section stays together. Good for manuals and handbooks."},
        {"id": "parent_child", "label": "Parent and child", "desc": "Search small pieces, but give Claude the whole section around the match. Good when answers need context."},
    ],
    "image": [
        {"id": "whole", "label": "Whole image", "desc": "One image, one vector. Searches by what the picture looks like."},
        {"id": "caption", "label": "Image + caption", "desc": "Picture and your caption are embedded together. Type the caption below."},
        {"id": "describe", "label": "Describe, then embed", "desc": "Claude writes a short description; the picture and that description are embedded together. Shows the original image."},
        {"id": "ocr", "label": "Text inside image (OCR)", "desc": "Claude reads the words in the image (screenshot, sign, scan); those words are searched."},
    ],
    "audio": [
        {"id": "whole", "label": "Whole file", "desc": "One vector for the whole clip."},
        {"id": "fixed", "label": "Fixed windows", "desc": "Equal pieces of time (20 s, 5 s overlap). A match plays from its start time."},
        {"id": "silence", "label": "Cut at silences", "desc": "Cut in the pauses, so pieces don't break mid-word."},
        {"id": "transcript", "label": "Transcript", "desc": "Speech is turned into text by Gemini, then searched as text. Matches words that are spoken."},
    ],
    "video": [
        {"id": "whole", "label": "Whole video", "desc": "One vector for the whole clip."},
        {"id": "fixed", "label": "Fixed windows", "desc": "Equal pieces of time (10 s). A match plays from its start time."},
        {"id": "overlap", "label": "Overlapping windows", "desc": "10 s pieces that share 3 s, so nothing falls between two pieces."},
        {"id": "scene", "label": "Scene cuts", "desc": "Cut where the shot changes. Each piece is one scene."},
    ],
}
MAX_ITEMS = int(os.getenv("MAX_CHUNKS_PER_FILE", "250"))
MAX_CLAUDE_CALLS = 30


def check(kind, sid):
    ids = [s["id"] for s in STRATEGIES[kind]]
    if sid not in ids:
        raise HTTPException(400, f"Unknown {kind} strategy '{sid}'. Choose one of: {', '.join(ids)}.")


def words(s):
    return len(s.split())


def _item(text, src, emb="text", **kw):
    return {"text": text, "src": src, "emb": emb, "parent": kw.get("parent"), "start": kw.get("start"), "end": kw.get("end"), "kind": kw.get("kind")}


def _text_items(chunks, parent=None):
    return [_item(c, ("text", c)) for c in chunks]


# ---------- text ----------
def _md_row(r):
    return "| " + " | ".join(r) + " |"


def chunk_words(text, size=500, overlap=50):
    toks = re.findall(r"\S+\s*", text)  # a word plus its trailing whitespace, so line breaks survive
    out, i = [], 0
    while i < len(toks):
        piece = "".join(toks[i:i + size]).strip()
        if piece:
            out.append(piece)
        if i + size >= len(toks):
            break
        i += size - overlap
    return out


def chunk_table(rows, size=1000):
    """Row-aware: every chunk repeats the header row so it is self-explanatory."""
    header = [_md_row(rows[0]), _md_row(["---"] * len(rows[0]))]
    out, cur = [], []
    for r in rows[1:]:
        line = _md_row(r)
        if cur and len(NL.join(header + cur + [line])) > size:
            out.append(NL.join(header + cur))
            cur = []
        cur.append(line)
    if cur:
        out.append(NL.join(header + cur))
    return out


def recursive(text, limit=300, seps=(NL * 2, NL, " ")):
    def split(t, lvl):
        if words(t) <= limit or lvl >= len(seps):
            return [t]
        out, cur = [], ""
        for p in t.split(seps[lvl]):
            if not p.strip():
                continue
            if words(p) > limit:
                if cur:
                    out.append(cur)
                    cur = ""
                out += split(p, lvl + 1)
                continue
            cand = cur + seps[lvl] + p if cur else p
            if words(cand) <= limit:
                cur = cand
            else:
                out.append(cur)
                cur = p
        if cur:
            out.append(cur)
        return out
    return [c.strip() for c in split(text.strip(), 0) if c.strip()]


HEAD = re.compile(r"^(#{1,6}\s+\S.*|\d+(\.\d+)*[.)]?\s+[A-Z][^.!?]{0,70}|[A-Z][A-Z0-9 &/,'-]{3,60})$")


def sections(text, limit=500):
    """Cut at headings (#, 1. Title, 1.2 Title, ALL CAPS lines). Long sections are split further."""
    secs, cur = [], []
    for line in text.split(NL):
        if HEAD.match(line.strip()) and cur and words(NL.join(cur)) >= 20:
            secs.append(NL.join(cur).strip())
            cur = []
        cur.append(line)
    if cur:
        secs.append(NL.join(cur).strip())
    out = []
    for s in secs:
        out += recursive(s, limit) if words(s) > limit else [s]
    return [s for s in out if s]


def sentences(text):
    out = []
    for para in re.split(r"\n\s*\n", text):
        para = re.sub(r"\n(?![-•*#]|\d+[.)]\s)", " ", para)  # undo hard line wraps
        for p in re.split(r"(?<=[.!?])\s+|\n", para):
            if p and p.strip():
                out.append(p.strip())
    return out


def group_sentences(sents, target):
    out, cur = [], []
    for s in sents:
        cur.append(s)
        if words(" ".join(cur)) >= target:
            out.append(" ".join(cur))
            cur = []
    if cur:
        out.append(" ".join(cur))
    return out


def build_text(strategy, blocks):
    """blocks: [("text", str) | ("table", rows)] from the PDF/TXT reader. Tables are always kept as row-aware table chunks."""
    check("text", strategy)
    text = (NL * 2).join(c for k, c in blocks if k == "text").strip()
    text = re.sub(r"[ \t]+", " ", text)
    tables = [t for k, c in blocks if k == "table" for t in chunk_table(c)]
    items = []
    if strategy == "fixed":
        items = _text_items(chunk_words(text))
    elif strategy == "recursive":
        items = _text_items(recursive(text))
    elif strategy == "structure":
        items = _text_items(sections(text))
    elif strategy == "parent_child":
        for parent in chunk_words(text, 400, 0):
            kids = group_sentences(sentences(parent), 70) or [parent]
            for kid in kids:
                it = _item(kid, ("text", kid), parent=parent if kid != parent else None)
                items.append(it)
    items += _text_items(tables)
    if not items:
        raise HTTPException(400, "no readable text found.")
    return items


# ---------- images ----------
def build_image(strategy, data, mime, caption, t):
    check("image", strategy)
    if strategy == "whole":
        return [_item("", ("media", data, mime), emb="image")]
    if strategy == "caption":
        if not caption.strip():
            raise HTTPException(400, "type a caption for the image first (needed for 'Image + caption').")
        return [_item(caption.strip(), ("mixed", data, mime, caption.strip()), emb="image")]
    if strategy == "describe":
        d = t.claude("Write a search description of this image in exactly two parts. Part 1: the GENERIC category of the main subject in 1-3 plain words, "
                     "never a breed or brand (for example 'Cat.', 'Dog.', 'Sunset.', 'Red car.', 'Mountain lake.'). Part 2: ONE short sentence of key details "
                     "(colours, setting, visible text), at most 20 words. Output only the two parts.",
                     "Describe the image.", image=(data, mime))
        return [_item(d, ("mixed", data, mime, d), emb="image")]  # picture + its description in ONE vector
    txt = t.claude("Transcribe all text visible in the image exactly as written. Output only that text. If there is no readable text, output exactly NO_TEXT.",
                   "Read the text in the image.", image=(data, mime))
    if "NO_TEXT" in txt or not txt.strip():
        raise HTTPException(400, "no readable text found in this image (OCR strategy). Choose another image strategy.")
    return [_item(txt, ("text", txt), emb="text")]


# ---------- audio / video ----------
def ffmpeg_exe():
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        raise HTTPException(503, "ffmpeg is needed to cut audio/video: run 'pip install imageio-ffmpeg' in the backend.")


def _run(args):
    return subprocess.run([ffmpeg_exe(), "-hide_banner", *args], capture_output=True, text=True, errors="ignore")


def cut(data, ext, s, e):
    """Bytes of the piece [s, e] seconds of an audio/video file."""
    with tempfile.TemporaryDirectory() as td:
        src, out = os.path.join(td, "in." + ext), os.path.join(td, "out." + ext)
        open(src, "wb").write(data)
        codec = ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "28", "-c:a", "aac", "-movflags", "+faststart"] if ext == "mp4" else ["-c", "copy"]
        r = _run(["-y", "-loglevel", "error", "-ss", f"{s:.2f}", "-t", f"{e - s:.2f}", "-i", src, *codec, out])
        if not os.path.exists(out) or os.path.getsize(out) < 100:
            raise HTTPException(502, "could not cut the file into pieces: " + (r.stderr or "")[-150:])
        return open(out, "rb").read()


def windows(dur, size, overlap=0):
    out, s = [], 0.0
    while s < dur - 0.5:
        e = min(s + size, dur)
        if dur - e < 2:  # don't leave a tiny tail piece
            e = dur
        out.append((round(s, 2), round(e, 2)))
        if e >= dur:
            break
        s = e - overlap
    return out or [(0.0, round(dur, 2))]


def _tmp_file(data, ext):
    td = tempfile.mkdtemp()
    p = os.path.join(td, "in." + ext)
    open(p, "wb").write(data)
    return td, p


def silence_cuts(data, ext, dur):
    td, p = _tmp_file(data, ext)
    try:
        log = _run(["-i", p, "-af", "silencedetect=noise=-35dB:d=0.4", "-f", "null", "-"]).stderr
    finally:
        shutil.rmtree(td, ignore_errors=True)
    starts = [float(x) for x in re.findall(r"silence_start: ([0-9.]+)", log)]
    ends = [float(x) for x in re.findall(r"silence_end: ([0-9.]+)", log)]
    mids = [(a + b) / 2 for a, b in zip(starts, ends)]
    segs, s = [], 0.0
    for m in mids + [dur]:  # merge until each piece is at least 5 s, at most 30 s
        if m - s >= 5 or m == dur:
            segs.append((s, m))
            s = m
    if len(segs) > 1 and segs[-1][1] - segs[-1][0] < 3:  # tiny tail: join the piece before
        segs[-2] = (segs[-2][0], segs[-1][1])
        segs.pop()
    out = []
    for a, b in segs:
        out += [(a + x, a + y) for x, y in windows(b - a, 30)]
    return [(round(a, 2), round(b, 2)) for a, b in out]


def scene_cuts(data, ext, dur):
    td, p = _tmp_file(data, ext)
    try:
        log = _run(["-i", p, "-vf", "select='gt(scene,0.3)',showinfo", "-an", "-f", "null", "-"]).stderr
    finally:
        shutil.rmtree(td, ignore_errors=True)
    pts = [float(x) for x in re.findall(r"pts_time:([0-9.]+)", log)]
    segs, s = [], 0.0
    for m in pts + [dur]:
        if m - s >= 2 or m == dur:
            segs.append((s, m))
            s = m
    if len(segs) > 1 and segs[-1][1] - segs[-1][0] < 2:
        segs[-2] = (segs[-2][0], segs[-1][1])
        segs.pop()
    return [(round(a, 2), round(b, 2)) for a, b in segs] or [(0.0, round(dur, 2))]


def _pieces(kind, data, ext, mime, segs):
    items = []
    for a, b in segs:
        piece = data if len(segs) == 1 else cut(data, ext, a, b)
        items.append(_item("", ("media", piece, mime), emb=kind, start=a, end=b))
    return items


def _group_transcript(lines, dur, span=20):
    out, cur = [], []
    for ln in lines:
        if cur and ln[0] - cur[0][0] >= span:
            out.append(cur)
            cur = []
        cur.append(ln)
    if cur:
        out.append(cur)
    res = []
    for i, g in enumerate(out):
        end = out[i + 1][0][0] if i + 1 < len(out) else dur
        res.append((g[0][0], max(end, g[0][0] + 1), " ".join(x[2] for x in g)))
    return res


def build_audio(strategy, data, ext, mime, dur, t):
    check("audio", strategy)
    if strategy == "whole":
        return [_item("", ("media", data, mime), emb="audio", start=0, end=round(dur, 2))]
    if strategy == "transcript":
        lines = t.transcribe(data, mime)
        if not lines:
            raise HTTPException(400, "no speech found in this audio (transcript strategy). Choose another audio strategy.")
        return [_item(txt, ("text", txt), emb="text", start=round(a, 2), end=round(b, 2)) for a, b, txt in _group_transcript(lines, dur)]
    segs = windows(dur, 20, 5) if strategy == "fixed" else silence_cuts(data, ext, dur)
    return _pieces("audio", data, ext, mime, segs)


def build_video(strategy, data, ext, mime, dur, t):
    check("video", strategy)
    if strategy == "whole":
        return [_item("", ("media", data, mime), emb="video", start=0, end=round(dur, 2))]
    segs = {"fixed": lambda: windows(dur, 10), "overlap": lambda: windows(dur, 10, 3)}.get(strategy, lambda: scene_cuts(data, ext, dur))()
    return _pieces("video", data, ext, mime, segs)
