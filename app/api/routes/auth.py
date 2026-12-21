import hashlib
import logging
import os
import re
import secrets
import shutil
from datetime import UTC, datetime, timedelta
from pathlib import Path

from dotenv import load_dotenv
from fastapi import APIRouter, BackgroundTasks, Depends, status
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_db
from app.core.error import AppError
from app.core.ids import document_id_str, space_id_str
from app.services.qdrant_cleanup import delete_document_points, delete_space_points
from backend.core.email_verificator_bot import send_verification_email
from backend.core.roles import resolve_role
from backend.core.security import hash_password, verify_password
from backend.models import Document, PendingRegistration, RagSpace, User
from backend.models.session import Session as UserSession
from backend.schemas.auth import (
    DeleteAccountRequest,
    LoginRequest,
    RegisterRequest,
    RegisterResponse,
    ResendVerificationRequest,
    UserOut,
    VerifyEmailRequest,
)

load_dotenv()
REAL_SEND_EMAIL_BOOL = os.getenv("REAL_SEND_EMAIL", "false").lower() in ("true", "1", "yes")
logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth", tags=["auth"])

NSU_DOMAIN_RE = re.compile(r"^([a-z0-9-]+\.)*nsu\.ru$", re.IGNORECASE)
TOKEN_TTL = timedelta(hours=24)
SESSION_TTL = timedelta(days=7)


def _hash_token(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def _as_utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value


def _send_or_log_verification(email: str, raw_token: str, background_tasks: BackgroundTasks):
    if REAL_SEND_EMAIL_BOOL:
        background_tasks.add_task(send_verification_email, email, raw_token)
    else:
        logger.info("[EMAIL VERIFICATION] %s: token=%s", email, raw_token)
        print(f"[EMAIL VERIFICATION] {email}: code={raw_token}")


def _cleanup_expired_pending(db: Session, now: datetime) -> None:
    db.execute(
        delete(PendingRegistration).where(
            (PendingRegistration.expires_at < now) | (PendingRegistration.used_at.is_not(None))
        )
    )


@router.post("/register", status_code=status.HTTP_201_CREATED, response_model=RegisterResponse)
def register(
    data: RegisterRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
) -> RegisterResponse:
    email = data.email.strip().lower()
    domain = email.split("@", 1)[1]
    if not NSU_DOMAIN_RE.match(domain):
        raise AppError(400, "invalid_domain", "Регистрация доступна только для почты НГУ")

    now = datetime.now(UTC)
    _cleanup_expired_pending(db, now)

    existing = db.scalar(select(User).where(User.email == email))
    if existing is not None:
        if existing.is_email_verified:
            raise AppError(409, "email_taken", "Пользователь с такой почтой уже существует")
        db.delete(existing)
        db.flush()

    attempts_in_hour = db.scalar(
        select(func.count())
        .select_from(PendingRegistration)
        .where(
            PendingRegistration.email == email,
            PendingRegistration.created_at >= now - timedelta(hours=1),
        )
    )
    if attempts_in_hour >= 3:
        raise AppError(429, "too_many_requests", "Слишком много попыток регистрации. Попробуйте позже")

    latest_pending = db.scalar(
        select(PendingRegistration)
        .where(PendingRegistration.email == email)
        .order_by(PendingRegistration.created_at.desc())
    )
    if latest_pending is not None and now - _as_utc(latest_pending.created_at) < timedelta(seconds=60):
        raise AppError(429, "too_many_requests", "Подождите 60 секунд перед повторной попыткой регистрации")

    raw_token = secrets.token_urlsafe(4)
    pending = PendingRegistration(
        email=email,
        first_name=data.first_name.strip(),
        last_name=data.last_name.strip(),
        password_hash=hash_password(data.password),
        code_hash=_hash_token(raw_token),
        expires_at=now + TOKEN_TTL,
        last_sent_at=now,
        resend_window_started_at=now,
        resend_count=0,
        verify_attempts=0,
    )
    db.add(pending)
    db.commit()
    db.refresh(pending)

    _send_or_log_verification(email, raw_token, background_tasks)

    return RegisterResponse(
        status="pending_verification",
        message="Проверьте почту",
        registration_id=pending.id,
    )


@router.post("/verify-email")
def verify_email(data: VerifyEmailRequest, db: Session = Depends(get_db)) -> dict:
    now = datetime.now(UTC)
    _cleanup_expired_pending(db, now)

    pending = db.scalar(
        select(PendingRegistration)
        .where(PendingRegistration.id == data.registration_id)
        .with_for_update()
    )
    if pending is None or pending.used_at is not None or _as_utc(pending.expires_at) < now:
        raise AppError(400, "invalid_token", "Токен недействителен или истёк")

    if pending.verify_attempts >= 5:
        raise AppError(429, "too_many_attempts", "Слишком много попыток ввода кода")

    if _hash_token(data.token) != pending.code_hash:
        pending.verify_attempts += 1
        db.commit()
        raise AppError(400, "invalid_token", "Токен недействителен или истёк")

    existing = db.scalar(select(User).where(User.email == pending.email))
    if existing is not None:
        if existing.is_email_verified:
            db.execute(delete(PendingRegistration).where(PendingRegistration.email == pending.email))
            db.commit()
            raise AppError(409, "email_taken", "Пользователь с такой почтой уже существует")
        db.delete(existing)
        db.flush()

    user = User(
        email=pending.email,
        first_name=pending.first_name,
        last_name=pending.last_name,
        password_hash=pending.password_hash,
        role="student",
        is_email_verified=True,
    )
    db.add(user)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise AppError(409, "email_taken", "Пользователь с такой почтой уже существует")

    db.execute(delete(PendingRegistration).where(PendingRegistration.email == pending.email))
    db.commit()
    return {"status": "verified"}


@router.post("/login")
def login(data: LoginRequest, db: Session = Depends(get_db)) -> dict:
    email = data.email.strip().lower()
    user = db.scalar(select(User).where(User.email == email))
    if user is None or not verify_password(data.password, user.password_hash):
        raise AppError(401, "invalid_credentials", "Неверная почта или пароль")

    if not user.is_email_verified:
        raise AppError(403, "email_not_verified", "Подтвердите почту перед входом")

    user.role = resolve_role(user.email)
    raw_token = secrets.token_urlsafe(32)
    db.add(
        UserSession(
            user_id=user.id,
            token_hash=_hash_token(raw_token),
            expires_at=datetime.now(UTC) + SESSION_TTL,
        )
    )
    db.commit()

    return {
        "access_token": raw_token,
        "token_type": "bearer",
        "user": UserOut.model_validate(user).model_dump(),
    }


@router.get("/me", response_model=UserOut)
def me(current_user: User = Depends(get_current_user)) -> UserOut:
    return UserOut.model_validate(current_user)


@router.delete("/me", status_code=status.HTTP_204_NO_CONTENT)
def delete_me(
    data: DeleteAccountRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> None:
    if not verify_password(data.password, current_user.password_hash):
        raise AppError(401, "invalid_password", "Неверный пароль")

    db.execute(delete(PendingRegistration).where(PendingRegistration.email == current_user.email))

    file_paths = db.scalars(
        select(Document.file_path).where(Document.uploaded_by == current_user.id)
    ).all()

    space_ids = db.scalars(
        select(RagSpace.id).where(RagSpace.owner_id == current_user.id)
    ).all()
    own_space_ids = list(space_ids)
    foreign_docs = db.execute(
        select(Document.space_id, Document.id).where(
            Document.uploaded_by == current_user.id,
            Document.space_id.notin_(own_space_ids) if own_space_ids else True,
        )
    ).all()
    db.delete(current_user)
    db.commit()

    for path in file_paths:
        try:
            Path(path).unlink(missing_ok=True)
        except OSError:
            pass

    for sid in space_ids:
        space_dir = Path("storage/spaces") / str(sid)
        if space_dir.exists():
            shutil.rmtree(space_dir, ignore_errors=True)

    for sid in own_space_ids:
        delete_space_points(space_id_str(sid))

    for f_space_id, f_doc_id in foreign_docs:
        delete_document_points(space_id_str(f_space_id), document_id_str(f_doc_id))


@router.post("/resend-verification")
def resend_verification(
    data: ResendVerificationRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
) -> dict:
    email = data.email.strip().lower()
    now = datetime.now(UTC)
    _cleanup_expired_pending(db, now)

    pending = db.scalar(
        select(PendingRegistration)
        .where(
            PendingRegistration.id == data.registration_id,
            PendingRegistration.email == email,
        )
        .with_for_update()
    )
    if pending is None or pending.used_at is not None or _as_utc(pending.expires_at) < now:
        raise AppError(400, "invalid_registration", "Регистрация не найдена или истекла")

    existing = db.scalar(select(User).where(User.email == email))
    if existing is not None and existing.is_email_verified:
        raise AppError(400, "already_verified", "Почта уже подтверждена")

    if now - _as_utc(pending.last_sent_at) < timedelta(seconds=60):
        raise AppError(429, "too_many_requests", "Подождите 60 секунд перед повторной отправкой")

    window_start = _as_utc(pending.resend_window_started_at)
    if now - window_start >= timedelta(hours=1):
        pending.resend_window_started_at = now
        pending.resend_count = 0

    if pending.resend_count >= 3:
        raise AppError(429, "too_many_requests", "Превышен лимит запросов на отправку кода. Попробуйте позже")

    raw_token = secrets.token_urlsafe(4)
    pending.code_hash = _hash_token(raw_token)
    pending.expires_at = now + TOKEN_TTL
    pending.last_sent_at = now
    pending.resend_count += 1
    pending.verify_attempts = 0
    db.commit()

    _send_or_log_verification(email, raw_token, background_tasks)
    return {"status": "pending_verification", "message": "Код отправлен повторно"}