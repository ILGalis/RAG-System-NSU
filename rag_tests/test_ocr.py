"""Offline OCR contract tests. No predictor or network access required."""

import io
from unittest.mock import Mock

import pymupdf
import pytest
from PIL import Image

from app.rag import ocr
from app.rag.chunking import chunk_document
from app.rag.parsers.errors import DocumentParseError
from app.rag.parsers.image import ImageParser
from app.rag.parsers.pdf import PDFParser


def test_lazy_cpu_predictor(monkeypatch):
    engine = Mock()
    engine.predict.return_value = [{"rec_texts": [" Привет ", "", "English"]}]
    factory = Mock(return_value=engine)
    monkeypatch.setattr(ocr, "_load_engine", factory)
    backend = ocr.PaddleOCRBackend()
    factory.assert_not_called()
    for _ in range(2):
        assert backend.recognize(Image.new("RGB", (2, 2), "red")) == "Привет\nEnglish"
    factory.assert_called_once()
    assert engine.predict.call_args.kwargs["input"][0, 0].tolist() == [0, 0, 255]


@pytest.mark.parametrize("init", [True, False])
def test_failure(monkeypatch, init):
    factory = Mock()
    target = factory if init else factory.return_value.predict
    target.side_effect = RuntimeError("private path")
    monkeypatch.setattr(ocr, "_load_engine", factory)
    with pytest.raises(DocumentParseError) as err:
        ocr.PaddleOCRBackend().recognize(Image.new("RGB", (10, 10)))
    assert err.value.code == ("ocr_unavailable" if init else "ocr_failed")
    assert "private" not in str(err.value)


def scanned(pdf):
    stream = io.BytesIO()
    Image.new("RGB", (50, 50), "red").save(stream, "PNG")
    page = pdf.new_page(width=1200, height=1600)
    page.insert_image(page.rect, stream=stream.getvalue())
    return page


def test_mixed_pdf(tmp_path):
    path = tmp_path / "lecture.pdf"
    with pymupdf.open() as pdf:
        scanned(pdf).insert_text((30, 30), "Digital")
        scanned(pdf)
        pdf.new_page()
        scanned(pdf)
        pdf.new_page().insert_text((30, 30), "End")
        pdf.save(path)
    fake = Mock()
    fake.recognize.side_effect = ["Скан", ""]
    result = PDFParser(fake).parse(path)
    assert fake.recognize.call_count == 2
    assert max(fake.recognize.call_args.args[0].size) <= ocr.MAX_SIDE
    assert result.text == "Digital\n\nСкан\n\nEnd"
    assert [p.page_number for p in result.pages] == [1, 2, 3, 4, 5]
    assert result.metadata["ocr_attempted_pages"] == "2,4"
    assert result.metadata["ocr_recognized_pages"] == "2"
    assert chunk_document(result)[0].page_numbers == [1, 2, 5]


def test_scan_failure_aborts_document(tmp_path):
    path = tmp_path / "bad.pdf"
    with pymupdf.open() as pdf:
        pdf.new_page().insert_text((30, 30), "First")
        scanned(pdf)
        pdf.save(path)
    fake = Mock()
    fake.recognize.side_effect = DocumentParseError("Unavailable", code="ocr_unavailable")
    with pytest.raises(DocumentParseError, match="Unavailable"):
        PDFParser(fake).parse(path)


@pytest.mark.parametrize("suffix", ["png", "jpg", "JPEG"])
def test_image(tmp_path, suffix):
    path = tmp_path / f"notes.{suffix}"
    Image.new("RGB", (2500, 100)).save(path)
    fake = Mock()
    fake.recognize.return_value = "Notes\nКонспект"
    result = ImageParser(fake).parse(path)
    assert result.file_type == suffix.lower()
    assert result.source_name == path.name and not result.pages
    assert result.metadata["ocr_status"] == "recognized"
    assert max(fake.recognize.call_args.args[0].size) == ocr.MAX_SIDE
    (chunk,) = chunk_document(result)
    assert chunk.text == result.text and chunk.page_numbers == []


@pytest.mark.parametrize("data", [b"", b"invalid", b"\x89PNG\r\n\x1a\n"])
def test_invalid_image(tmp_path, data):
    path = tmp_path / "notes.png"
    path.write_bytes(data)
    fake = Mock()
    with pytest.raises(DocumentParseError):
        ImageParser(fake).parse(path)
    fake.recognize.assert_not_called()


def test_content_and_size(tmp_path, monkeypatch):
    path = tmp_path / "notes.jpg"
    fake = Mock()
    Image.new("RGB", (10, 10)).save(path, "PNG")
    with pytest.raises(DocumentParseError):
        ImageParser(fake).parse(path)
    Image.new("RGB", (10, 10)).save(path)
    monkeypatch.setattr("app.rag.parsers.image.MAX_PIXELS", 99)
    with pytest.raises(DocumentParseError, match="pixel limit"):
        ImageParser(fake).parse(path)
    fake.recognize.assert_not_called()


def test_cpu_configuration(monkeypatch):
    import sys

    module = Mock()
    monkeypatch.setitem(sys.modules, "paddleocr", module)
    ocr._load_engine()
    options = module.PaddleOCR.call_args.kwargs
    assert options["device"] == "cpu"
    assert options["text_detection_model_name"] == "PP-OCRv5_mobile_det"
    assert options["text_recognition_model_name"] == "eslav_PP-OCRv5_mobile_rec"
    assert options["text_recognition_batch_size"] == 1


def test_scan_budget(tmp_path, monkeypatch):
    monkeypatch.setattr("app.rag.parsers.pdf.MAX_OCR_PAGES", 1)
    path = tmp_path / "long.pdf"
    with pymupdf.open() as pdf:
        scanned(pdf)
        scanned(pdf)
        pdf.save(path)
    fake = Mock()
    fake.recognize.return_value = "First"
    with pytest.raises(DocumentParseError) as err:
        PDFParser(fake).parse(path)
    assert err.value.code == "ocr_page_limit"
    fake.recognize.assert_called_once()


@pytest.mark.parametrize("ext", ["png", "jpg", "jpeg", "pdf"])
def test_scoped_ocr_citations(tmp_path, monkeypatch, ext):
    from qdrant_client import QdrantClient

    from app.rag.integration import RAGApplication, RAGOperationError
    from app.rag.vector_store import VectorStore

    path = tmp_path / f"stored.{ext}"
    if ext == "pdf":
        with pymupdf.open() as pdf:
            pdf.new_page()
            scanned(pdf)
            pdf.save(path)
    else:
        Image.new("RGB", (50, 50)).save(path)
    predict = Mock(return_value=" ")
    monkeypatch.setattr(ocr.DEFAULT_OCR, "recognize", predict)
    embedding = Mock()
    embedding.embed.return_value = [[1.0, 0.0]]
    embedding.embed_text.return_value = [1.0, 0.0]
    provider = Mock()
    provider.complete.return_value = (
        '{"found":true,"answer":"Tuesday [S1].","sources":[{"ref":"S1","quote":"Exam Tuesday."}]}'
    )
    client = QdrantClient(":memory:")
    try:
        store = VectorStore(client, dimension=2)
        store.ensure_collection()
        app = RAGApplication(embedding, store, provider)
        with pytest.raises(RAGOperationError) as err:
            app.ingest_document(path, space_id="a", document_id="42")
        assert err.value.code == "empty_document"
        embedding.embed.assert_not_called()
        predict.return_value = "Exam Tuesday."
        result = app.ingest_document(
            path, space_id="a", document_id="42", source_name=f"Exam.{ext}"
        )
        assert result.space_id == "a"
        assert not app.ask("When?", space_id="b").found
        provider.complete.assert_not_called()
        (source,) = app.ask("When?", space_id="a").sources
        assert source.source_name == f"Exam.{ext}" and source.document_id == "42"
        assert source.page_numbers == ((2,) if ext == "pdf" else ())
        assert source.quote == "Exam Tuesday."
        assert (source.quote_start_char, source.quote_end_char) == (0, 13)
    finally:
        client.close()
