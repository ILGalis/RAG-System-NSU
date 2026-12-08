from types import SimpleNamespace

import pytest

from app.api.routes import document as doc_routes
from app.api.routes import query as query_routes
from backend.models import SpaceMember
from tests.conftest import TestingSessionLocal


@pytest.fixture
def setup_spaces(client, make_user, monkeypatch):
    """Фикстура создает владельца, участника, постороннего и два пространства."""
    # Отключаем реальный ingest, чтобы не дергать Qdrant/MLX
    monkeypatch.setattr(doc_routes, "ingest_document", lambda *a, **kw: None)

    owner = make_user("owner@g.nsu.ru", role="teacher") # teacher чтобы создать public
    member = make_user("member@g.nsu.ru")
    outsider = make_user("outsider@g.nsu.ru")

    # 1. Создаем Private пространство
    priv = client.post("/spaces", headers=owner["headers"], json={
        "name": "Private Space", "owner_id": 1, "access_mode": "private"
    }).json()
    
    # 2. Создаем Public пространство
    pub = client.post("/spaces", headers=owner["headers"], json={
        "name": "Public Space", "owner_id": 1, "access_mode": "public"
    }).json()

    # 3. Добавляем member в оба пространства
    with TestingSessionLocal() as db:
        db.add(SpaceMember(space_id=priv["id"], user_id=member["user_id"], role="student"))
        db.add(SpaceMember(space_id=pub["id"], user_id=member["user_id"], role="student"))
        db.commit()

    return {
        "owner": owner, "member": member, "outsider": outsider,
        "priv": priv["id"], "pub": pub["id"]
    }


# ==================== ПРОВЕРКА PRIVATE SPACE ====================

def test_private_space_owner_access(client, setup_spaces):
    sp = setup_spaces
    # Owner может читать, изменять, удалять
    assert client.get(f"/spaces/{sp['priv']}", headers=sp["owner"]["headers"]).status_code == 200
    assert client.patch(f"/spaces/{sp['priv']}", headers=sp["owner"]["headers"], json={"name": "New"}).status_code == 200
    assert client.delete(f"/spaces/{sp['priv']}", headers=sp["owner"]["headers"]).status_code == 204

def test_private_space_member_access(client, setup_spaces):
    sp = setup_spaces
    # Member может читать
    assert client.get(f"/spaces/{sp['priv']}", headers=sp["member"]["headers"]).status_code == 200
    # Но не может изменять или удалять (403 not_owner)
    r_patch = client.patch(f"/spaces/{sp['priv']}", headers=sp["member"]["headers"], json={"name": "Hacked"})
    assert r_patch.status_code == 403
    assert r_patch.json()["error"]["code"] == "not_owner"
    
    r_del = client.delete(f"/spaces/{sp['priv']}", headers=sp["member"]["headers"])
    assert r_del.status_code == 403
    assert r_del.json()["error"]["code"] == "not_owner"

def test_private_space_outsider_access(client, setup_spaces):
    sp = setup_spaces
    # Посторонний не может даже читать (403 access_denied)
    r_get = client.get(f"/spaces/{sp['priv']}", headers=sp["outsider"]["headers"])
    assert r_get.status_code == 403
    assert r_get.json()["error"]["code"] == "access_denied"
    
    # И уж тем более менять/удалять
    assert client.patch(f"/spaces/{sp['priv']}", headers=sp["outsider"]["headers"], json={"name": "Hacked"}).status_code == 403
    assert client.delete(f"/spaces/{sp['priv']}", headers=sp["outsider"]["headers"]).status_code == 403

def test_private_space_unauthorized_access(client, setup_spaces):
    sp = setup_spaces
    # Без токена вообще никуда
    assert client.get(f"/spaces/{sp['priv']}").status_code == 401
    assert client.patch(f"/spaces/{sp['priv']}", json={"name": "Hacked"}).status_code == 401
    assert client.delete(f"/spaces/{sp['priv']}").status_code == 401


# ==================== ПРОВЕРКА PUBLIC SPACE ====================

def test_public_space_outsider_access(client, setup_spaces):
    sp = setup_spaces
    # Посторонний МОЖЕТ читать public
    assert client.get(f"/spaces/{sp['pub']}", headers=sp["outsider"]["headers"]).status_code == 200
    
    # Но НЕ МОЖЕТ изменять или удалять (403 not_owner)
    r_patch = client.patch(f"/spaces/{sp['pub']}", headers=sp["outsider"]["headers"], json={"name": "Hacked"})
    assert r_patch.status_code == 403
    assert r_patch.json()["error"]["code"] == "not_owner"
    
    r_del = client.delete(f"/spaces/{sp['pub']}", headers=sp["outsider"]["headers"])
    assert r_del.status_code == 403
    assert r_del.json()["error"]["code"] == "not_owner"

def test_public_space_member_access(client, setup_spaces):
    sp = setup_spaces
    # Member может читать
    assert client.get(f"/spaces/{sp['pub']}", headers=sp["member"]["headers"]).status_code == 200
    # Но не может изменять (403 not_owner)
    r_patch = client.patch(f"/spaces/{sp['pub']}", headers=sp["member"]["headers"], json={"name": "Hacked"})
    assert r_patch.status_code == 403
    assert r_patch.json()["error"]["code"] == "not_owner"


# ==================== ПРОВЕРКА ДОКУМЕНТОВ (Доступ к файлам) ====================

def test_document_isolation_in_private_space(client, setup_spaces):
    sp = setup_spaces
    # Владелец загружает файл в private
    file_data = {"file": ("test.txt", b"secret", "text/plain")}
    doc = client.post(f"/spaces/{sp['priv']}/documents", headers=sp["owner"]["headers"], files=file_data).json()

    # Владелец скачивает (200)
    assert client.get(f"/spaces/{sp['priv']}/documents/{doc['id']}/download", headers=sp["owner"]["headers"]).status_code == 200
    # Участник скачивает (200)
    assert client.get(f"/spaces/{sp['priv']}/documents/{doc['id']}/download", headers=sp["member"]["headers"]).status_code == 200
    # Посторонний (403)
    assert client.get(f"/spaces/{sp['priv']}/documents/{doc['id']}/download", headers=sp["outsider"]["headers"]).status_code == 403

def test_document_isolation_in_public_space(client, setup_spaces):
    sp = setup_spaces
    # Владелец загружает файл в public
    file_data = {"file": ("test.txt", b"public_info", "text/plain")}
    doc = client.post(f"/spaces/{sp['pub']}/documents", headers=sp["owner"]["headers"], files=file_data).json()

    # Посторонний может скачать, так как пространство public (200)
    assert client.get(f"/spaces/{sp['pub']}/documents/{doc['id']}/download", headers=sp["outsider"]["headers"]).status_code == 200

# ==================== ПРОВЕРКА RAG API ====================

@pytest.mark.parametrize("endpoint", ["ask", "query"])
def test_private_space_rag_endpoint_requires_access(
    client, setup_spaces, monkeypatch, endpoint
):
    """Both /ask and legacy /query must reject outsiders before calling RAG."""
    calls = []

    class FakeRAG:
        def ask(self, question, *, space_id):
            calls.append((question, space_id))
            return SimpleNamespace(answer="secret", found=True, sources=[])

    monkeypatch.setattr(query_routes, "get_rag_app", lambda: FakeRAG())

    response = client.post(
        f"/spaces/{setup_spaces['priv']}/{endpoint}",
        headers=setup_spaces["outsider"]["headers"],
        json={"question": "What is in this private space?"},
    )

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "access_denied"
    assert calls == []


@pytest.mark.parametrize("endpoint", ["ask", "query"])
def test_private_space_member_can_use_rag_endpoint(
    client, setup_spaces, monkeypatch, endpoint
):
    """A member can ask questions; the selected space id is passed to RAG."""
    calls = []

    class FakeRAG:
        def ask(self, question, *, space_id):
            calls.append((question, space_id))
            return SimpleNamespace(
                answer="Answer from this space.",
                found=True,
                sources=[],
            )

    monkeypatch.setattr(query_routes, "get_rag_app", lambda: FakeRAG())

    response = client.post(
        f"/spaces/{setup_spaces['priv']}/{endpoint}",
        headers=setup_spaces["member"]["headers"],
        json={"question": "What is in this private space?"},
    )

    assert response.status_code == 200, response.text
    assert response.json() == {
        "answer": "Answer from this space.",
        "found": True,
        "sources": [],
    }
    assert calls == [
        ("What is in this private space?", str(setup_spaces["priv"]))
    ]
