from pathlib import Path

import pymupdf
from PIL import Image

from app.rag.ocr import DEFAULT_OCR, MAX_SIDE, OCR
from app.rag.parsers.base import ParsedDocument, ParsedPage
from app.rag.parsers.errors import DocumentParseError, parser_errors, validate_path

MAX_OCR_PAGES = 50


def _recognize_page(page: pymupdf.Page, ocr: OCR) -> str:
    side = max(page.rect.width, page.rect.height)
    if not 0 < side < float("inf"):
        raise DocumentParseError("Invalid PDF page dimensions", code="read_failed")
    scale = min(150 / 72, MAX_SIDE / side)
    pix = page.get_pixmap(
        matrix=pymupdf.Matrix(scale, scale), colorspace=pymupdf.csRGB, alpha=False, annots=False
    )
    with Image.frombytes("RGB", (pix.width, pix.height), pix.samples) as image:
        return ocr.recognize(image).strip()


class PDFParser:
    def __init__(self, ocr: OCR = DEFAULT_OCR) -> None:
        self.ocr = ocr

    def parse(self, file_path: str | Path) -> ParsedDocument:
        path = validate_path(file_path, ".pdf", "PDF")
        pages: list[ParsedPage] = []
        attempted: list[int] = []
        recognized: list[int] = []
        with parser_errors("PDF"), pymupdf.open(path, filetype="pdf") as pdf:
            if not pdf.is_pdf:
                raise DocumentParseError("Expected PDF content", code="read_failed")
            if pdf.is_encrypted:
                raise DocumentParseError(
                    "Encrypted PDF is not supported", code="encrypted_document"
                )

            for number, page in enumerate(pdf, start=1):
                text = page.get_text().strip()
                # Preserve short digital pages. Blank pages without images need no model.
                if not any(char.isalnum() for char in text) and page.get_image_info():
                    if len(attempted) >= MAX_OCR_PAGES:
                        raise DocumentParseError("Too many scanned pages", code="ocr_page_limit")
                    attempted.append(number)
                    text = _recognize_page(page, self.ocr)
                    if text:
                        recognized.append(number)
                pages.append(ParsedPage(page_number=number, text=text))

        metadata = {"page_count": str(len(pages))}
        if attempted:
            metadata["ocr_attempted_pages"] = ",".join(map(str, attempted))
            metadata["ocr_recognized_pages"] = ",".join(map(str, recognized))
        return ParsedDocument(
            text="\n\n".join(page.text for page in pages if page.text),
            source_name=path.name,
            file_type="pdf",
            pages=pages,
            metadata=metadata,
        )
