from pathlib import Path

from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE

from app.rag.parsers.base import ParsedDocument, ParsedPage
from app.rag.parsers.errors import parser_errors, validate_path


def _shape_text(shapes) -> list[str]:
    parts = []
    for shape in shapes:
        if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
            parts.extend(_shape_text(shape.shapes))
        elif shape.has_text_frame:
            text = shape.text_frame.text.replace("\v", "\n").strip()
            if text:
                parts.append(text)
        elif shape.has_table:
            for row in shape.table.rows:
                cells = [
                    cell.text.strip().replace("\n", " / ")
                    for cell in row.cells if not cell.is_spanned
                ]
                if any(cells):
                    parts.append(" | ".join(cells))
    return parts


class PPTXParser:
    def parse(self, file_path: str | Path) -> ParsedDocument:
        path = validate_path(file_path, ".pptx", "PPTX")
        with parser_errors("PPTX"):
            presentation = Presentation(path)
            pages = [
                ParsedPage(number, "\n\n".join(_shape_text(slide.shapes)))
                for number, slide in enumerate(presentation.slides, start=1)
            ]
            return ParsedDocument(
                text="\n\n".join(page.text for page in pages if page.text),
                source_name=path.name, file_type="pptx", pages=pages,
                metadata={"slide_count": str(len(pages)), "reference_kind": "slide"},
            )
