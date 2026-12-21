from pathlib import Path

from PIL import Image, ImageOps

from app.rag.ocr import DEFAULT_OCR, MAX_SIDE, OCR
from app.rag.parsers.base import ParsedDocument
from app.rag.parsers.errors import DocumentParseError, parser_errors, validate_path

_FORMATS = {".png": "PNG", ".jpg": "JPEG", ".jpeg": "JPEG"}
MAX_BYTES = 20 * 1024 * 1024
MAX_PIXELS = 16_000_000


class ImageParser:
    def __init__(self, ocr: OCR = DEFAULT_OCR) -> None:
        self.ocr = ocr

    def parse(self, file_path: str | Path) -> ParsedDocument:
        path = validate_path(file_path, tuple(_FORMATS), "PNG or JPEG")
        suffix = path.suffix.lower()
        with parser_errors("image"):
            if path.stat().st_size > MAX_BYTES:
                raise DocumentParseError("Image exceeds size limit", code="image_too_large")
            with Image.open(path, formats=[_FORMATS[suffix]]) as image:
                if image.width * image.height > MAX_PIXELS or max(image.size) > 16384:
                    raise DocumentParseError("Image exceeds pixel limit", code="image_too_large")
                if getattr(image, "is_animated", False):
                    raise DocumentParseError(
                        "Animated images are unsupported", code="unsupported_format"
                    )
                image.load()
                image.thumbnail((MAX_SIDE, MAX_SIDE))
                ImageOps.exif_transpose(image, in_place=True)
                with image.convert("RGBA") as rgba, Image.new("RGB", rgba.size, "white") as rgb:
                    rgb.paste(rgba, mask=rgba.getchannel("A"))
                    text = self.ocr.recognize(rgb).strip()
            return ParsedDocument(
                text=text,
                source_name=path.name,
                file_type=suffix[1:],
                metadata={"ocr_status": "recognized" if text else "empty"},
            )
