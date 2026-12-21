"""Run manually with the optional OCR runtime. Uses only synthetic samples."""

from pathlib import Path
from tempfile import TemporaryDirectory

import pymupdf

from app.rag.parsers.image import ImageParser
from app.rag.parsers.pdf import PDFParser


def main():
    with TemporaryDirectory() as folder, pymupdf.open() as pdf:
        path = Path(folder)
        pdf.new_page().insert_text((32, 60), "Digital page")
        for index, (text, ext) in enumerate(
            [
                ("Расписание занятий", "png"),
                ("Lecture schedule", "jpg"),
            ],
            1,
        ):
            with pymupdf.open() as sample:
                page = sample.new_page(width=450, height=120)
                page.insert_font(fontname="NSU", fontbuffer=pymupdf.Font("cjk").buffer)
                page.insert_text((32, 70), text, fontname="NSU", fontsize=28)
                pixmap = page.get_pixmap(matrix=pymupdf.Matrix(2, 2))
                image = path / f"sample{index}.{ext}"
                pixmap.save(str(image))
            scan = pdf.new_page(width=450, height=120)
            scan.insert_image(scan.rect, filename=str(image))
            actual = ImageParser().parse(image).text
            print(ext, repr(actual))
            if text.casefold() not in actual.casefold():
                raise RuntimeError(f"Unexpected {ext} recognition")
        pdf.save(path / "mixed.pdf")
        result = PDFParser().parse(path / "mixed.pdf")
        print(result.metadata, repr(result.text))
        for page, expected in zip(
            result.pages, ["Digital page", "Расписание занятий", "Lecture schedule"], strict=True
        ):
            if expected.casefold() not in page.text.casefold():
                raise RuntimeError(f"Unexpected text on page {page.page_number}")


if __name__ == "__main__":
    main()
