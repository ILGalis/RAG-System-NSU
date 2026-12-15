import json
from datetime import date
from zipfile import ZipFile

import pytest
from openpyxl import Workbook

from app.rag.chunking import chunk_document
from app.rag.parsers.csv import CSVParser
from app.rag.parsers.errors import DocumentParseError
from app.rag.parsers.html import HTMLParser
from app.rag.parsers.xlsx import XLSXParser


@pytest.mark.parametrize("suffix", [".html", ".HTM"])
def test_html_structure(tmp_path, suffix):
    path = tmp_path / ("notes" + suffix)
    path.write_text("""<head><style>noise</style></head><nav>menu</nav>
        <h1>Тема &amp; цель</h1><p>A <b>bold</b> term<script>noise</script>.</p>
        <ul><li>one<li>two</ul><table><tr><th>A<th>B<tr><td>1<td>2</table>
        <div hidden>secret</div><p>unfinished""")
    doc = HTMLParser().parse(path)
    assert doc.text.split("\n\n") == ["Тема & цель", "A bold term.", "one", "two",
                                      "A | B", "1 | 2", "unfinished"]
    assert doc.source_name == path.name and doc.file_type == "html"
    assert not chunk_document(doc)[0].page_numbers


@pytest.mark.parametrize("content", ["", "  ", "<!-- comment -->", "<script>alert(1)</script>", "<style>x</style>"])
def test_empty_html(tmp_path, content):
    path = tmp_path / "empty.html"
    path.write_text(content)
    assert not chunk_document(HTMLParser().parse(path))


@pytest.mark.parametrize("delimiter,encoding", [(",", "utf-8-sig"), (";", "cp1251"), ("\t", "utf-8")])
def test_csv_records(tmp_path, delimiter, encoding):
    path = tmp_path / "marks.csv"
    path.write_bytes('Имя|Балл|ID\n"Иван|И."|4.50|001\n\nАнна||2\nЮля|5'.replace(
        "|", delimiter).encode(encoding))
    doc = CSVParser().parse(path)
    assert doc.metadata["delimiter"] == delimiter
    assert f"Имя: Иван{delimiter}И.; Балл: 4.50; ID: 001" in doc.text
    assert "Row 4: Имя: Анна; Балл: ; ID: 2" in doc.text
    assert [row.number for row in doc.rows] == [1, 2, 4, 5]
    assert doc.text.rstrip().endswith("ID:")


def test_csv_invalid_and_empty(tmp_path):
    path = tmp_path / "grades.csv"
    path.write_text("")
    assert not CSVParser().parse(path).rows
    path.write_text('a,b\n1,"broken')
    with pytest.raises(DocumentParseError, match="Invalid CSV"):
        CSVParser().parse(path)
    path.write_text("," * 513)
    with pytest.raises(DocumentParseError, match="dimensions"):
        CSVParser().parse(path)


def test_workbook_rows_dates_and_offsets(tmp_path):
    path = tmp_path / "marks.xlsx"
    book = Workbook()
    sheet = book.active
    sheet.title = "Оценки"
    sheet.append(["Name", "Score", "Date", "Total"])
    sheet.append(["Ivan", 4.5, date(2026, 5, 1), "=B2+1"])
    book.create_sheet("Empty")
    other = book.create_sheet("Notes")
    other["A3"] = "Topic"
    other["A5"] = "Physics " * 40
    book.save(path)
    doc = XLSXParser().parse(path)
    assert json.loads(doc.metadata["sheets"]) == ["Оценки", "Empty", "Notes"]
    assert "Score: 4.5; Date: 2026-05-01" in doc.text
    assert "B2+1" not in doc.text
    assert [row.number for row in doc.rows] == [1, 2, 3, 5]
    chunks = chunk_document(doc, 150, 15)
    assert len(chunks) > 3
    assert chunks[0].metadata["sheet_name"] == "Оценки"
    assert chunks[0].metadata["row_end"] == "2"
    assert chunks[-1].metadata["row_start"] == "5"
    for index, chunk in enumerate(chunks):
        assert chunk.chunk_index == index
        assert not chunk.page_numbers
        assert chunk.text == doc.text[chunk.start_char:chunk.end_char]
        if index:
            assert chunk.metadata["sheet_name"] == "Notes"
            assert "Оценки" not in chunk.text


def test_corrupt_and_empty_workbook(tmp_path):
    path = tmp_path / "empty.xlsx"
    Workbook().save(path)
    assert XLSXParser().parse(path).text == ""
    path.write_bytes(b"corrupt")
    with pytest.raises(DocumentParseError):
        XLSXParser().parse(path)


def test_cached_formula_result(tmp_path):
    original = tmp_path / "original.xlsx"
    book = Workbook()
    book.active.append(["Score"])
    book.active.append(["=3+4"])
    book.save(original)
    cached = tmp_path / "cached.xlsx"
    with ZipFile(original) as src, ZipFile(cached, "w") as dst:
        for name in src.namelist():
            data = src.read(name)
            if name == "xl/worksheets/sheet1.xml":
                data = data.replace(b"<v></v>", b"<v>7</v>")
            dst.writestr(name, data)
    assert "Score: 7" in XLSXParser().parse(cached).text
    assert "3+4" not in XLSXParser().parse(original).text


def test_csv_multiline_and_extra_column(tmp_path):
    path = tmp_path / "notes.csv"
    path.write_text('Topic,Notes\nA,"first\nsecond",007\nB,last')
    doc = CSVParser().parse(path)
    assert "Notes: first\nsecond; Column 3: 007" in doc.text
    assert doc.rows[-1].number == 3


@pytest.mark.parametrize("parser,suffix", [(CSVParser, "csv"), (HTMLParser, "html"),
                                           (XLSXParser, "xlsx")])
def test_large_input_rejected_before_parsing(tmp_path, parser, suffix):
    path = tmp_path / ("large." + suffix)
    with path.open("wb") as stream:
        stream.truncate(17 * 1024 * 1024)
    with pytest.raises(DocumentParseError) as error:
        parser().parse(path)
    assert error.value.code == "too_large"


def test_numeric_csv_without_header(tmp_path):
    path = tmp_path / "numbers.csv"
    path.write_text("001,3.50\n002,4.50")
    doc = CSVParser().parse(path)
    assert "Row 1: Column 1: 001; Column 2: 3.50" in doc.text
    assert "Row 2: Column 1: 002; Column 2: 4.50" in doc.text
