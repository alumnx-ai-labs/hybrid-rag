"""Create the Atlas Vector Search + Atlas Search indexes on <MONGODB_DB>.chunks. Safe to re-run."""
import os, time
from dotenv import load_dotenv
from pymongo.operations import SearchIndexModel
import main

load_dotenv(override=True)
d = main.db()
dim = int(main.cfg("EMBED_DIM", "768"))
existing = {i["name"] for i in d.chunks.list_search_indexes()}

wanted = [
    SearchIndexModel(name="vector_index", type="vectorSearch", definition={
        "fields": [{"type": "vector", "path": "embedding", "numDimensions": dim, "similarity": "cosine"},
                   {"type": "filter", "path": "kind"}]}),
    SearchIndexModel(name="text_index", type="search", definition={
        "mappings": {"dynamic": False, "fields": {"text": {"type": "string"}}}}),
]
for m in wanted:
    name = m.document["name"]
    if name == "vector_index" and name in existing:
        cur = next(i for i in d.chunks.list_search_indexes() if i["name"] == name)
        if any(f.get("path") == "kind" for f in cur["latestDefinition"]["fields"]):
            print("exists:", name)
        else:  # older index without the `kind` filter: update it in place
            d.chunks.update_search_index(name, m.document["definition"])
            print("updated:", name, "(added kind filter)")
    elif name in existing:
        print("exists:", name)
    else:
        d.chunks.create_search_indexes([m])
        print("created:", name)

print("waiting until queryable...")
for _ in range(60):
    st = {i["name"]: i.get("queryable") for i in d.chunks.list_search_indexes()}
    print(st)
    if all(st.get(n) for n in ("vector_index", "text_index")):
        break
    time.sleep(5)
