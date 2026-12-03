# RAG Compare: Traditional RAG vs Hybrid RAG

Upload text, PDFs, images, audio and video, ask a question (or attach a file), and see two retrieval strategies answer it side by side. Try "show me a cat" or "give me a sunset audio".

| Panel | How it finds chunks |
|---|---|
| **Traditional RAG** | Vector similarity search over Gemini embeddings |
| **Hybrid RAG** | Vector search **plus** keyword search (BM25), merged with weighted Reciprocal Rank Fusion |

- **Frontend:** React + Vite
- **Backend:** Python, FastAPI
- **Database:** MongoDB Atlas (documents, chunks, vectors, search indexes)
- **File storage:** AWS S3 (every uploaded file; its public URL is saved in MongoDB)
- **Embeddings:** Google Gemini (`gemini-embedding-2`, one shared space for text, images, audio and video)
- **Answers:** Anthropic Claude

Each answer cites its sources as **Source N** chips (Source 1 is the best match). Click one to read the exact passage Claude used.

```
Browser (React, :5174) --/api--> FastAPI (:8001) --> MongoDB Atlas
                                      |--> Gemini (embeddings)
                                      '--> Claude (answers)
```

---

## 1. Prerequisites

- **Python 3.10+**
- **Node.js 18+** and npm
- A **MongoDB Atlas** cluster (the free M0 tier works)
- A **Gemini API key** from https://aistudio.google.com/apikey
- An **Anthropic API key** from https://console.anthropic.com/
- An **AWS access key** that can upload to your S3 bucket under `rag-demo/` (and a bucket whose objects are publicly readable)

---

## 2. MongoDB Atlas setup (one time)

1. In Atlas, open **Database Access** and create a database user (username and password).
2. Open **Network Access** and add your IP address. For quick testing you can use `0.0.0.0/0`, but don't use that for anything real.
3. Open your cluster, click **Connect**, then **Drivers**, choose **Python**, and copy the connection string. It looks like `mongodb+srv://<db_username>:<db_password>@cluster0.xxxxx.mongodb.net/`. Put your real username and password in it. URL-encode special characters in the password.

You don't need to create the database or collections yourself. The app creates them on the first upload.

---

## 3. Backend

```bash
cd backend

# create and activate a virtual environment
python -m venv .venv
# Windows (PowerShell):  .\.venv\Scripts\Activate.ps1
# Windows (cmd):         .venv\Scripts\activate.bat
# macOS / Linux:         source .venv/bin/activate

pip install -r requirements.txt

# create your config file
cp .env.example .env          # Windows: copy .env.example .env
```

Open `backend/.env` and fill in:

| Variable | What to put |
|---|---|
| `MONGODB_URI` | Your Atlas connection string from step 2 |
| `MONGODB_DB` | A database name, for example `hybrid_rag`. **No spaces.** |
| `GEMINI_API_KEY` | Your Gemini key |
| `ANTHROPIC_API_KEY` | Your Anthropic key |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Your AWS key pair. No spaces or quotes. |
| `S3_BUCKET`, `S3_REGION` | Bucket name and its region, for example `us-east-1` |
| `S3_USER_NAME` | Your name (lowercase). Files are stored at `rag-demo/<name>/<random-id>.<ext>`; other prefixes are denied |

The other values have working defaults. Don't commit `.env`; it's already in `.gitignore`.

Start the server:

```bash
python -m uvicorn main:app --port 8001
```

Check it's up: open http://localhost:8001/api/health. You should see `{"mongo":true,"gemini":true,"anthropic":true,"s3":true}`.

> The backend reads `.env` only at startup. Restart it after changing keys.

---

## 4. Create the Atlas search indexes

Both indexes live on the `chunks` collection, which exists only after your first upload.

1. Start the app (steps 3 and 5), then **upload at least one document**.
2. In a terminal, from the `backend` folder with the virtual environment active:

```bash
python setup_indexes.py
```

This creates and waits for two indexes:

- `vector_index`: Atlas Vector Search on the `embedding` field (768 dimensions, cosine). Used by both panels.
- `text_index`: Atlas Search (BM25) on the `text` field. Used by the Hybrid panel's keyword half.

It's safe to run again. It takes a minute or two for them to become ready.

**Without the indexes the app still works.** It falls back to computing similarity in Python for vectors and MongoDB's built-in `$text` for keywords. Each answer shows which engine was used, and a yellow label means a fallback. The fallbacks are slower and less accurate, so create the indexes before judging retrieval quality.

---

## 5. Frontend

In a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Open **http://localhost:5174**.

The dev server proxies `/api` to the backend on port 8001, so keep both running. If you want different ports, edit `frontend/vite.config.js` (frontend port and proxy target) and the `--port` you pass to uvicorn.

---

## 6. Try it

1. Upload some files in the left panel. Images and videos show as small thumbnails, audio gets a mini player. `sample_docs/` has ready-made fictional documents.
2. Type a question at the bottom and press **Enter**. It's sent to both panels. "Show me a cat" returns matching images, audio players and video players as well as text passages.
3. **Chat by file:** click the paperclip, attach an image, audio, video, text or PDF, and press send. You get similar files back. Nothing is stored.
4. Compare the answers and expand the sources in each panel.

### Learner pack

`learner_pack/` holds everything the **Sample questions** tab needs: 5 fictional PDFs, a chunking demo file, and generated images, audio and video. `learner_pack/QUESTIONS.md` says which strategy to pick for each file and lists all 24 questions with the expected result and what to observe. Zip the folder to hand it out.

### Chunking strategies

In the sidebar, open **Chunking strategy** and pick how each type of file is processed before you add it. The choice is saved with the file, so you can add the same file twice with different strategies and compare.

| Type | Strategies |
|---|---|
| Text, PDF | Fixed-size (default), Recursive, Structure-aware (cuts at headings), Parent and child (searches small pieces, sends the whole section to Claude) |
| Image | Whole image (default), Image + caption, Describe (Claude's description embedded with the picture), Text inside image (OCR via Claude) |
| Audio | Whole file (default), Fixed windows, Cut at silences, Transcript (Gemini speech-to-text) |
| Video | Whole video (default), Fixed windows, Overlapping windows, Scene cuts |

Audio and video pieces play from their start time. ffmpeg is bundled through `imageio-ffmpeg`. Each piece costs one Gemini embedding request, and one file can make at most 250 pieces (`MAX_CHUNKS_PER_FILE`).

### File rules

| Type | Allowed | Max |
|---|---|---|
| Text | `.txt` | 1 MB |
| PDF | `.pdf` | 10 MB, 50 pages |
| Image | PNG, JPG, WEBP | 5 MB |
| Audio | MP3, WAV | 10 MB, 60 s |
| Video | MP4 | 20 MB, 30 s |

At most 20 files of each type. Over-limit files are rejected with a message, in the browser and again on the server (which also checks the real file content). **Uploaded files are public** (anyone with the URL can open them) and are **deleted after 7 days**: MongoDB removes the records automatically. Don't upload anything private.

For a test that shows the difference between the two methods, upload the four PDFs in `sample_docs/benchmark/` and ask the questions in `sample_docs/benchmark/questions.md`. That file lists the correct answers. Exact IDs and part numbers are where Hybrid does noticeably better than vector search alone.

---

## How it works

1. **Upload:** the file is checked, then saved to S3. Text and PDFs are extracted (PDF tables are kept as tables) and split into chunks of about 500 words with 50 words of overlap. Table chunks repeat the header row, so each chunk is understandable alone.
2. **Embed:** text chunks are embedded with Gemini. Images, audio and video are embedded directly as one vector each. Everything lands in the same vector space, so the word "cat" can find a cat picture. Vectors, the S3 URL and a 7-day expiry go into MongoDB.
3. **Traditional:** the question is embedded, and the most similar items are found. Only results above a **score cutoff** are kept, so unrelated files don't appear. Text goes to Claude; images, audio and video are shown as matches.
4. **Hybrid:** vector search and keyword search each return their top results. They are merged by weighted Reciprocal Rank Fusion. Keyword results count `HYBRID_KW_WEIGHT` times as much (default 3), and a keyword hit that clearly dominates, such as an exact part number, is placed first.
5. **Answer:** Claude gets the top text chunks (never the media) and answers only from them, citing each one as "Source N". Source 1 is the best match, Source 2 the next best, and so on.

The cutoffs are in `backend/.env` (`MIN_SCORE_TEXT`, `MIN_SCORE_IMAGE`, `MIN_SCORE_AUDIO`, `MIN_SCORE_VIDEO`, `MIN_SCORE_FILE`). If good results are missing, lower them a little; if unrelated results show up, raise them. The video cutoff is a starting estimate, so check it with your own videos.

In the Hybrid panel each source also shows where it placed in the "Meaning" search (`Meaning #n`) and the "Words" search (`Words #n`). A dash means that search did not find it.

---

## Project layout

```
backend/
  main.py             FastAPI app: parsing, chunking, embeddings, search, chat
  setup_indexes.py    Creates the two Atlas search indexes
  requirements.txt
  .env.example        Copy to .env
frontend/
  src/App.jsx         The whole UI
  src/styles.css
  vite.config.js      Dev server port and /api proxy
sample_docs/          Fictional test documents and test questions

```

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Which services are configured |
| GET | `/api/docs` | List uploaded documents |
| GET | `/api/limits` | The file rules |
| POST | `/api/docs` | Upload files (multipart field `files`). Returns `{ok, errors}` |
| DELETE | `/api/docs/{id}` | Delete a document and its chunks |
| POST | `/api/chat/traditional` | `{ "question": "..." }` |
| POST | `/api/chat/hybrid` | `{ "question": "..." }` |
| POST | `/api/chat/file` | Find similar items to an attached file (multipart field `file`) |

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `database names cannot contain the character ' '` | `MONGODB_DB` contains a space. Use something like `hybrid_rag`. |
| Health shows `mongo: false` | `MONGODB_URI` is empty or still has `<db_password>`. |
| Backend errors or times out connecting to Mongo | Add your IP in Atlas **Network Access**. Check the username and password. |
| `429 RESOURCE_EXHAUSTED` from Gemini | You hit the Gemini rate limit. The free tier allows about **1,000 embedding requests per day**: each chunk uploaded and each question asked uses requests. Wait for the reset, use another key, or enable billing. |
| Answers say the context doesn't contain the information | The right chunk wasn't retrieved. Create the Atlas indexes (step 4), and try the Hybrid panel for exact IDs and codes. |
| Yellow `fallback` labels | The Atlas indexes are missing or not ready yet. Run `python setup_indexes.py`. |
| `S3 upload failed: AccessDenied` | The key must start with `rag-demo/` (the app does this) and no ACL may be sent. Check `S3_BUCKET`/`S3_REGION`. |
| `SignatureDoesNotMatch` | A typo, space or quote in the AWS values in `.env`. |
| Uploaded images/audio don't display, or download instead | The bucket must allow public reads. Files are served with the right `ContentType`. Open the file's URL in a browser to check. |
| Port already in use | Another app uses 8001 or 5174. Change the ports as described in step 5. |
| Changed `.env` but nothing changed | Restart the backend. |
| Re-uploading is slow or hits the limit | Each chunk costs one embedding request. Upload each document once. |

## Notes

- The embedding model returns **one** vector for a plain list of texts, so the backend sends each chunk as its own item. Don't change this, or only one chunk per upload will be stored.
- If you change `EMBED_DIM` or the embedding model, delete your documents and re-upload them, then recreate `vector_index` (delete it in Atlas first). Vectors from different models or sizes can't be compared.
- Don't put real secrets in the repository. `.env` is ignored by `.gitignore`.
