import logging

from qdrant_client import QdrantClient, models

from backend.core.config import settings

logger = logging.getLogger(__name__)

COLLECTION = "rag_chunks_v1"


def _delete_points(filter_: models.Filter, *, context: str) -> None:
    client = None
    try:
        client = QdrantClient(
            url=settings.qdrant_url,
            timeout=60.0,
            check_compatibility=False,
        )
        if not client.collection_exists(COLLECTION):
            return
        client.delete(
            collection_name=COLLECTION,
            points_selector=models.FilterSelector(filter=filter_),
            wait=True,
        )
    except Exception:
        logger.exception("qdrant cleanup failed: %s", context)
    finally:
        if client is not None:
            try:
                client.close()
            except Exception:
                logger.exception("qdrant client close failed: %s", context)


def delete_document_points(space_id: str, document_id: str) -> None:
    _delete_points(
        models.Filter(must=[
            models.FieldCondition(
                key="space_id", match=models.MatchValue(value=space_id)
            ),
            models.FieldCondition(
                key="document_id", match=models.MatchValue(value=document_id)
            ),
        ]),
        context=f"space_id={space_id} document_id={document_id}",
    )


def delete_space_points(space_id: str) -> None:
    _delete_points(
        models.Filter(must=[
            models.FieldCondition(
                key="space_id", match=models.MatchValue(value=space_id)
            ),
        ]),
        context=f"space_id={space_id}",
    )