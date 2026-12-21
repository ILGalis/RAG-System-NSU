from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text

from app.api.routes import auth, document, invitations, members, query, spaces
from app.core.error import register_error_handlers
from backend.db.connection import engine

BASE_DIR = Path(__file__).resolve().parent.parent

app = FastAPI(
    title="NSU RAG API",
    version="0.1.1",
)

register_error_handlers(app)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:5500",
        "http://localhost:5500",
        "http://127.0.0.1:8000",
        "http://localhost:8000",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(spaces.router)
app.include_router(auth.router)
app.include_router(document.router)
app.include_router(members.router)
app.include_router(invitations.router)
app.include_router(query.router)


@app.get("/health")
def health_check():
    return {"status": "ok"}


@app.get("/health/db")
def database_health_check():
    with engine.connect() as connection:
        connection.execute(text("SELECT 1"))
    return {"status": "ok", "database": "postgresql"}


@app.get("/")
def root():
    return RedirectResponse(url="/login.html")


app.mount(
    "/static",
    StaticFiles(directory=str(BASE_DIR / "frontend" / "static")),
    name="static",
)
app.mount(
    "/pages",
    StaticFiles(directory=str(BASE_DIR / "frontend" / "templates" / "pages"), html=True),
    name="pages",
)
app.mount(
    "/",
    StaticFiles(directory=str(BASE_DIR / "frontend" / "templates" / "pages"), html=True),
    name="frontend",
)