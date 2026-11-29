# vectorlab — embeddings + in-memory ChromaDB for /vectorplayground.
#
#   docker build -t ghcr.io/notbobutah/goreactchat/vectorlab vectorlab
#
# Runs as a sidecar in the lumi-go-api pod, bound to 127.0.0.1; the Go server
# is the only thing that talks to it.
FROM python:3.12-slim

LABEL org.opencontainers.image.source="https://github.com/notbobutah/GoReactChat"
LABEL org.opencontainers.image.description="lumi-go vector playground (all-MiniLM-L6-v2 + in-memory ChromaDB)"

# HOME decides where Chroma looks for the ONNX model (~/.cache/chroma). Fixing
# it here, and downloading at build time, bakes the model into the image: the
# pod never fetches anything at boot and can run on a read-only root.
ENV HOME=/app \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    ANONYMIZED_TELEMETRY=False

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

RUN python -c "from chromadb.utils.embedding_functions.onnx_mini_lm_l6_v2 import ONNXMiniLM_L6_V2 as M; M()(['warm'])" \
 && chmod -R a+rX /app/.cache

COPY app.py attention.py ./

# Matches the api container's uid so the pod has one non-root identity.
USER 65532:65532

EXPOSE 8000
ENV VECTORLAB_HOST=127.0.0.1 VECTORLAB_PORT=8000
CMD ["sh", "-c", "exec uvicorn app:app --host \"$VECTORLAB_HOST\" --port \"$VECTORLAB_PORT\" --no-access-log"]
