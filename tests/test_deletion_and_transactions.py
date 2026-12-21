from pathlib import Path

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

import app.api.routes.auth as auth_routes
import app.api.routes.document as doc_routes
import app.api.routes.spaces as spaces_routes
from app.services import qdrant_cleanup
from backend.models import Document, RagSpace, SpaceMember, User
from tests.conftest import TestingSessionLocal


@pytest.fixture(autouse=True)
def _mock_ingest(monkeypatch):
    monkeypatch.setattr(doc_routes, "ingest_document", lambda *a, **kw: None)


@pytest.fixture
def cleanup_calls(monkeypatch):
    calls = {"doc": [], "space": [], "auth_doc": [], "auth_space": []}

    monkeypatch.setattr(
        doc_routes,
        "delete_document_points",
        lambda space_id, document_id: calls["doc"].append((space_id, document_id)),
    )
    monkeypatch.setattr(
        spaces_routes,
        "delete_space_points",
        lambda space_id: calls["space"].append(space_id),
    )
    monkeypatch.setattr(
        auth_routes,
        "delete_document_points",
        lambda space_id, document_id: calls["auth_doc"].append((space_id, document_id)),
    )
    monkeypatch.setattr(
        auth_routes,
        "delete_space_points",
        lambda space_id: calls["auth_space"].append(space_id),
    )
    return calls


def _create_space(client, headers, *, name="S", access_mode="private"):
    return client.post(
        "/spaces",
        headers=headers,
        json={"name": name, "faculty": "", "owner_id": 1, "access_mode": access_mode},
    ).json()["id"]


def _upload_doc(client, headers, space_id, filename="lecture.txt", content=b"hello world"):
    r = client.post(
        f"/spaces/{space_id}/documents",
        headers=headers,
        files={"file": (filename, content, "text/plain")},
    )
    assert r.status_code == 201, r.text
    return int(r.json()["id"])


def test_delete_document_removes_db_file_and_qdrant(client, make_user, cleanup_calls):
    u = make_user()
    sid = _create_space(client, u["headers"])
    doc_id = _upload_doc(client, u["headers"], sid)

    with TestingSessionLocal() as db:
        doc = db.get(Document, doc_id)
        assert doc is not None
        file_path = Path(doc.file_path)
    assert file_path.exists()

    r = client.delete(f"/spaces/{sid}/documents/{doc_id}", headers=u["headers"])
    assert r.status_code == 204

    with TestingSessionLocal() as db:
        assert db.get(Document, doc_id) is None
    assert not file_path.exists()
    assert cleanup_calls["doc"] == [(str(sid), str(doc_id))]


def test_delete_space_cascades_documents_members_files_and_qdrant(
    client, make_user, cleanup_calls
):
    u = make_user()
    sid = _create_space(client, u["headers"])
    doc_id = _upload_doc(client, u["headers"], sid)

    with TestingSessionLocal() as db:
        doc = db.get(Document, doc_id)
        assert doc is not None
        file_path = Path(doc.file_path)
        assert db.scalar(select(SpaceMember).where(SpaceMember.space_id == sid)) is not None

    r = client.delete(f"/spaces/{sid}", headers=u["headers"])
    assert r.status_code == 204

    with TestingSessionLocal() as db:
        assert db.get(RagSpace, sid) is None
        assert db.get(Document, doc_id) is None
        assert db.scalar(select(SpaceMember).where(SpaceMember.space_id == sid)) is None

    assert not file_path.exists()
    assert not (Path("storage/spaces") / str(sid)).exists()
    assert cleanup_calls["space"] == [str(sid)]


def test_delete_user_cascades_spaces_documents_members_and_qdrant(
    client, make_user, cleanup_calls
):
    u = make_user()
    sid = _create_space(client, u["headers"])
    doc_id = _upload_doc(client, u["headers"], sid)

    with TestingSessionLocal() as db:
        doc = db.get(Document, doc_id)
        assert doc is not None
        file_path = Path(doc.file_path)

    r = client.request(
        "DELETE",
        "/auth/me",
        headers=u["headers"],
        json={"password": u["password"]},
    )
    assert r.status_code == 204

    with TestingSessionLocal() as db:
        assert db.get(User, u["user_id"]) is None
        assert db.get(RagSpace, sid) is None
        assert db.get(Document, doc_id) is None
        assert db.scalar(select(SpaceMember).where(SpaceMember.space_id == sid)) is None

    assert not file_path.exists()
    assert not (Path("storage/spaces") / str(sid)).exists()
    assert cleanup_calls["auth_space"] == [str(sid)]
    #assert (str(sid), str(doc_id)) in cleanup_calls["auth_doc"]
    assert cleanup_calls["auth_doc"] == []
    # сессия тоже удалена
    assert client.get("/auth/me", headers=u["headers"]).status_code == 401


def test_delete_document_keeps_db_consistent_when_qdrant_unavailable(
    client, make_user, monkeypatch
):
    class BrokenQdrantClient:
        def __init__(self, *a, **kw):
            raise RuntimeError("qdrant down")

    monkeypatch.setattr(qdrant_cleanup, "QdrantClient", BrokenQdrantClient)

    u = make_user()
    sid = _create_space(client, u["headers"])
    doc_id = _upload_doc(client, u["headers"], sid)

    r = client.delete(f"/spaces/{sid}/documents/{doc_id}", headers=u["headers"])
    assert r.status_code == 204

    with TestingSessionLocal() as db:
        assert db.get(Document, doc_id) is None


def test_delete_space_keeps_db_consistent_when_qdrant_unavailable(
    client, make_user, monkeypatch
):
    class BrokenQdrantClient:
        def __init__(self, *a, **kw):
            raise RuntimeError("qdrant down")

    monkeypatch.setattr(qdrant_cleanup, "QdrantClient", BrokenQdrantClient)

    u = make_user()
    sid = _create_space(client, u["headers"])
    doc_id = _upload_doc(client, u["headers"], sid)

    r = client.delete(f"/spaces/{sid}", headers=u["headers"])
    assert r.status_code == 204

    with TestingSessionLocal() as db:
        assert db.get(RagSpace, sid) is None
        assert db.get(Document, doc_id) is None


def test_delete_user_keeps_db_consistent_when_qdrant_unavailable(
    client, make_user, monkeypatch
):
    class BrokenQdrantClient:
        def __init__(self, *a, **kw):
            raise RuntimeError("qdrant down")

    monkeypatch.setattr(qdrant_cleanup, "QdrantClient", BrokenQdrantClient)

    u = make_user()
    sid = _create_space(client, u["headers"])
    doc_id = _upload_doc(client, u["headers"], sid)

    r = client.request(
        "DELETE",
        "/auth/me",
        headers=u["headers"],
        json={"password": u["password"]},
    )
    assert r.status_code == 204

    with TestingSessionLocal() as db:
        assert db.get(User, u["user_id"]) is None
        assert db.get(RagSpace, sid) is None
        assert db.get(Document, doc_id) is None
def test_delete_document_rolls_back_on_db_commit_failure(
    client, make_user, cleanup_calls, monkeypatch
):
    u = make_user()
    sid = _create_space(client, u["headers"])
    doc_id = _upload_doc(client, u["headers"], sid)

    with TestingSessionLocal() as db:
        doc = db.get(Document, doc_id)
        assert doc is not None
        file_path = Path(doc.file_path)
    assert file_path.exists()

    def failing_commit(self):
        raise RuntimeError("db commit failed")

    with monkeypatch.context() as m:
        m.setattr(Session, "commit", failing_commit)
        with pytest.raises(RuntimeError, match="db commit failed"):
            client.delete(f"/spaces/{sid}/documents/{doc_id}", headers=u["headers"])

    with TestingSessionLocal() as db:
        assert db.get(Document, doc_id) is not None

    assert file_path.exists()
    assert cleanup_calls["doc"] == []
