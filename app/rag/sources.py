"""Deterministic source identity and quotation validation."""
import re
from dataclasses import asdict, dataclass

from app.rag.llm import LLMError
from app.rag.retrieval import RetrievalError
from app.rag.vector_store import SearchHit

MAX_QUOTE_CHARS = 240


@dataclass(frozen=True)
class SourceQuote:
    quote: str
    quote_start_char: int | None
    quote_end_char: int | None


@dataclass(frozen=True)
class AnswerSource:
    ref: str
    point_id: str
    document_id: str
    source_name: str
    page_numbers: tuple[int, ...]
    start_char: int
    end_char: int
    quote: str
    quote_start_char: int | None = None
    quote_end_char: int | None = None
    supporting_quotes: tuple[SourceQuote, ...] = ()
    reference_kind: str | None = None
    sheet_name: str | None = None
    row_start: int | None = None
    row_end: int | None = None

    @property
    def chunk_id(self) -> str:
        """Public alias for the existing Qdrant point identifier."""
        return self.point_id

    def to_dict(self) -> dict:
        return {
            **asdict(self), "chunk_id": self.chunk_id,
            "supporting_quotes": [asdict(quote) for quote in self.supporting_quotes],
        }


def validate_hit(hit: SearchHit, space_id: str) -> None:
    chunk = hit.chunk
    if hit.space_id != space_id:
        raise RetrievalError("Search returned a hit outside the requested space")
    if any(not isinstance(value, str) or not value.strip()
           for value in (hit.point_id, hit.document_id, chunk.source_name, chunk.text)):
        raise RetrievalError("Invalid source identity or text")
    if type(chunk.chunk_index) is not int or chunk.chunk_index < 0:
        raise RetrievalError("Invalid source chunk index")
    if (not isinstance(chunk.page_numbers, (list, tuple))
            or any(type(page) is not int or page <= 0 for page in chunk.page_numbers)):
        raise RetrievalError("Invalid source page metadata")
    if "row_start" in chunk.metadata or "row_end" in chunk.metadata:
        bounds = [chunk.metadata.get(key) for key in ("row_start", "row_end")]
        if (not all(isinstance(n, str) and 1 <= len(n) <= 6 and n.isdecimal() for n in bounds)
                or not 1 <= int(bounds[0]) <= int(bounds[1]) <= 100_000):
            raise RetrievalError("Invalid source row metadata")
    if (type(chunk.start_char) is not int or type(chunk.end_char) is not int
            or not 0 <= chunk.start_char <= chunk.end_char):
        raise RetrievalError("Invalid source text offsets")


def quote_span(quote: str, excerpt: str) -> tuple[int, int]:
    if not isinstance(quote, str) or not quote.strip():
        raise LLMError("Missing source quote")
    if len(quote) > MAX_QUOTE_CHARS:
        raise LLMError("Source quote exceeds the character limit")
    start = excerpt.find(quote)
    if start >= 0:
        return start, start + len(quote)
    pattern = r"\s+".join(re.escape(part) for part in quote.split())
    match = re.search(pattern, excerpt)
    if match is None:
        raise LLMError("Source citation does not match a retrieved excerpt")
    if match.end() - match.start() > MAX_QUOTE_CHARS:
        raise LLMError("Source quote exceeds the character limit")
    return match.span()


def make_source(
    ref: str, hit: SearchHit, span: tuple[int, int], *,
    additional_spans: tuple[tuple[int, int], ...] = (),
) -> AnswerSource:
    chunk = hit.chunk
    start, end = span
    # Older chunks may have unspecified (0, 0) offsets. Preserve their fields
    # while leaving absolute quote offsets unknown.
    absolute_start = absolute_end = None
    if chunk.end_char - chunk.start_char == len(chunk.text):
        absolute_start = chunk.start_char + start
        absolute_end = chunk.start_char + end
    additional = tuple(SourceQuote(
        chunk.text[first:last],
        chunk.start_char + first if absolute_start is not None else None,
        chunk.start_char + last if absolute_start is not None else None,
    ) for first, last in additional_spans)
    return AnswerSource(
        ref, hit.point_id, hit.document_id, chunk.source_name,
        tuple(chunk.page_numbers), chunk.start_char, chunk.end_char,
        chunk.text[start:end], absolute_start, absolute_end, additional,
        "slide" if chunk.metadata.get("reference_kind") == "slide" else (
            "page" if chunk.page_numbers else None
        ),
        sheet_name=chunk.metadata.get("sheet_name"),
        row_start=int(chunk.metadata["row_start"]) if "row_start" in chunk.metadata else None,
        row_end=int(chunk.metadata["row_end"]) if "row_end" in chunk.metadata else None,
    )



def build_quote_options(excerpts: dict[str, str]) -> dict[str, dict[str, str]]:
    """Prefer sentence and paragraph boundaries for short verbatim choices."""
    options = {}
    for ref, excerpt in excerpts.items():
        index = 1
        sentences = re.finditer(r"\S.*?(?:[.!?](?=\s|$)|(?=\n\n)|$)", excerpt, re.DOTALL)
        for sentence in sentences:
            text = sentence.group()
            start = 0
            while start < len(text):
                end = min(start + MAX_QUOTE_CHARS, len(text))
                if end < len(text):
                    boundary = text.rfind(" ", start, end)
                    if boundary > start:
                        end = boundary + 1
                quote = text[start:end].strip()
                if quote:
                    options[f"{ref}Q{index}"] = {"ref": ref, "quote": quote}
                    index += 1
                start = end
    return options
