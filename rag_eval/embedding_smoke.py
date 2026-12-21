"""Explicit real-model check with in-memory Qdrant and no paid API calls."""
import json
import math
from dataclasses import asdict

from qdrant_client import QdrantClient

from app.rag.chunking import DocumentChunk
from app.rag.embeddings import QwenEmbeddingBackend, embed_chunks
from app.rag.retrieval import Retriever
from app.rag.vector_store import VectorStore


def main() -> None:
    backend = QwenEmbeddingBackend()
    chunks = [
        DocumentChunk(
            "Экзамен по математическому анализу состоится во вторник.",
            "smoke.txt", 0,
        ),
    ]
    embedded = embed_chunks(chunks, backend)
    client = QdrantClient(":memory:")
    try:
        store = VectorStore(client)
        store.ensure_collection()
        store.upsert(embedded, space_id="smoke", document_id="schedule")
        hits = Retriever(backend, store).retrieve(
            "Когда состоится экзамен?", space_id="smoke",
        )
        assert len(hits) == 1 and hits[0].document_id == "schedule"
        assert store.search(embedded[0].vector, space_id="other") == []
    finally:
        client.close()
    print(json.dumps({
        "config": asdict(backend.config),
        "dimension": len(embedded[0].vector),
        "norm": math.sqrt(sum(v * v for v in embedded[0].vector)),
        "retrieved_document_id": hits[0].document_id,
        "space_isolation": True,
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
