import logging
from threading import Lock

import httpx
from qdrant_client import QdrantClient
from sqlalchemy.orm.exc import ObjectDeletedError, StaleDataError

from app.core.ids import document_id_str, space_id_str
from app.rag.embeddings import MLXEmbeddingBackend
from app.rag.integration import RAGApplication, RAGOperationError
from app.rag.llm import OpenRouterProvider
from app.rag.vector_store import VectorStore
from app.services.qdrant_cleanup import delete_document_points
from backend.core.config import settings
from backend.db.connection import SessionLocal
from backend.models import Document

logger = logging.getLogger(__name__)

_app: RAGApplication | None = None
_app_lock = Lock()


def get_rag_app() -> RAGApplication:
    global _app
    if _app is None:
        with _app_lock:
            if _app is None:
                client = QdrantClient(url=settings.qdrant_url, timeout=60.0)
                store = VectorStore(client)
                store.ensure_collection()

                embedding = MLXEmbeddingBackend()
                http_client = httpx.Client()
                provider = OpenRouterProvider(http_client)

                _app = RAGApplication(embedding=embedding, store=store, provider=provider)
    return _app


def _cleanup_if_deleted(document_id: int, space_id_value: str, doc_id_value: str) -> None:
    check = SessionLocal()
    try:
        alive = check.get(Document, document_id) is not None
    finally:
        check.close()

    if not alive:
        delete_document_points(space_id_value, doc_id_value)
        logger.warning("Document %s deleted during ingestion, cleaned up Qdrant", document_id)


def ingest_document(document_id: int) -> None:
    db = SessionLocal()
    try:
        doc = db.get(Document, document_id)
        if doc is None:
            logger.warning("ingest_document(%s): not found", document_id)
            return

        space_id_value = space_id_str(doc.space_id)
        doc_id_value = document_id_str(doc.id)
        file_path = doc.file_path
        source_name = doc.source_name

        doc.status = "processing"
        try:
            db.commit()
        except (StaleDataError, ObjectDeletedError):
            db.rollback()
            _cleanup_if_deleted(document_id, space_id_value, doc_id_value)
            return

        try:
            app = get_rag_app()
            result = app.ingest_document(
                path=file_path,
                space_id=space_id_value,
                document_id=doc_id_value,
                source_name=source_name,
            )
            doc.status = "ready"
            doc.error_message = None
            logger.info("ingest_document(%s) success: %d points", document_id, len(result.point_ids))
        except RAGOperationError as exc:
            logger.error("ingest_document(%s) RAG error: %s - %s", document_id, exc.code, exc)
            doc.status = "failed"
            doc.error_message = f"{exc.code}: {exc}"[:2000]
        except Exception as exc:
            logger.exception("ingest_document(%s) unexpected error", document_id)
            doc.status = "failed"
            doc.error_message = str(exc)[:2000]

        try:
            db.commit()
        except (StaleDataError, ObjectDeletedError):
            db.rollback()
            logger.warning("Document %s was deleted during ingestion, status not saved", document_id)

        _cleanup_if_deleted(document_id, space_id_value, doc_id_value)
    finally:
        db.close()