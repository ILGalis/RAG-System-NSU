
from pathlib import Path

import pymupdf

from app.rag.parsers.base import ParsedDocument, ParsedPage
from app.rag.parsers.errors import DocumentParseError, parser_errors, validate_path


class PDFParser:
    
    def parse(self, file_path: str | Path) -> ParsedDocument:
        path = validate_path(file_path, ".pdf", "PDF")

        pages: list[ParsedPage] = []

        with parser_errors("PDF"):
            with pymupdf.open(path) as pdf:
                if pdf.is_encrypted:
                    raise DocumentParseError("Encrypted PDF is not supported", code="encrypted_document")

                for page_number, page in enumerate(pdf, start=1):
                    text = page.get_text().strip()
                    pages.append(
                        ParsedPage(
                            page_number=page_number,
                            text=text,
                        )
                    )

            full_text = "\n\n".join(
                page.text for page in pages if page.text
            )

            return ParsedDocument(
                text=full_text,
                source_name=path.name,
                file_type="pdf",
                pages=pages,
                metadata={"page_count": str(len(pages))},
            )
