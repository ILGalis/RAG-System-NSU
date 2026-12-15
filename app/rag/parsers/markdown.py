from pathlib import Path

from app.rag.parsers.base import ParsedDocument
from app.rag.parsers.errors import DocumentParseError, parser_errors, validate_path


class MarkdownParser:
    def parse(self, file_path: str | Path) -> ParsedDocument:
        path = validate_path(file_path, ".md", "Markdown")
        with parser_errors("Markdown"):
            try:
                text = path.read_bytes().decode("utf-8-sig")
            except UnicodeDecodeError as error:
                raise DocumentParseError(
                    "Could not decode Markdown file as UTF-8", code="invalid_encoding",
                ) from error
            if "\x00" in text:
                raise DocumentParseError(
                    "Markdown file contains binary data", code="invalid_text",
                )
            return ParsedDocument(
                text=text, source_name=path.name, file_type="md",
                metadata={"encoding": "utf-8-sig"},
            )
