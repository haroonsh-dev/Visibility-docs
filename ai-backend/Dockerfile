FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    DEBIAN_FRONTEND=noninteractive \
    USE_GPU=false

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    tesseract-ocr \
    tesseract-ocr-eng \
    poppler-utils \
    libgl1-mesa-glx \
    libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Bake the production models into the image so container start needs no network
# and no multi-GB first-boot download over a thin uplink:
#   - BAAI/bge-large-en-v1.5  (1024-dim embeddings — matches the Pinecone index)
#   - cross-encoder/ms-marco-MiniLM-L-6-v2  (RAG reranker)
# The embedding model is saved to the exact path embedding_service.py looks for
# first (data/local_models/<safe_name>), so startup skips the download entirely.
ARG EMBEDDING_MODEL=BAAI/bge-large-en-v1.5
ENV EMBEDDING_MODEL=${EMBEDDING_MODEL}
RUN python - <<'PY'
import os
from sentence_transformers import SentenceTransformer, CrossEncoder
name = os.environ["EMBEDDING_MODEL"]
safe = name.replace("/", "_").replace("-", "_")
dest = os.path.join("/app", "data", "local_models", safe)
os.makedirs(dest, exist_ok=True)
SentenceTransformer(name, device="cpu").save(dest)
CrossEncoder("cross-encoder/ms-marco-MiniLM-L-6-v2", device="cpu")
print("baked:", dest)
PY

COPY . .

RUN mkdir -p /app/uploads /app/processed

EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
