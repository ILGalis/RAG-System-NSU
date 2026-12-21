import json
from unittest.mock import Mock, patch

import pymupdf
import pytest
from docx import Document
from openpyxl import Workbook
from pptx import Presentation
from pptx.util import Inches
from qdrant_client import QdrantClient

from app.rag.chunking import chunk_document
from app.rag.integration import RAGApplication, RAGOperationError
from app.rag.parsers.docx import DOCXParser
from app.rag.parsers.errors import DocumentParseError
from app.rag.parsers.markdown import MarkdownParser
from app.rag.parsers.pdf import PDFParser
from app.rag.parsers.pptx import PPTXParser
from app.rag.parsers.txt import TXTParser
from app.rag.vector_store import VectorStore

PARSERS = [(PDFParser, ".pdf"), (DOCXParser, ".docx"), (TXTParser, ".txt"),
           (PPTXParser, ".pptx"), (MarkdownParser, ".md")]


def add_text(shapes, text):
    box = shapes.add_textbox(Inches(1), Inches(1), Inches(5), Inches(1))
    box.text = text
    return box


@pytest.fixture
def deck(tmp_path):
    path = tmp_path / "lecture.pptx"
    presentation = Presentation()
    first = presentation.slides.add_slide(presentation.slide_layouts[0])
    first.shapes.title.text = "Лекция по алгебре"
    first.placeholders[1].text = "Введение"
    presentation.slides.add_slide(presentation.slide_layouts[6])
    third = presentation.slides.add_slide(presentation.slide_layouts[6])
    add_text(third.shapes, "Exam Tuesday.")
    group = third.shapes.add_group_shape()
    add_text(group.shapes, "Grouped definition")
    nested = group.shapes.add_group_shape()
    add_text(nested.shapes, "Nested text")
    table = third.shapes.add_table(2, 2, Inches(1), Inches(3), Inches(5), Inches(1)).table
    for row, values in zip(table.rows, [("Term", "Definition"), ("RAG", "Grounded answers")]):
        for cell, value in zip(row.cells, values):
            cell.text = value
    presentation.save(path)
    return path


def test_pptx_slides_grouped_text_tables_and_offsets(deck):
    result = PPTXParser().parse(deck)
    assert result.file_type == "pptx"
    assert result.source_name == deck.name
    assert [page.page_number for page in result.pages] == [1, 2, 3]
    assert result.pages[1].text == ""
    assert result.text == "\n\n".join(p.text for p in result.pages if p.text)
    assert result.text.index("Лекция") < result.text.index("Exam Tuesday.")
    assert "Grouped definition\n\nNested text" in result.text
    assert "Term | Definition\n\nRAG | Grounded answers" in result.text
    assert result.metadata == {"slide_count": "3", "reference_kind": "slide"}
    chunks = chunk_document(result, chunk_size=65, overlap=10)
    assert 2 not in {page for chunk in chunks for page in chunk.page_numbers}
    assert {page for chunk in chunks for page in chunk.page_numbers} == {1, 3}
    for chunk in chunks:
        assert result.text[chunk.start_char:chunk.end_char] == chunk.text
        assert chunk.metadata == {"file_type": "pptx", "reference_kind": "slide"}


def test_pptx_merged_cells_appear_once(tmp_path):
    presentation = Presentation()
    slide = presentation.slides.add_slide(presentation.slide_layouts[6])
    table = slide.shapes.add_table(1, 2, 0, 0, Inches(5), Inches(1)).table
    table.cell(0, 0).merge(table.cell(0, 1))
    table.cell(0, 0).text = "Merged heading"
    path = tmp_path / "merged.pptx"
    presentation.save(path)
    assert PPTXParser().parse(path).text == "Merged heading"


@pytest.mark.parametrize("with_slide", [False, True])
def test_empty_pptx_has_no_chunks(tmp_path, with_slide):
    presentation = Presentation()
    if with_slide:
        presentation.slides.add_slide(presentation.slide_layouts[6])
    path = tmp_path / "empty.pptx"
    presentation.save(path)
    document = PPTXParser().parse(path)
    assert document.text == ""
    assert chunk_document(document) == []


@pytest.mark.parametrize("data", [b"", b"not a zip", b"PK\x03\x04broken"])
def test_corrupt_pptx_has_safe_error_with_original_cause(tmp_path, data):
    path = tmp_path / "broken.pptx"
    path.write_bytes(data)
    with pytest.raises(DocumentParseError, match="Could not read PPTX file") as caught:
        PPTXParser().parse(path)
    assert caught.value.code == "read_failed"
    assert caught.value.__cause__ is not None
    assert str(tmp_path) not in str(caught.value)


def test_markdown_retains_exact_structure_and_citation_offsets(tmp_path):
    text = "# Заголовок\r\n\r\nParagraph.\r\n\r\n- first\r\n- second\r\n\r\n~~~python\r\n    print('x')\r\n~~~\r\n\r\n[Link](https://example.org)\r\n"
    path = tmp_path / "notes.MD"
    path.write_bytes(b"\xef\xbb\xbf" + text.encode())
    document = MarkdownParser().parse(path)
    assert document.text == text
    assert document.file_type == "md"
    assert document.pages == []
    assert document.metadata == {"encoding": "utf-8-sig"}
    for chunk in chunk_document(document, chunk_size=60, overlap=10):
        assert document.text[chunk.start_char:chunk.end_char] == chunk.text
        assert chunk.page_numbers == []


@pytest.mark.parametrize("text", ["", " \n\t "])
def test_empty_markdown_returns_no_chunks(tmp_path, text):
    path = tmp_path / "empty.md"
    path.write_text(text)
    result = MarkdownParser().parse(path)
    assert result.text == text
    assert chunk_document(result) == []


def test_markdown_encoding_failure_has_safe_diagnostics(tmp_path):
    path = tmp_path / "bad.md"
    path.write_bytes(b"\xff\xfe\xff")
    with pytest.raises(DocumentParseError, match="UTF-8") as caught:
        MarkdownParser().parse(path)
    assert caught.value.code == "invalid_encoding"
    assert isinstance(caught.value.__cause__, UnicodeDecodeError)


@pytest.mark.parametrize("parser,suffix", PARSERS)
def test_missing_file_contract_is_preserved(parser, suffix, tmp_path):
    with pytest.raises(FileNotFoundError):
        parser().parse(tmp_path / ("missing" + suffix))


@pytest.mark.parametrize("parser,suffix", PARSERS)
def test_wrong_extension_is_consistent(parser, suffix, tmp_path):
    path = tmp_path / "wrong.bin"
    path.write_bytes(b"data")
    with pytest.raises(DocumentParseError) as caught:
        parser().parse(path)
    assert caught.value.code == "unsupported_format"


@pytest.mark.parametrize("parser,suffix", PARSERS)
def test_read_failure_retains_cause_and_safe_message(parser, suffix, tmp_path):
    path = tmp_path / ("locked" + suffix)
    path.write_bytes(b"x")
    with (
        patch.object(type(path), "is_file", side_effect=PermissionError("private path")),
        pytest.raises(DocumentParseError) as caught,
    ):
        parser().parse(path)
    assert caught.value.code == "read_failed"
    assert isinstance(caught.value.__cause__, PermissionError)
    assert "private" not in str(caught.value)


@pytest.mark.parametrize("parser,suffix", [(TXTParser, ".txt"), (MarkdownParser, ".md")])
def test_binary_text_is_rejected(parser, suffix, tmp_path):
    path = tmp_path / ("binary" + suffix)
    path.write_bytes(b"hello\x00world")
    with pytest.raises(DocumentParseError) as caught:
        parser().parse(path)
    assert caught.value.code == "invalid_text"


@pytest.mark.parametrize("parser,suffix", [(PDFParser, ".pdf"), (DOCXParser, ".docx")])
def test_old_office_parsers_wrap_corrupt_inputs(parser, suffix, tmp_path):
    path = tmp_path / ("bad" + suffix)
    path.write_bytes(b"invalid")
    with pytest.raises(DocumentParseError) as caught:
        parser().parse(path)
    assert isinstance(caught.value, ValueError)
    assert caught.value.__cause__ is not None


def test_empty_docx_table_does_not_create_false_text(tmp_path):
    doc = Document()
    doc.add_table(rows=2, cols=2)
    path = tmp_path / "blank.docx"
    doc.save(path)
    assert DOCXParser().parse(path).text == ""


def test_pdf_without_text_retains_real_page_numbers(tmp_path):
    path = tmp_path / "blank.pdf"
    with pymupdf.open() as pdf:
        pdf.new_page()
        pdf.save(path)
    doc = PDFParser().parse(path)
    assert doc.pages[0].page_number == 1
    assert doc.text == ""
    assert chunk_document(doc) == []


class FakeEmbedding:
    def embed(self, texts):
        return [[1.0, 0.0] for _ in texts]

    def embed_text(self, text):
        return self.embed([text])[0]


@pytest.mark.parametrize("kind", ["pptx", "md", "html", "htm", "csv", "xlsx"])
def test_new_formats_through_ingestion_search_and_citations(tmp_path, deck, kind):
    path = tmp_path / ("notes." + kind)
    if kind == "pptx":
        path = deck
    elif kind == "xlsx":
        book = Workbook()
        book.active.title = "Schedule"
        book.active.append(["Event"])
        book.active.append(["Exam Tuesday."])
        book.save(path)
    elif kind == "csv":
        path.write_text("Event\nExam Tuesday.")
    elif kind in {"html", "htm"}:
        path.write_text("<p>Exam Tuesday.</p>")
    elif kind == "md":
        path.write_text("# Schedule\n\nExam Tuesday.\n\n- Bring notes\n")
    provider = Mock()
    provider.complete.return_value = json.dumps({
        "found": True, "answer": "Tuesday [S1].",
        "sources": [{"ref": "S1", "quote": "Exam Tuesday."}],
    })
    client = QdrantClient(":memory:")
    try:
        store = VectorStore(client, dimension=2)
        store.ensure_collection()
        application = RAGApplication(FakeEmbedding(), store, provider)
        application.ingest_document(path, space_id="course", document_id="42",
                                    source_name="Original." + kind)
        result = application.ask("When is the exam?", space_id="course")
        source, = result.sources
        assert source.source_name == "Original." + kind
        assert source.document_id == "42"
        assert source.sheet_name == ("Schedule" if kind == "xlsx" else None)
        if kind in {"xlsx", "csv"}:
            assert (source.row_start, source.row_end) == (1, 2)
            assert result.to_dict()["sources"][0]["row_end"] == 2
        assert source.page_numbers == ((1, 3) if kind == "pptx" else ())
        assert source.reference_kind == ("slide" if kind == "pptx" else None)
        assert result.to_dict()["sources"][0]["reference_kind"] == source.reference_kind
        provider.reset_mock()
        assert not application.ask("Exam?", space_id="other").found
        provider.complete.assert_not_called()
    finally:
        client.close()


@pytest.mark.parametrize("suffix", [".md", ".pptx"])
def test_ingestion_rejects_empty_new_formats_before_embedding(tmp_path, suffix):
    path = tmp_path / ("empty" + suffix)
    if suffix == ".pptx":
        Presentation().save(path)
    else:
        path.write_text("")
    client = QdrantClient(":memory:")
    try:
        store = VectorStore(client, dimension=2)
        store.ensure_collection()
        embedding = Mock()
        app = RAGApplication(embedding, store, Mock())
        with pytest.raises(RAGOperationError) as caught:
            app.ingest_document(path, space_id="course", document_id="d")
        assert caught.value.code == "empty_document"
        embedding.embed.assert_not_called()
    finally:
        client.close()


def test_docx_blank_rows_preserve_existing_nonempty_document_offsets(tmp_path):
    doc = Document()
    doc.add_paragraph("Before")
    table = doc.add_table(rows=2, cols=2)
    table.cell(0, 0).text = "Value"
    doc.add_paragraph("After")
    path = tmp_path / "table.docx"
    doc.save(path)
    assert DOCXParser().parse(path).text == "Before\n\nValue | \n\n | \n\nAfter"


def test_invalid_processing_inputs_are_sanitized_at_integration(tmp_path):
    client = QdrantClient(":memory:")
    try:
        store = VectorStore(client, dimension=2)
        store.ensure_collection()
        app = RAGApplication(Mock(), store, Mock())
        unsupported = tmp_path / "file.unsupported"
        unsupported.write_text("a,b")
        with pytest.raises(RAGOperationError) as caught:
            app.ingest_document(unsupported, space_id="s", document_id="d")
        assert caught.value.code == "unsupported_format"
        corrupt = tmp_path / "corrupt.pptx"
        corrupt.write_text("private corrupted content")
        with pytest.raises(RAGOperationError) as caught:
            app.ingest_document(corrupt, space_id="s", document_id="d")
        assert caught.value.code == "document_read_failed"
        assert "private" not in str(caught.value)
        app.embedding.embed.assert_not_called()
    finally:
        client.close()


def test_encrypted_pdf_uses_common_error_type(tmp_path):
    path = tmp_path / "encrypted.pdf"
    with pymupdf.open() as pdf:
        pdf.new_page()
        pdf.save(path, encryption=pymupdf.PDF_ENCRYPT_AES_256,
                 owner_pw="owner", user_pw="secret")
    with pytest.raises(DocumentParseError) as caught:
        PDFParser().parse(path)
    assert caught.value.code == "encrypted_document"


def test_parsers_wrap_read_errors_after_path_validation(tmp_path):
    path = tmp_path / "lecture.md"
    path.write_text("# Test")
    with (
        patch.object(type(path), "read_bytes", side_effect=PermissionError("private path")),
        pytest.raises(DocumentParseError) as caught,
    ):
        MarkdownParser().parse(path)
    assert caught.value.code == "read_failed"
    assert isinstance(caught.value.__cause__, PermissionError)
