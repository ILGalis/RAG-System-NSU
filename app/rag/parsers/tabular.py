from collections.abc import Iterable, Sequence
from datetime import date
from decimal import Decimal, InvalidOperation

from app.rag.parsers.base import ParsedDocument, TableRow
from app.rag.parsers.errors import DocumentParseError


def _text(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, date):
        return value.isoformat()
    return str(value).strip()


def _looks_like_data(value: str) -> bool:
    try:
        Decimal(value.replace(",", "."))
    except InvalidOperation:
        return False
    return True


class TableBuilder:
    """Track offsets in the rendered document, including separators between rows."""

    def __init__(self) -> None:
        self.lines: list[str] = []
        self.rows: list[TableRow] = []
        self.position = 0

    def add_table(self, records: Iterable[Sequence], sheet: str | None = None) -> None:
        headers = None
        for number, record in enumerate(records, 1):
            if number > 100_000 or len(record) > 512:
                raise DocumentParseError("Table dimensions exceed limits", code="too_large")
            values = [_text(value) for value in record]
            if not any(values):
                continue
            is_header = headers is None and not any(_looks_like_data(v) for v in values)
            if headers is None:
                if sum(map(len, values)) > 32_768:
                    raise DocumentParseError("Table header exceeds limit", code="too_large")
                headers = values if is_header else [""] * len(values)
            if is_header:
                fields = values
            else:
                fields = []
                for index in range(max(len(headers), len(values))):
                    label = headers[index] if index < len(headers) else ""
                    value = values[index] if index < len(values) else ""
                    fields.append(f"{label or f'Column {index + 1}'}: {value}")
            prefix = f"Sheet {sheet}, " if sheet else ""
            line = f"{prefix}Row {number}: " + "; ".join(fields)
            start = self.position + (2 if self.lines else 0)
            self.position = start + len(line)
            if self.position > 4_000_000 or len(self.rows) >= 50_000:
                raise DocumentParseError("Table output exceeds limits", code="too_large")
            self.lines.append(line)
            self.rows.append(TableRow(number, start, self.position, sheet))

    def build(self, name: str, kind: str, **metadata: str) -> ParsedDocument:
        return ParsedDocument("\n\n".join(self.lines), name, kind, metadata=metadata, rows=self.rows)
