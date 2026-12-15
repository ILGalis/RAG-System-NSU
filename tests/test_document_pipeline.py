from types import SimpleNamespace

import pytest

from app.api.routes import document as doc_routes
from app.rag.integration import RAGOperationError
from app.services import ingest as ingest_service
from backend.models import Document
from tests.conftest import TestingSessionLocal


@pytest.fixture(autouse=True)
def _use_test_db(monkeypatch):
    monkeypatch.setattr(ingest_service, "SessionLocal", TestingSessionLocal)


@pytest.fixture
def uploaded_doc(client, make_user, monkeypatch):
    monkeypatch.setattr(doc_routes, "ingest_document", lambda *a, **kw: None)
    u = make_user()
    sid = client.post(
        "/spaces",
        headers=u["headers"],
        json={"name": "S", "owner_id": 1, "access_mode": "private"},
    ).json()["id"]
    r = client.post(
        f"/spaces/{sid}/documents",
        headers=u["headers"],
        files={"file": ("lecture.txt", b"hello world", "text/plain")},
    )
    assert r.status_code == 201, r.text
    return int(r.json()["id"]), sid


def test_ingest_success_pending_to_ready(uploaded_doc, monkeypatch):
    doc_id, _ = uploaded_doc

    class FakeApp:
        def ingest_document(self, **kwargs):
            return SimpleNamespace(point_ids=["p1", "p2"])

    monkeypatch.setattr(ingest_service, "get_rag_app", lambda: FakeApp())
    ingest_service.ingest_document(doc_id)

    with TestingSessionLocal() as db:
        doc = db.get(Document, doc_id)
        assert doc is not None
        assert doc.status == "ready"
        assert doc.error_message is None


def test_ingest_failure_sets_error_message(uploaded_doc, monkeypatch):
    doc_id, _ = uploaded_doc

    class FakeApp:
        def ingest_document(self, **kwargs):
            raise RAGOperationError("embedding_failed", "Cannot encode")

    monkeypatch.setattr(ingest_service, "get_rag_app", lambda: FakeApp())
    ingest_service.ingest_document(doc_id)

    with TestingSessionLocal() as db:
        doc = db.get(Document, doc_id)
        assert doc is not None
        assert doc.status == "failed"
        assert "embedding_failed" in (doc.error_message or "")


def test_ingest_deleted_during_processing_cleans_qdrant(uploaded_doc, monkeypatch):
    doc_id, sid = uploaded_doc
    cleaned = []

    class FakeApp:
        def ingest_document(self, **kwargs):
            with TestingSessionLocal() as db2:
                d = db2.get(Document, doc_id)
                if d is not None:
                    db2.delete(d)
                    db2.commit()
            return SimpleNamespace(point_ids=["p1"])

    monkeypatch.setattr(ingest_service, "get_rag_app", lambda: FakeApp())
    monkeypatch.setattr(
        ingest_service,
        "delete_document_points",
        lambda space_id, document_id: cleaned.append((space_id, document_id)),
    )

    ingest_service.ingest_document(doc_id)

    assert cleaned == [(str(sid), str(doc_id))]
    with TestingSessionLocal() as db:
        assert db.get(Document, doc_id) is None