"""add pending registrations table

Revision ID: 974f7975ac95
Revises: 822018e5a385
Create Date: 2026-12-14 18:53:54.625707

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = '974f7975ac95'
down_revision: str | Sequence[str] | None = '822018e5a385'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "pending_registrations",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("first_name", sa.String(length=100), nullable=False),
        sa.Column("last_name", sa.String(length=100), nullable=False),
        sa.Column("password_hash", sa.String(length=255), nullable=False),
        sa.Column("code_hash", sa.String(length=128), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("last_sent_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("resend_window_started_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("resend_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("verify_attempts", sa.Integer(), server_default="0", nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_pending_registrations_id"), "pending_registrations", ["id"], unique=False)
    op.create_index(op.f("ix_pending_registrations_email"), "pending_registrations", ["email"], unique=False)
    op.create_index(op.f("ix_pending_registrations_code_hash"), "pending_registrations", ["code_hash"], unique=True)
    op.execute("DELETE FROM users WHERE is_email_verified = FALSE")


def downgrade() -> None:
    op.drop_index(op.f("ix_pending_registrations_code_hash"), table_name="pending_registrations")
    op.drop_index(op.f("ix_pending_registrations_email"), table_name="pending_registrations")
    op.drop_index(op.f("ix_pending_registrations_id"), table_name="pending_registrations")
    op.drop_table("pending_registrations")
