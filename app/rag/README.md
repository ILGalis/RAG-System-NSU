# RAG document ingestion

`RAGApplication.ingest_document` accepts PDF, DOCX, TXT, PPTX, Markdown, HTML,
CSV and XLSX. Scanned pages, PNG and JPEG (.jpg or .jpeg) require optional OCR.
The web application currently accepts PDF, DOCX and TXT only.

## OCR runtime

Install both dependency files in the ingestion worker's Python 3.12 environment.
The standard parser tests need only requirements-rag.txt.

```sh
python -m pip install -r requirements-rag.txt -r requirements-ocr.txt
python -m rag_eval.ocr_smoke
```

The smoke check generates local Russian and English samples and a mixed PDF.
It needs no API key or embedding model. The first run downloads the mobile
PP-OCRv5 detector and East Slavic recognizer to the PaddleX cache. Preload
them under the worker's account for offline deployments. On Apple Silicon
the CPU predictor uses two threads. Each process loads its own copy on demand.

The parser keeps PDF pages with alphanumeric text and runs OCR once per
image-bearing page without such text. A digital header may hide a scanned
body from this heuristic. PDF references are one-based. Images have no page
number. OCR text can contain errors, especially in equations and tables.
Check important quotations against the original.

Rendering is limited to 150 dpi and a 2048-pixel long edge, with at most
50 OCR pages per PDF. Single-frame images must fit within 20 MiB, 16 million
pixels and 16384 pixels per side. Blank recognition produces no chunks.
Rendering and inference failures abort ingestion before storage.
