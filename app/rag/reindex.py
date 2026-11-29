"""Scoped migration into a separate collection, preserving the source index."""
import hashlib
import json
from collections import defaultdict
from dataclasses import asdict, dataclass

from qdrant_client import QdrantClient, models

from app.rag.chunking import DocumentChunk
from app.rag.embeddings import EmbeddingBackend, embed_chunks
from app.rag.sources import validate_hit
from app.rag.vector_store import SearchHit, VectorStore, _identifier, chunk_point_id


@dataclass(frozen=True)
class ReindexResult:
    space_id: str
    source_collection: str
    target_collection: str
    document_count: int
    chunk_count: int
    source_fingerprint: str


def _read_chunks(client: QdrantClient, collection: str, space_id: str) -> list[SearchHit]:
    scope = models.Filter(must=[models.FieldCondition(
        key="space_id", match=models.MatchValue(value=space_id),
    )])
    offset = None
    hits = []
    while True:
        points, offset = client.scroll(
            collection, scroll_filter=scope, limit=100, offset=offset,
            with_payload=True, with_vectors=False,
        )
        for point in points:
            payload = point.payload
            chunk = DocumentChunk(**{key: payload[key] for key in (
                "text", "source_name", "chunk_index", "page_numbers",
                "start_char", "end_char", "metadata",
            )})
            hit = SearchHit(str(point.id), 0.0, payload["space_id"], payload["document_id"], chunk)
            validate_hit(hit, space_id)
            expected = chunk_point_id(space_id, hit.document_id, chunk.chunk_index)
            if hit.point_id != expected:
                raise ValueError("Stored point identity does not match its document and chunk")
            hits.append(hit)
        if offset is None:
            return sorted(hits, key=lambda hit: hit.point_id)


def _fingerprint(hits: list[SearchHit]) -> str:
    content = json.dumps([asdict(hit) for hit in hits], sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(content.encode()).hexdigest()


def reindex_space(
    client: QdrantClient, embedding: EmbeddingBackend, *,
    source_collection: str, target_collection: str, space_id: str,
    dimension: int = 2560,
) -> ReindexResult:
    """Build a new scoped index. Collection activation belongs to deployment."""
    source_collection = _identifier(source_collection)
    target_collection = _identifier(target_collection)
    space_id = _identifier(space_id)
    if source_collection == target_collection:
        raise ValueError("Source and target collections must differ")
    hits = _read_chunks(client, source_collection, space_id)
    if not hits:
        raise ValueError("Source space has no chunks to migrate")
    original_fingerprint = _fingerprint(hits)
    target = VectorStore(client, collection=target_collection, dimension=dimension)
    target.ensure_collection()
    existing = _read_chunks(client, target_collection, space_id)
    source_by_id = {hit.point_id: hit for hit in hits}
    if any(source_by_id.get(hit.point_id) != hit for hit in existing):
        raise ValueError("Target space differs from the migration source; use an empty target space")
    documents = defaultdict(list)
    for hit in hits:
        documents[hit.document_id].append(hit.chunk)
    for document_id, chunks in documents.items():
        target.upsert(
            embed_chunks(chunks, embedding), space_id=space_id, document_id=document_id,
        )
    if _fingerprint(_read_chunks(client, source_collection, space_id)) != original_fingerprint:
        raise RuntimeError("Source changed during migration; target has not been activated")
    if _fingerprint(_read_chunks(client, target_collection, space_id)) != original_fingerprint:
        raise RuntimeError("Target metadata verification failed")
    return ReindexResult(
        space_id, source_collection, target_collection, len(documents),
        len(hits), original_fingerprint,
    )
