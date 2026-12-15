"""Shared parser failures with safe messages and chained developer diagnostics."""
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path


class DocumentParseError(ValueError):
    def __init__(self, message: str, *, code: str) -> None:
        super().__init__(message)
        self.code = code


def validate_path(file_path: str | Path, suffix: str | tuple[str, ...], label: str) -> Path:
    if not isinstance(file_path, (str, Path)):
        raise DocumentParseError("Document path must be a string or Path", code="invalid_input")
    path = Path(file_path)
    try:
        exists = path.is_file()
    except OSError as error:
        raise DocumentParseError(f"Could not read {label} file", code="read_failed") from error
    if not exists:
        raise FileNotFoundError(f"{label} file not found")
    if path.suffix.lower() not in ((suffix,) if isinstance(suffix, str) else suffix):
        raise DocumentParseError(f"Expected a {label} file", code="unsupported_format")
    return path


@contextmanager
def parser_errors(label: str) -> Iterator[None]:
    try:
        yield
    except DocumentParseError:
        raise
    except Exception as error:
        raise DocumentParseError(f"Could not read {label} file", code="read_failed") from error
