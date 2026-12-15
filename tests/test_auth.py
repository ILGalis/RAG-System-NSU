import hashlib
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from backend.models import PendingRegistration, RagSpace, User
from tests.conftest import TestingSessionLocal


def _sha(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


BASE_USER = {
    "email": "t@g.nsu.ru",
    "password": "strongpass123",
    "first_name": "Иван",
    "last_name": "Иванов",
}


# ---------- register ----------

def test_register_ok(client: TestClient):
    r = client.post("/auth/register", json=BASE_USER)
    assert r.status_code == 201, r.text
    assert r.json()["status"] == "pending_verification"

def _register_and_get_reg_id(client, payload) -> int:
    r = client.post("/auth/register", json=payload)
    assert r.status_code == 201, r.text
    return r.json()["registration_id"]

@pytest.mark.parametrize(
    "email",
    [
        "user@nsu.ru",
        "user@g.nsu.ru",
        "user@alembic.nsu.ru",
        "user@sub.alembic.nsu.ru",
    ],
)
def test_register_ok_domains(client: TestClient, email):
    r = client.post(
        "/auth/register",
        json={**BASE_USER, "email": email},
    )
    assert r.status_code == 201, r.text


@pytest.mark.parametrize(
    "email",
    [
        "user@gmail.com",
        "user@fake-nsu.ru",
        "user@nsu.ru.evil.com",
        "user@nsu.rux",
    ],
)
def test_register_bad_domains(client: TestClient, email):
    r = client.post(
        "/auth/register",
        json={**BASE_USER, "email": email},
    )
    assert r.status_code == 400, r.text
    assert r.json()["error"]["code"] == "invalid_domain"


def test_register_duplicate(client: TestClient):
    assert client.post("/auth/register", json=BASE_USER).status_code == 201
    r = client.post("/auth/register", json=BASE_USER)
    assert r.status_code == 429, r.text
    assert r.json()["error"]["code"] == "too_many_requests"


def test_register_case_insensitive_duplicate(client: TestClient):
    r1 = client.post("/auth/register", json={**BASE_USER, "email": "User@G.NSU.RU"})
    assert r1.status_code == 201, r1.text

    r2 = client.post("/auth/register", json={**BASE_USER, "email": "user@g.nsu.ru"})
    assert r2.status_code == 429, r2.text
def test_register_short_password(client: TestClient):
    r = client.post(
        "/auth/register",
        json={**BASE_USER, "password": "123"},
    )
    assert r.status_code == 422


def test_register_missing_name(client: TestClient):
    r = client.post(
        "/auth/register",
        json={"email": "t@g.nsu.ru", "password": "strongpass123"},
    )
    assert r.status_code == 422


# ---------- login / verify ----------

def test_login_before_verify(client: TestClient):
    with TestingSessionLocal() as db:
        db.add(
            User(
                email=BASE_USER["email"].lower(),
                first_name=BASE_USER["first_name"],
                last_name=BASE_USER["last_name"],
                password_hash=hash_password(BASE_USER["password"]),
                role="student",
                is_email_verified=False,
            )
        )
        db.commit()

    r = client.post(
        "/auth/login",
        json={"email": BASE_USER["email"], "password": BASE_USER["password"]},
    )
    assert r.status_code == 403, r.text
    assert r.json()["error"]["code"] == "email_not_verified"

def test_verify_flow(client: TestClient):
    reg_id = _register_and_get_reg_id(client, BASE_USER)

    raw = "known-token"
    with TestingSessionLocal() as db:
        pending = db.get(PendingRegistration, reg_id)
        assert pending is not None
        pending.code_hash = _sha(raw)
        db.commit()

    assert client.post(
        "/auth/verify-email",
        json={"registration_id": reg_id, "token": raw},
    ).status_code == 200

    assert client.post(
        "/auth/verify-email",
        json={"registration_id": reg_id, "token": raw},
    ).status_code == 400

    assert client.post(
        "/auth/login",
        json={"email": BASE_USER["email"], "password": BASE_USER["password"]},
    ).status_code == 200


def test_verify_bad_token(client: TestClient):
    reg_id = _register_and_get_reg_id(client, BASE_USER)
    r = client.post(
        "/auth/verify-email",
        json={"registration_id": reg_id, "token": "garbage"},
    )
    assert r.status_code == 400


def test_login_wrong_password(client: TestClient, make_user):
    u = make_user()
    r = client.post(
        "/auth/login",
        json={"email": u["email"], "password": "wrong"},
    )
    assert r.status_code == 401


def test_login_unknown_user(client: TestClient):
    r = client.post(
        "/auth/login",
        json={"email": "nobody@g.nsu.ru", "password": "strongpass123"},
    )
    assert r.status_code == 401


def test_login_returns_user_fields(client: TestClient, make_user):
    u = make_user(first_name="Пётр", last_name="Петров", role="student")
    r = client.post(
        "/auth/login",
        json={"email": u["email"], "password": u["password"]},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert "access_token" in body
    assert body["user"]["first_name"] == "Пётр"
    assert body["user"]["last_name"] == "Петров"
    assert body["user"]["role"] == "student"


def test_me_endpoint(client: TestClient, make_user):
    u = make_user(first_name="Анна", last_name="Сидорова")
    r = client.get("/auth/me", headers=u["headers"])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["first_name"] == "Анна"
    assert body["last_name"] == "Сидорова"


# ---------- spaces ----------

def test_spaces_unauthorized(client: TestClient):
    assert client.get("/spaces").status_code == 401


def test_spaces_invalid_token(client: TestClient):
    r = client.get("/spaces", headers={"Authorization": "Bearer garbage"})
    assert r.status_code == 401
from backend.core.security import hash_password


def test_login_downgrades_role_when_not_in_teachers(client, monkeypatch):
    from backend.core import roles

    email = "ex-teacher@g.nsu.ru"
    with TestingSessionLocal() as db:
        user = User(
            email=email,
            first_name="Ex",
            last_name="Teacher",
            password_hash=hash_password("strongpass123"),
            role="teacher",
            is_email_verified=True,
        )
        db.add(user)
        db.commit()

    monkeypatch.setattr(roles, "TEACHER_EMAILS", set())
    r = client.post("/auth/login", json={"email": email, "password": "strongpass123"})
    assert r.status_code == 200, r.text
    assert r.json()["user"]["role"] == "student"


def test_login_promotes_role_when_in_teachers(client, monkeypatch):
    from backend.core import roles
    from backend.core.security import hash_password

    email = "new-teacher@g.nsu.ru"
    with TestingSessionLocal() as db:
        user = User(
            email=email,
            first_name="New",
            last_name="Teacher",
            password_hash=hash_password("strongpass123"),
            role="student",
            is_email_verified=True,
        )
        db.add(user)
        db.commit()

    monkeypatch.setattr(roles, "TEACHER_EMAILS", {email})
    r = client.post("/auth/login", json={"email": email, "password": "strongpass123"})
    assert r.status_code == 200, r.text
    assert r.json()["user"]["role"] == "teacher"


def test_delete_me_success(client, make_user):
    u = make_user()
    r = client.request(
        "DELETE", "/auth/me",
        headers=u["headers"],
        json={"password": u["password"]},
    )
    assert r.status_code == 204, r.text

    with TestingSessionLocal() as db:
        assert db.scalar(select(User).where(User.email == u["email"])) is None

    # токен больше не работает
    assert client.get("/auth/me", headers=u["headers"]).status_code == 401


def test_delete_me_wrong_password(client, make_user):
    u = make_user()
    r = client.request(
        "DELETE", "/auth/me",
        headers=u["headers"],
        json={"password": "wrong"},
    )
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "invalid_password"

    # юзер на месте
    with TestingSessionLocal() as db:
        assert db.scalar(select(User).where(User.email == u["email"])) is not None


def test_delete_me_unauthenticated(client):
    r = client.request(
        "DELETE", "/auth/me",
        json={"password": "strongpass123"},
    )
    assert r.status_code == 401


def test_delete_me_cascades_spaces_and_documents(client, make_user):
    u = make_user()
    sid = client.post(
        "/spaces",
        headers=u["headers"],
        json={"name": "S", "faculty": "", "owner_id": 1, "access_mode": "private"},
    ).json()["id"]

    r = client.request(
        "DELETE", "/auth/me",
        headers=u["headers"],
        json={"password": u["password"]},
    )
    assert r.status_code == 204

    with TestingSessionLocal() as db:
        assert db.get(RagSpace, sid) is None


def test_resend_verification_and_smtp_failure_recovery(client, monkeypatch):
    import app.api.routes.auth as auth_routes

    sent_codes = []
    call_count = {"n": 0}

    def mock_send(to_email, code):
        call_count["n"] += 1
        if call_count["n"] == 1:
            return False
        sent_codes.append(code)
        return True

    monkeypatch.setattr(auth_routes, "send_verification_email", mock_send)
    monkeypatch.setattr(auth_routes, "REAL_SEND_EMAIL_BOOL", True)

    payload = {
        "email": "smtp_fail@g.nsu.ru",
        "password": "strongpass123",
        "first_name": "SMTP",
        "last_name": "Fail",
    }
    reg_id = _register_and_get_reg_id(client, payload)

    with TestingSessionLocal() as db:
        pending = db.get(PendingRegistration, reg_id)
        pending.last_sent_at = datetime.now(UTC) - timedelta(seconds=61)
        db.commit()

    r = client.post(
        "/auth/resend-verification",
        json={"email": payload["email"], "registration_id": reg_id},
    )
    assert r.status_code == 200, r.text
    assert len(sent_codes) == 1
    new_code = sent_codes[0]

    assert client.post(
        "/auth/verify-email",
        json={"registration_id": reg_id, "token": new_code},
    ).status_code == 200

    assert client.post(
        "/auth/login",
        json={"email": payload["email"], "password": payload["password"]},
    ).status_code == 200

def test_resend_verification_rate_limit(client, monkeypatch):
    import app.api.routes.auth as auth_routes

    monkeypatch.setattr(auth_routes, "REAL_SEND_EMAIL_BOOL", False)

    payload = {
        "email": "rate_limit@g.nsu.ru",
        "password": "strongpass123",
        "first_name": "Rate",
        "last_name": "Limit",
    }
    reg_id = _register_and_get_reg_id(client, payload)

    r = client.post(
        "/auth/resend-verification",
        json={"email": payload["email"], "registration_id": reg_id},
    )
    assert r.status_code == 429
    assert r.json()["error"]["code"] == "too_many_requests"


import concurrent.futures


def test_resend_verification_concurrent(client, monkeypatch):
    import app.api.routes.auth as auth_routes

    monkeypatch.setattr(auth_routes, "REAL_SEND_EMAIL_BOOL", False)

    payload = {
        "email": "race_condition@g.nsu.ru",
        "password": "strongpass123",
        "first_name": "Race",
        "last_name": "Condition",
    }
    reg_id = _register_and_get_reg_id(client, payload)

    with TestingSessionLocal() as db:
        pending = db.get(PendingRegistration, reg_id)
        pending.last_sent_at = datetime.now(UTC) - timedelta(seconds=61)
        db.commit()

    def hit_resend():
        return client.post(
            "/auth/resend-verification",
            json={"email": payload["email"], "registration_id": reg_id},
        )

    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as executor:
        results = list(executor.map(lambda _: hit_resend(), range(5)))

    statuses = [r.status_code for r in results]
    assert statuses.count(200) == 1, f"statuses={statuses}"
    assert statuses.count(429) == 4, f"statuses={statuses}"