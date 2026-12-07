import hashlib
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from tests.conftest import TestingSessionLocal
from sqlalchemy import select

from backend.models import RagSpace, User
from backend.models.email_token import EmailVerificationToken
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
    assert r.status_code == 409, r.text


def test_register_case_insensitive_duplicate(client: TestClient):
    r1 = client.post(
        "/auth/register",
        json={**BASE_USER, "email": "User@G.NSU.RU"},
    )
    assert r1.status_code == 201, r1.text

    r2 = client.post(
        "/auth/register",
        json={**BASE_USER, "email": "user@g.nsu.ru"},
    )
    assert r2.status_code == 409, r2.text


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
    client.post("/auth/register", json=BASE_USER)
    r = client.post(
        "/auth/login",
        json={"email": BASE_USER["email"], "password": BASE_USER["password"]},
    )
    assert r.status_code == 403, r.text
    assert r.json()["error"]["code"] == "email_not_verified"


def test_verify_flow(client: TestClient):
    client.post("/auth/register", json=BASE_USER)

    raw = "known-token"
    with TestingSessionLocal() as db:
        user = db.scalar(
            select(User).where(User.email == BASE_USER["email"].lower())
        )
        assert user is not None
        db.add(
            EmailVerificationToken(
                user_id=user.id,
                token_hash=_sha(raw),
                expires_at=datetime.now(UTC) + timedelta(hours=1),
            )
        )
        db.commit()

    assert client.post("/auth/verify-email", json={"token": raw}).status_code == 200
    # одноразовый
    assert client.post("/auth/verify-email", json={"token": raw}).status_code == 400
    # логин работает
    assert client.post(
        "/auth/login",
        json={"email": BASE_USER["email"], "password": BASE_USER["password"]},
    ).status_code == 200


def test_verify_bad_token(client: TestClient):
    r = client.post("/auth/verify-email", json={"token": "garbage"})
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

def test_login_downgrades_role_when_not_in_teachers(client: TestClient, monkeypatch):
    from backend.core import roles

    email = "ex-teacher@g.nsu.ru"
    payload = {
        "email": email,
        "password": "strongpass123",
        "first_name": "Ex",
        "last_name": "Teacher",
    }
    assert client.post("/auth/register", json=payload).status_code == 201

    # подтверждаем email руками и ставим teacher
    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == email))
        user.is_email_verified = True
        user.role = "teacher"
        db.commit()

    # в списке преподавателей его нет → login должен понизить
    monkeypatch.setattr(roles, "TEACHER_EMAILS", set())

    r = client.post("/auth/login", json={"email": email, "password": "strongpass123"})
    assert r.status_code == 200, r.text
    assert r.json()["user"]["role"] == "student"


def test_login_promotes_role_when_in_teachers(client: TestClient, monkeypatch):
    from backend.core import roles

    email = "new-teacher@g.nsu.ru"
    payload = {
        "email": email,
        "password": "strongpass123",
        "first_name": "New",
        "last_name": "Teacher",
    }
    assert client.post("/auth/register", json=payload).status_code == 201

    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == email))
        user.is_email_verified = True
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
    from datetime import UTC, datetime, timedelta

    import app.api.routes.auth as auth_routes
    from backend.models.email_token import EmailVerificationToken
    from tests.conftest import TestingSessionLocal

    sent_codes = []
    call_count = {"n": 0}

    def mock_send(to_email, code):
        call_count["n"] += 1
        if call_count["n"] == 1:
            return False  # первая отправка "упала"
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

    # 1. Регистрация проходит, но письмо "не ушло"
    assert client.post("/auth/register", json=payload).status_code == 201

    # 2. Повторная регистрация → 409 email_taken
    r = client.post("/auth/register", json=payload)
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "email_taken"

    # --- ХИТРОСТЬ: сдвигаем время создания токена в БД на 2 минуты назад ---
    # Это нужно, чтобы обойти cooldown (60 секунд) в ручке resend-verification
    with TestingSessionLocal() as db:
        tokens = db.scalars(select(EmailVerificationToken)).all()
        for t in tokens:
            t.created_at = datetime.now(UTC) - timedelta(minutes=2)
        db.commit()

    # 3. Восстановление: шлем resend, SMTP работает, код перехвачен
    r = client.post("/auth/resend-verification", json={"email": "smtp_fail@g.nsu.ru"})
    assert r.status_code == 200
    assert len(sent_codes) == 1
    new_code = sent_codes[0]

    # 4. Подтверждаем и логинимся
    assert client.post("/auth/verify-email", json={"token": new_code}).status_code == 200
    r = client.post("/auth/login", json={"email": "smtp_fail@g.nsu.ru", "password": "strongpass123"})
    assert r.status_code == 200

def test_resend_verification_rate_limit(client, monkeypatch):
    import app.api.routes.auth as auth_routes

    # Перехватываем отправку, чтобы просто сохранить код
    sent_codes = []
    def mock_send(to_email, code):
        sent_codes.append(code)
        return True
    monkeypatch.setattr(auth_routes, "send_verification_email", mock_send)
    monkeypatch.setattr(auth_routes, "REAL_SEND_EMAIL_BOOL", True)

    payload = {
        "email": "rate_limit@g.nsu.ru",
        "password": "strongpass123",
        "first_name": "Rate",
        "last_name": "Limit",
    }
    # 1. Регистрация (создает первый токен)
    assert client.post("/auth/register", json=payload).status_code == 201
    first_code = sent_codes[0]

    # 2. Пытаемся сделать resend сразу же (должно быть 429 из-за cooldown 60 сек)
    r = client.post("/auth/resend-verification", json={"email": "rate_limit@g.nsu.ru"})
    assert r.status_code == 429
    assert r.json()["error"]["code"] == "too_many_requests"

    # 3. Убеждаемся, что старый код (first_code) не инвалидировался и работает!
    # Если бы мы инвалидировали его до проверки, он бы вернул 400.
    r = client.post("/auth/verify-email", json={"token": first_code})
    assert r.status_code == 200
import concurrent.futures


def test_resend_verification_concurrent(client, monkeypatch):
    from datetime import UTC, datetime, timedelta

    import app.api.routes.auth as auth_routes
    from backend.models.email_token import EmailVerificationToken
    from tests.conftest import TestingSessionLocal

    # 1. Мокаем отправку, чтобы не спамить реально
    sent_codes = []
    def mock_send(to_email, code):
        sent_codes.append(code)
        return True
    monkeypatch.setattr(auth_routes, "send_verification_email", mock_send)
    monkeypatch.setattr(auth_routes, "REAL_SEND_EMAIL_BOOL", True)

    # 2. Создаем пользователя
    payload = {
        "email": "race_condition@g.nsu.ru",
        "password": "strongpass123",
        "first_name": "Race",
        "last_name": "Condition",
    }
    assert client.post("/auth/register", json=payload).status_code == 201
    sent_codes.clear()

    # 3. Обходим кулдаун 60 секунд, сдвигая время первого токена назад
    with TestingSessionLocal() as db:
        tokens = db.scalars(select(EmailVerificationToken)).all()
        for t in tokens:
            t.created_at = datetime.now(UTC) - timedelta(minutes=2)
        db.commit()

    # 4. Запускаем 5 запросов параллельно
    def hit_resend():
        return client.post("/auth/resend-verification", json={"email": "race_condition@g.nsu.ru"})

    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as executor:
        results = list(executor.map(lambda _: hit_resend(), range(5)))

    # 5. Проверяем результаты
    statuses = [r.status_code for r in results]
    
    # Должен быть ровно один успешный (200) и четыре заблокированных (429)
    assert statuses.count(200) == 1, f"Ожидался 1 успешный запрос, получено: {statuses}"
    assert statuses.count(429) == 4, f"Ожидалось 4 отбитых запроса, получено: {statuses}"
    
    # Убеждаемся, что успешный запрос сгенерировал ровно один код
    assert len(sent_codes) == 1