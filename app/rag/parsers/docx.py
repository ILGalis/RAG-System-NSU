
from pathlib import Path

from docx import Document

from app.rag.parsers.base import ParsedDocument
from app.rag.parsers.errors import parser_errors, validate_path


class DOCXParser:

    def parse(self, file_path: str | Path) -> ParsedDocument:
        path = validate_path(file_path, ".docx", "DOCX")

        with parser_errors("DOCX"):
            doc = Document(path)

            parts: list[str] = []
            has_content = False

            from docx.table import Table
            from docx.text.paragraph import Paragraph

            for element in doc.iter_inner_content():
                if isinstance(element, Paragraph):
                    text = element.text.strip()
                    if text:
                        has_content = True
                        parts.append(text)

                elif isinstance(element, Table):
                    for row in element.rows:
                        cells = [
                            cell.text.strip().replace("\n", " / ")
                            for cell in row.cells
                        ]
                        if any(cells):
                            has_content = True
                        parts.append(" | ".join(cells))

            return ParsedDocument(
                text="\n\n".join(parts) if has_content else "",
                source_name=path.name,
                file_type="docx",
                metadata={
                    "paragraph_count": str(len(doc.paragraphs)),
                    "table_count": str(len(doc.tables)),
                },
            )
