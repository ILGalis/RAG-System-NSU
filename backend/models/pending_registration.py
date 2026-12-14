from datetime import datetime

from sqlalchemy import DateTime, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from backend.db.base import Base


class PendingRegistration(Base):
    __tablename__ = "pending_registrations"

    id: Mapped[int] = mapped_column(
        primary_key=True, index=True)
    
    email: Mapped[str] = mapped_column(
        String(320), nullable=False, index=True)
    
    first_name: Mapped[str] = mapped_column(
        String(100), nullable=False)
    
    last_name: Mapped[str] = mapped_column(
        String(100), nullable=False)
    
    password_hash: Mapped[str] = mapped_column(
        String(255), nullable=False)
    
    code_hash: Mapped[str] = mapped_column(
        String(128), unique=True, nullable=False, index=True)
    
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False)
    
    used_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True)
    
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    last_sent_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    resend_window_started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    resend_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0")
    verify_attempts: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0")