import json
from contextlib import closing
from pathlib import Path
from zipfile import ZipFile

from openpyxl import load_workbook

from app.rag.parsers.base import ParsedDocument
from app.rag.parsers.errors import DocumentParseError, parser_errors, validate_path
from app.rag.parsers.tabular import TableBuilder


class XLSXParser:
    def parse(self, file_path: str | Path) -> ParsedDocument:
        path = validate_path(file_path, ".xlsx", "XLSX")
        with parser_errors("XLSX"):
            if path.stat().st_size > 16 * 1024 * 1024:
                raise DocumentParseError("Workbook exceeds input limit", code="too_large")
            with ZipFile(path) as archive:
                entries = archive.infolist()
                if len(entries) > 2000 or sum(e.file_size for e in entries) > 32 * 1024 * 1024:
                    raise DocumentParseError("Workbook exceeds archive limits", code="too_large")
            table = TableBuilder()
            with closing(load_workbook(path, read_only=True, data_only=True, keep_links=False)) as book:
                names = []
                for sheet in book.worksheets:
                    names.append(sheet.title)
                    # Ignore stale dimensions and avoid padding sparse rows to the sheet width.
                    sheet.reset_dimensions()
                    table.add_table(sheet.iter_rows(values_only=True), sheet.title)
                return table.build(path.name, "xlsx", sheets=json.dumps(names, ensure_ascii=False))
