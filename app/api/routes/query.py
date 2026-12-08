from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_db, get_space_or_404, require_space_access
from app.core.error import AppError
from app.core.ids import space_id_str
from app.rag.integration import RAGOperationError
from app.services.ingest import get_rag_app
from backend.models import User

router = APIRouter(tags=["query"])

class QueryRequest(BaseModel):
    question: str

@router.post("/spaces/{space_id}/ask")
@router.post("/spaces/{space_id}/query")
def ask_question(
    space_id: int,
    data: QueryRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    space = get_space_or_404(db, space_id)
    require_space_access(db, space, current_user)

    try:
        app = get_rag_app()
        result = app.ask(data.question, space_id=space_id_str(space.id))
        
        return {
            "answer": result.answer,
            "found": result.found,
            "sources": [
                {
                    "document_id": s.document_id,
                    "source_name": s.filename,
                    "page_numbers": s.page_numbers,
                    "quote": s.quote
                }
                for s in result.sources
            ]
        }
    except RAGOperationError as exc:
        raise AppError(400, exc.code, str(exc)) from exc