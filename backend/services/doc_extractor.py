"""
Document text extraction utilities for PDF, TXT, and ZIP uploads.
"""

import io
import zipfile
from pathlib import Path
from typing import Tuple

SUPPORTED_EXTENSIONS = {".pdf", ".txt", ".md", ".zip"}


def extract_text_from_pdf(data: bytes) -> str:
    """Extract plain text from PDF bytes using PyMuPDF (fitz)."""
    try:
        import fitz  # PyMuPDF
    except ImportError as exc:
        raise RuntimeError(
            "PDF parsing requires PyMuPDF. Install it with: pip install pymupdf"
        ) from exc

    text_parts = []
    with fitz.open(stream=data, filetype="pdf") as doc:
        for page in doc:
            page_text = page.get_text("text")
            if page_text:
                text_parts.append(page_text)
    return "\n\n".join(text_parts).strip()


def extract_text_from_upload(filename: str, data: bytes) -> Tuple[str, str]:
    """
    Extract text from an uploaded PDF, TXT/MD, or ZIP file.
    Returns (extracted_text, source_summary).
    """
    ext = Path(filename or "").suffix.lower()
    if ext not in SUPPORTED_EXTENSIONS:
        raise ValueError(
            f"Unsupported file type '{ext or 'unknown'}'. "
            f"Allowed types: {', '.join(sorted(SUPPORTED_EXTENSIONS))}"
        )

    if ext == ".pdf":
        text = extract_text_from_pdf(data)
        return text, f"PDF ({filename})"

    if ext in {".txt", ".md"}:
        text = data.decode("utf-8", errors="replace").strip()
        return text, f"Text ({filename})"

    # ZIP archive: concatenate supported files inside
    parts = []
    extracted_files = []
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            inner_ext = Path(info.filename).suffix.lower()
            if inner_ext not in {".pdf", ".txt", ".md"}:
                continue
            inner_bytes = zf.read(info.filename)
            if inner_ext == ".pdf":
                inner_text = extract_text_from_pdf(inner_bytes)
            else:
                inner_text = inner_bytes.decode("utf-8", errors="replace").strip()
            if inner_text:
                parts.append(f"--- {info.filename} ---\n{inner_text}")
                extracted_files.append(info.filename)

    if not parts:
        raise ValueError("ZIP archive contains no readable .pdf, .txt, or .md files.")

    return "\n\n".join(parts).strip(), f"ZIP ({len(extracted_files)} file(s))"
