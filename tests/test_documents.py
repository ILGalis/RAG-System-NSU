from pathlib import Path
from urllib.parse import quote, unquote

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

import app.api.routes.document as doc_routes
from backend.models import Document
from tests.conftest import TestingSessionLocal

PDF_BYTES = b"%PDF-1.4\nfake\n"
TXT_BYTES = b"hello\n"
#@pytest.fixture(autouse=True)
#def _no_ingest(monkeypatch):
#    """BackgroundTasks не должны ходить в БД во время тестов."""
#    monkeypatch.setattr(
#        "app.api.routes.document",
#        lambda *a, **kw: None,
#   )
@pytest.fixture(autouse=True)
def _no_qdrant(monkeypatch):
    monkeypatch.setattr("app.services.qdrant_cleanup.delete_document_points", lambda *a, **kw: None)
    monkeypatch.setattr("app.services.qdrant_cleanup.delete_space_points", lambda *a, **kw: None)
@pytest.fixture(autouse=True)
def _no_ingest(monkeypatch):
    monkeypatch.setattr(doc_routes, "ingest_document", lambda *a, **kw: None)

def _upload(client, headers, space_id, filename, content, mime="text/plain"):
    return client.post(
        f"/spaces/{space_id}/documents",
        headers=headers,
        files={"file": (filename, content, mime)},
    )


def _create_space(client, headers, *, name="S", access_mode="private"):
    return client.post(
        "/spaces",
        headers=headers,
        json={"name": name, "faculty": "", "owner_id": 1, "access_mode": access_mode},
    ).json()["id"]


def test_upload_txt_by_owner(client, make_user):
    u = make_user()
    sid = _create_space(client, u["headers"])
    r = _upload(client, u["headers"], sid, "notes.txt", TXT_BYTES)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["status"] == "pending"
    assert body["file_type"] == "txt"
    assert body["source_name"] == "notes.txt"
    assert isinstance(body["id"], str)
    assert isinstance(body["space_id"], str)
    assert body["space_id"] == str(sid)


def test_upload_rejects_non_owner(client, make_user):
    owner = make_user("o@g.nsu.ru")
    other = make_user("x@g.nsu.ru")
    sid = _create_space(client, owner["headers"])
    r = _upload(client, other["headers"], sid, "a.txt", TXT_BYTES)
    assert r.status_code == 403


def test_upload_rejects_bad_extension(client, make_user):
    u = make_user()
    sid = _create_space(client, u["headers"])
    r = _upload(client, u["headers"], sid, "virus.exe", b"x")
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "invalid_file_type"


def test_upload_rejects_empty_file(client, make_user):
    u = make_user()
    sid = _create_space(client, u["headers"])
    r = _upload(client, u["headers"], sid, "empty.txt", b"")
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "empty_file"


def test_list_documents_filters_by_space(client, make_user):
    u = make_user()
    sid1 = _create_space(client, u["headers"], name="one")
    sid2 = _create_space(client, u["headers"], name="two")
    _upload(client, u["headers"], sid1, "a.txt", TXT_BYTES)
    _upload(client, u["headers"], sid2, "b.txt", TXT_BYTES)

    r = client.get(f"/spaces/{sid1}/documents", headers=u["headers"])
    assert r.status_code == 200
    names = [d["source_name"] for d in r.json()]
    assert names == ["a.txt"]


def test_delete_document_removes_file(client, make_user):
    u = make_user()
    sid = _create_space(client, u["headers"])
    doc = _upload(client, u["headers"], sid, "gone.txt", TXT_BYTES).json()
    file_path = None
    with TestingSessionLocal() as db:
        row = db.scalar(select(Document).where(Document.id == int(doc["id"])))
        file_path = Path(row.file_path)
        assert file_path.exists()

    r = client.delete(f"/spaces/{sid}/documents/{doc['id']}", headers=u["headers"])
    assert r.status_code == 204
    assert not file_path.exists()


def test_document_not_found(client, make_user):
    u = make_user()
    sid = _create_space(client, u["headers"])
    r = client.get(f"/spaces/{sid}/documents/9999", headers=u["headers"])
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "document_not_found"

def test_upload_rejects_too_large(client, make_user, monkeypatch):
    from app.api.routes import document as doc_routes

    u = make_user()
    sid = _create_space(client, u["headers"])
    monkeypatch.setattr(doc_routes, "MAX_FILE_SIZE", 16)

    r = _upload(client, u["headers"], sid, "big.txt", b"x" * 100)
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "file_too_large"


def test_cannot_access_foreign_document(client, make_user):
    owner = make_user("o@g.nsu.ru")
    other = make_user("x@g.nsu.ru")
    sid_owner = _create_space(client, owner["headers"], name="owner-space")
    sid_other = _create_space(client, other["headers"], name="other-space")

    doc = _upload(client, owner["headers"], sid_owner, "a.txt", TXT_BYTES).json()
    doc_id = doc["id"]

    # other запрашивает свой space + чужой document_id → 404 (документа нет в этом space)
    r = client.get(f"/spaces/{sid_other}/documents/{doc_id}", headers=other["headers"])
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "document_not_found"

    # other запрашивает чужой private space → 403 (нет доступа к space)
    r = client.get(f"/spaces/{sid_owner}/documents/{doc_id}", headers=other["headers"])
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "access_denied"

    # other удаляет чужой document → 403 (не owner)
    r = client.delete(f"/spaces/{sid_owner}/documents/{doc_id}", headers=other["headers"])
    assert r.status_code == 403


def test_fake_pdf_with_correct_mime_rejected(client, make_user):
    u = make_user()
    sid = _create_space(client, u["headers"])
    r = client.post(
        f"/spaces/{sid}/documents",
        headers=u["headers"],
        files={"file": ("fake.pdf", b"not really a pdf", "application/pdf")},
    )
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "invalid_file_content"
def test_download_by_owner(client, make_user):
    u = make_user()
    sid = _create_space(client, u["headers"])
    doc = _upload(client, u["headers"], sid, "заметки.txt", TXT_BYTES).json()

    r = client.get(f"/spaces/{sid}/documents/{doc['id']}/download", headers=u["headers"])
    assert r.status_code == 200
    assert r.content == TXT_BYTES

    cd = r.headers.get("content-disposition", "")
    assert f"filename*=utf-8''{quote('заметки.txt')}" in cd
    assert "заметки.txt" in unquote(cd)


def test_download_forbidden_for_outsider(client, make_user):
    owner = make_user("o@g.nsu.ru")
    other = make_user("x@g.nsu.ru")
    sid = _create_space(client, owner["headers"])
    doc = _upload(client, owner["headers"], sid, "a.txt", TXT_BYTES).json()

    r = client.get(f"/spaces/{sid}/documents/{doc['id']}/download", headers=other["headers"])
    assert r.status_code == 403


def test_download_cross_space_404(client, make_user):
    u = make_user()
    sid1 = _create_space(client, u["headers"], name="one")
    sid2 = _create_space(client, u["headers"], name="two")
    doc = _upload(client, u["headers"], sid1, "a.txt", TXT_BYTES).json()

    r = client.get(f"/spaces/{sid2}/documents/{doc['id']}/download", headers=u["headers"])
    assert r.status_code == 404


def test_upload_long_cyrillic_filename(client, make_user):
    u = make_user()
    sid = _create_space(client, u["headers"])
    long_name = "я" * 120 + ".txt"    # 240+ байт в UTF-8

    r = _upload(client, u["headers"], sid, long_name, TXT_BYTES)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["source_name"] == long_name      # оригинал в БД
    assert body["file_type"] == "txt"

def test_download_as_member(client, make_user):
    owner = make_user("o@g.nsu.ru")
    member = make_user("m@g.nsu.ru")
    
    sid = _create_space(client, owner["headers"], access_mode="private")
    doc = _upload(client, owner["headers"], sid, "doc.txt", TXT_BYTES).json()

    # Добавляем member в БД (имитация инвайта)
    from backend.models import SpaceMember
    from tests.conftest import TestingSessionLocal
    with TestingSessionLocal() as db:
        db.add(SpaceMember(space_id=sid, user_id=member["user_id"], role="student"))
        db.commit()

    # Участник скачивает успешно
    r = client.get(f"/spaces/{sid}/documents/{doc['id']}/download", headers=member["headers"])
    assert r.status_code == 200
    assert r.content == TXT_BYTES

def test_download_public_space(client, make_user):
    owner = make_user("o@g.nsu.ru", role="teacher")
    other = make_user("x@g.nsu.ru")
    
    sid = _create_space(client, owner["headers"], access_mode="public")
    doc = _upload(client, owner["headers"], sid, "doc.txt", TXT_BYTES).json()

    # Любой авторизованный юзер может скачать из public
    r = client.get(f"/spaces/{sid}/documents/{doc['id']}/download", headers=other["headers"])
    assert r.status_code == 200

def test_download_unauthenticated(client, make_user):
    owner = make_user("o@g.nsu.ru")
    sid = _create_space(client, owner["headers"])
    doc = _upload(client, owner["headers"], sid, "doc.txt", TXT_BYTES).json()

    r = client.get(f"/spaces/{sid}/documents/{doc['id']}/download")
    assert r.status_code == 401

def test_download_mime_types(client, make_user):
    owner = make_user("o@g.nsu.ru")
    sid = _create_space(client, owner["headers"])
    
    # TXT
    doc_txt = _upload(client, owner["headers"], sid, "test.txt", b"hello", "text/plain").json()
    r = client.get(f"/spaces/{sid}/documents/{doc_txt['id']}/download", headers=owner["headers"])
    assert r.headers["content-type"].startswith("text/plain")

    # PDF (фейковый, но с правильными байтами)
    doc_pdf = _upload(client, owner["headers"], sid, "test.pdf", PDF_BYTES, "application/pdf").json()
    r = client.get(f"/spaces/{sid}/documents/{doc_pdf['id']}/download", headers=owner["headers"])
    assert r.headers["content-type"].startswith("application/pdf")

    # DOCX (начинается с PK)
    docx_bytes = b"PK\x03\x04fake_docx_content"
    mime_docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    doc_docx = _upload(client, owner["headers"], sid, "test.docx", docx_bytes, mime_docx).json()
    r = client.get(f"/spaces/{sid}/documents/{doc_docx['id']}/download", headers=owner["headers"])
    assert r.headers["content-type"].startswith(mime_docx)

def test_upload_succeeds_and_schedules_ingest_when_refresh_fails(
    client, make_user, monkeypatch
):
    u = make_user()
    sid = _create_space(client, u["headers"])

    ingested = []
    monkeypatch.setattr(
        doc_routes, "ingest_document", lambda doc_id: ingested.append(doc_id)
    )

    original_refresh = Session.refresh

    def failing_refresh(self, instance, *args, **kwargs):
        if isinstance(instance, Document):
            raise TypeError("refresh failed")
        return original_refresh(self, instance, *args, **kwargs)

    with monkeypatch.context() as m:
        m.setattr(Session, "refresh", failing_refresh)
        r = _upload(client, u["headers"], sid, "lecture.txt", TXT_BYTES)

    assert r.status_code == 201, r.text
    body = r.json()
    assert body["status"] == "pending"
    assert body["source_name"] == "lecture.txt"

    assert len(ingested) == 1
    assert ingested[0] == int(body["id"])

    with TestingSessionLocal() as db:
        doc = db.get(Document, int(body["id"]))
        assert doc is not None
        file_path = Path(doc.file_path)
    assert file_path.exists()
