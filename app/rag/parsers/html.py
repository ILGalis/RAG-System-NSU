from pathlib import Path

from lxml import etree, html

from app.rag.parsers.base import ParsedDocument
from app.rag.parsers.errors import DocumentParseError, parser_errors, validate_path

SKIP = {"head", "script", "style", "noscript", "template", "nav", "aside", "footer", "iframe", "svg", "form"}
BLOCK = {"article", "section", "div", "p", "li", "tr", "br", "pre", "blockquote",
         "h1", "h2", "h3", "h4", "h5", "h6", "dt", "dd", "table", "hr"}


def _extract(root) -> str:
    lines = []
    parts = []

    def flush():
        line = " ".join("".join(parts).split())
        if line:
            lines.append(line)
        parts.clear()

    def visit(node):
        if (not isinstance(node.tag, str) or node.tag in SKIP or "hidden" in node.attrib
                or node.get("aria-hidden", "").lower() == "true"):
            return
        if node.tag in BLOCK:
            flush()
        if node.tag in {"th", "td"} and node.getprevious() is not None:
            parts.append(" | ")
        parts.append(node.text or "")
        for child in node:
            visit(child)
            parts.append(child.tail or "")
        if node.tag in BLOCK:
            flush()

    visit(root)
    flush()
    return "\n\n".join(lines)


class HTMLParser:
    def parse(self, file_path: str | Path) -> ParsedDocument:
        path = validate_path(file_path, (".html", ".htm"), "HTML")
        with parser_errors("HTML"):
            if path.stat().st_size > 4 * 1024 * 1024:
                raise DocumentParseError("HTML exceeds the input limit", code="too_large")
            data = path.read_bytes()
            if b"\x00" in data:
                raise DocumentParseError("Invalid HTML text", code="invalid_text")
            parser = html.HTMLParser(encoding="utf-8", no_network=True, recover=True)
            try:
                root = html.document_fromstring(data, parser=parser)
            except etree.ParserError:
                # Comments and declarations alone have no document element.
                root = None
            return ParsedDocument(_extract(root) if root is not None else "", path.name, "html")
