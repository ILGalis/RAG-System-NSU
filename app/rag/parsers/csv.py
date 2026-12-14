import csv
from io import StringIO
from pathlib import Path

from app.rag.parsers.base import ParsedDocument
from app.rag.parsers.errors import DocumentParseError, parser_errors, validate_path
from app.rag.parsers.tabular import TableBuilder


class CSVParser:
    def parse(self, file_path: str | Path) -> ParsedDocument:
        path = validate_path(file_path, ".csv", "CSV")
        with parser_errors("CSV"):
            if path.stat().st_size > 4 * 1024 * 1024:
                raise DocumentParseError("CSV exceeds the input limit", code="too_large")
            data = path.read_bytes()
            if b"\x00" in data:
                raise DocumentParseError("Invalid CSV text", code="invalid_text")
            encoding = "utf-8-sig"
            try:
                text = data.decode(encoding)
            except UnicodeDecodeError:
                encoding = "cp1251"
                text = data.decode(encoding)
            first = next((line for line in StringIO(text) if line.strip()), "")
            try:
                delimiter = csv.Sniffer().sniff(first[:4096], delimiters=",;\t").delimiter
            except csv.Error:
                delimiter = ","
            table = TableBuilder()
            reader = csv.reader(StringIO(text, newline=""), delimiter=delimiter, strict=True)
            try:
                table.add_table(reader)
            except csv.Error as error:
                raise DocumentParseError("Invalid CSV record", code="invalid_csv") from error
            return table.build(path.name, "csv", encoding=encoding, delimiter=delimiter)
