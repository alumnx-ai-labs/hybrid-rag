# RAG Compare: learner pack

Everything in this folder is fictional and safe to share: made-up companies, people, part numbers and incidents. The images, audio and video were generated for this pack.

## 1. Add the files (with the right strategy)

Open **Chunking strategy** in the sidebar and pick the strategy **before** adding each file. A strategy change only affects files added afterwards. Add a few files at a time: the free Gemini key has a per-minute limit.

| File | Strategy to select |
|---|---|
| `1_documents/*.pdf` (all 5) | Text & PDF: **Fixed-size** (default) |
| `2_chunking_demo/handbook_long.txt` | Add it **three times**: **Fixed-size**, then **Structure-aware**, then **Parent and child** |
| `3_media/sunset.png` | Image: **Image + caption**, caption `Orange sunset over the sea` |
| `3_media/sales_chart.png` | Image: **Describe, then embed** |
| `3_media/dock_sign.png` | Image: **Text inside image (OCR)** |
| `3_media/safety_announcement.wav` | Audio: **Transcript** |
| `3_media/beach_welcome.wav` | Audio: **Whole file** |
| `3_media/three_scenes.mp4` | Video: **Scene cuts** |
| `3_media/sunset_query.png` | **Do not upload.** Attach it with the paperclip (question 24) |

After the first upload, run `python setup_indexes.py` in `backend/` (once). The free Atlas tier allows 3 search indexes per cluster and the app uses 2, so use your own cluster.

## 2. Ask the questions

The same questions are in the app's **Sample questions** tab, where **Ask this** runs them. Results were checked against a knowledge base built only from this pack; cosine scores can vary slightly.

### Exact identifiers

Part numbers, incident IDs and error codes carry little semantic content, so their embeddings are weak. BM25 matches the exact token.

**1. What is the unit price of part BLT-4061-D?**  
Expected: USD 2.57 (Bolt size L, Orsini Works)  
Needs: 1_documents/2_parts_catalog.pdf  

> **What to observe:** Traditional answers that the context does not include BLT-4061-D: the chunk with that row was not in its top 5. In Hybrid the same chunk is vector rank 17 but BM25 rank 1, so RRF puts it first. Hover the Source chip to see both ranks.

**2. What was the root cause of incident INC-2026-0101?**  
Expected: A bad deploy that was rolled back (billing-api, SEV1)  
Needs: 1_documents/3_incident_log.pdf  

> **What to observe:** Traditional retrieves other incident ranges (it lists INC-2026-0001 to 0007, 0015 to 0021 …) because every log chunk looks alike to the embedding. Hybrid: the right chunk is vector rank 6, BM25 rank 1.

**3. Which incident had error ERR-6771, and how was it resolved?**  
Expected: INC-2026-0140, resolved by tuning the retry policy  
Needs: 1_documents/3_incident_log.pdf  

> **What to observe:** A reverse lookup by error code. Traditional reports that no incident has ERR-6771. Hybrid finds it through BM25 and the LLM answers with the incident, service and fix.

### Ranking

Compare the rank of the cited source in each panel. With a smaller top-k, a lower-ranked chunk would be lost.

**4. Who supplies part BLT-4166-D, and what is its lead time?**  
Expected: Brightline Parts, 3 days  
Needs: 1_documents/2_parts_catalog.pdf  

> **What to observe:** Traditional cites Source 4; Hybrid cites Source 1 (tag "Vector + BM25"). Open the sources: the near-identical part BLT-4166-B (Orsini Works) also appears, which is exactly what confuses embeddings.

### Paraphrases and names

The question wording differs from the document, or asks for a person by name.

**5. Which department is EMP-10855 in, and where is the office?**  
Expected: Marta Okoye: Legal, Lisbon  
Needs: 1_documents/1_employee_directory.pdf  

> **What to observe:** Both answer correctly in our run. This is luck for vector search: across 100 ID lookups in our benchmark, vector search had the right chunk in its top 5 only about 44% of the time, Hybrid about 99%. Try other IDs from the PDF.

**6. What is the extension of Sarah Hartman?**  
Expected: 5198 (EMP-10288)  
Needs: 1_documents/1_employee_directory.pdf  

> **What to observe:** Names have meaning to embeddings, so both panels find it. Both also mention the near-duplicate "Sarah Hartmann" (one letter different, a different person): the LLM separates them only because the right chunk was retrieved.

**7. What should I do if my laptop is stolen?**  
Expected: Report it to security within one hour  
Needs: 1_documents/4_employee_handbook.pdf or 2_chunking_demo/handbook_long.txt  

> **What to observe:** Both answer. The documents say "lost or stolen laptop"; the shared words help BM25 a little, but vector search alone already ranks the right chunk first.

**8. Can I work from abroad for a month?**  
Expected: More than 20 days a year in another country needs approval (Helix Dynamics)  
Needs: 1_documents/4_employee_handbook.pdf  

> **What to observe:** The handbook never says "abroad" or "month"; it says "another country" and "20 days". The right chunk is still vector rank 1. Both answers say the context only partly answers it: a correct, grounded answer, not a failure.

**9. How much time off do new parents get?**  
Expected: 16 weeks at full pay for each parent  
Needs: 1_documents/4_employee_handbook.pdf  

> **What to observe:** The handbook says "parental leave", not "new parents" or "time off". A pure paraphrase: both panels retrieve it at rank 1.

**10. Is there money for me to attend a conference?**  
Expected: Yes: a yearly learning budget of 1200 dollars  
Needs: 1_documents/4_employee_handbook.pdf  

> **What to observe:** "Money" and "attend" are not in the text ("learning budget", "courses, books and conferences"). Both answer. Compare the source lists: Traditional ranks the Orbit Labs handbook first, Hybrid ranks the Helix handbook (the one with the answer) first.

### Counting over a whole file

Retrieval returns the top 5 chunks. Check whether the answer can be built from those chunks alone.

**11. How many SEV1 incidents were there in total?**  
Expected: Needs a count over the whole log  
Needs: 1_documents/3_incident_log.pdf  

> **What to observe:** In our run Traditional said 9 and Hybrid said 15: each counted only the rows in its own 5 chunks, and both said the total is probably incomplete. The fix is not better chunking but a different tool (a database count).

**12. Which supplier has the most parts?**  
Expected: Needs a count over the whole catalog  
Needs: 1_documents/2_parts_catalog.pdf  

> **What to observe:** The two panels named different suppliers (Altona Metals vs Brightline Parts) because they retrieved different pages. Neither answer can be trusted. Good example of a confident-sounding answer built on partial context.

**13. Who was the top scorer of the Continental Cup?**  
Expected: Tomas Kasprzak (Ostrava Isles), 5 goals  
Needs: 1_documents/continental_cup_stats.pdf  

> **What to observe:** Looks like counting but works: the player table is small (6 chunks) and the top chunks include the scorer rows, so both panels answer correctly. Whether "counting" works depends on whether all relevant rows fit in the top-k.

### Out of scope

Questions the files do not cover.

**14. What is the capital of France?**  
Expected: Not in the files  
Needs: any files  

> **What to observe:** "No chunks passed the similarity threshold", and the LLM is never called, even though it knows the answer. That is the intended behaviour of a grounded system.

**15. quantum physics**  
Expected: Not in the files  
Needs: any files  

> **What to observe:** One weak chunk (cos ≈ 0.61, a handbook) passes the threshold, so the LLM is called, and it says the context has nothing on quantum physics. The threshold is the first filter; the "answer only from context" instruction is the second.

### Comparing chunking strategies

Add 2_chunking_demo/handbook_long.txt three times: Fixed-size, Structure-aware, and Parent and child. Then compare which copy ranks highest.

**16. Who is allowed to work remotely and how many days?**  
Expected: Up to three days a week with manager approval  
Needs: handbook_long.txt × 3 strategies  

> **What to observe:** In Traditional, look at the cos score per copy: Parent and child ≈ 0.79, Structure-aware ≈ 0.76, Fixed-size ≈ 0.75 (last). The fixed-size chunk mixes remote work, expenses and security, which dilutes its vector. Traditional also pulls in the second handbook and compares both companies.

**17. When do expense claims need a receipt?**  
Expected: For any amount above twenty-five dollars (Orbit Labs)  
Needs: handbook_long.txt × 3 strategies  

> **What to observe:** Same pattern: Parent and child ≈ 0.80, Structure-aware ≈ 0.76, Fixed-size ≈ 0.72. Focused chunks match a focused question better. Note that Traditional reports two different rules (the two handbooks disagree) while Hybrid answers from Orbit Labs only.

### Pictures, sound and video

Media is retrieved with multimodal embeddings and shown as results. The LLM only receives text chunks. Each file must be added with the strategy named under "Needs".

**18. a sunset over the sea**  
Expected: sunset.png  
Needs: 3_media/sunset.png with Image + caption ("Orange sunset over the sea")  

> **What to observe:** Returned at cos ≈ 0.49 with no text chunks, so no LLM answer is generated. The picture and its caption are embedded together into one vector.

**19. a bar chart of monthly sales**  
Expected: sales_chart.png  
Needs: 3_media/sales_chart.png with Describe, then embed  

> **What to observe:** Returned at cos ≈ 0.54. At upload Claude wrote a short description, embedded together with the image; the card shows that description.

**20. What are the delivery hours at loading dock B?**  
Expected: dock_sign.png (7am – 3pm)  
Needs: 3_media/dock_sign.png with Text inside image (OCR)  

> **What to observe:** A text question retrieves a picture at cos ≈ 0.84: the words in the sign were extracted at upload and embedded as text. Add the same picture with "Whole image" and it is no longer found by this question.

**21. What should I do if there is a fire?**  
Expected: The answer is in safety_announcement.wav  
Needs: 3_media/safety_announcement.wav with Transcript  

> **What to observe:** The audio is found (cos ≈ 0.76) and its transcript is shown, but the written answer says the documents have nothing about fire. That is correct: the LLM only reads text chunks, not media transcripts. Play the clip to hear the answer.

**22. someone talking about the beach and seagulls**  
Expected: beach_welcome.wav  
Needs: 3_media/beach_welcome.wav with Whole file  

> **What to observe:** Found at cos ≈ 0.70 with no transcript at all: the audio itself was embedded. Audio has the highest baseline similarity, so its threshold (MIN_SCORE_AUDIO) is the strictest.

**23. a video with a green screen**  
Expected: three_scenes.mp4, 0:08 – 0:12  
Needs: 3_media/three_scenes.mp4 with Scene cuts  

> **What to observe:** Scene cuts split the video into 3 parts (red, blue, green). Only the green part matches, and the player starts at 0:08 and stops at 0:12. With "Whole video" you would get the full clip instead.

**24. Attach 3_media/sunset_query.png with the paperclip**  
Expected: sunset.png  
Needs: sunset.png uploaded; do not upload sunset_query.png  

> **What to observe:** A different sunset picture finds sunset.png at cos ≈ 0.91. Image-to-image similarity is only reliable for very similar pictures; for other attachments the app labels the picture first and searches with that label.

