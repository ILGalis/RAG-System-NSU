
from pathlib import Path

from app.rag.parsers.base import ParsedDocument
from app.rag.parsers.errors import DocumentParseError, parser_errors, validate_path


class TXTParser:

    ENCODINGS = ("utf-8-sig", "cp1251", "cp1252")

    def parse(self, file_path: str | Path) -> ParsedDocument:
        path = validate_path(file_path, ".txt", "TXT")
        with parser_errors("TXT"):
            raw_data = path.read_bytes()
            if b"\x00" in raw_data:
                raise DocumentParseError("TXT file contains binary data", code="invalid_text")
            text = None

            for encoding in self.ENCODINGS:
                try:
                    text = raw_data.decode(encoding)
                    break
                except UnicodeDecodeError:
                    continue

            if text is None:
                raise DocumentParseError("Could not decode TXT file", code="invalid_encoding")

            return ParsedDocument(
                text=text.strip(),
                source_name=path.name,
                file_type="txt",
                metadata={"encoding": encoding},
            )
