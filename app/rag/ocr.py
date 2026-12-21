"""Shared, CPU-only OCR for a single RGB image at a time."""

from threading import Lock
from typing import Protocol

from PIL import Image

from app.rag.parsers.errors import DocumentParseError

MAX_SIDE = 2048


class OCR(Protocol):
    def recognize(self, image: Image.Image) -> str: ...


def _load_engine():
    from paddleocr import PaddleOCR

    return PaddleOCR(
        device="cpu",
        cpu_threads=2,
        enable_mkldnn=False,
        text_detection_model_name="PP-OCRv5_mobile_det",
        text_recognition_model_name="eslav_PP-OCRv5_mobile_rec",
        use_doc_orientation_classify=False,
        use_doc_unwarping=False,
        use_textline_orientation=False,
        text_recognition_batch_size=1,
    )


class PaddleOCRBackend:
    def __init__(self) -> None:
        self._engine = None
        self._lock = Lock()

    def recognize(self, image: Image.Image) -> str:
        # Paddle predictors and their scratch buffers are shared by all parsers.
        with self._lock:
            if self._engine is None:
                try:
                    self._engine = _load_engine()
                except Exception as error:
                    raise DocumentParseError(
                        "OCR is unavailable", code="ocr_unavailable"
                    ) from error
            try:
                import numpy as np

                pixels = np.asarray(image)[:, :, ::-1].copy()  # RGB to contiguous BGR
                (result,) = self._engine.predict(input=pixels)
                lines = result["rec_texts"]
                if not isinstance(lines, list) or not all(isinstance(s, str) for s in lines):
                    raise ValueError("Invalid OCR lines")
                return "\n".join(line.strip() for line in lines if line.strip())
            except Exception as error:
                raise DocumentParseError("Text recognition failed", code="ocr_failed") from error


DEFAULT_OCR = PaddleOCRBackend()
