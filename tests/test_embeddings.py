import sys
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from app.rag.chunking import DocumentChunk
from app.rag.embeddings import (
    EmbeddingConfig,
    EmbeddingError,
    QwenEmbeddingBackend,
    embed_chunks,
)


@pytest.fixture
def runtime(monkeypatch):
    def encode(texts, **kwargs):
        vectors = [[0.0] * 2560 for _ in texts]
        for text, vector in zip(texts, vectors):
            vector[0 if text == "first" else 1] = 1.0
        return SimpleNamespace(tolist=lambda: vectors)

    model = SimpleNamespace(encode=Mock(side_effect=encode))
    module = SimpleNamespace(
        SentenceTransformer=Mock(return_value=model),
        model=model,
    )
    torch = SimpleNamespace(
        cuda=SimpleNamespace(is_available=lambda: False),
        backends=SimpleNamespace(mps=SimpleNamespace(is_available=lambda: False)),
        float32="float32", float16="float16",
    )
    monkeypatch.setitem(sys.modules, "torch", torch)
    monkeypatch.setitem(sys.modules, "sentence_transformers", module)
    return module


def test_single_text_and_model_reuse(runtime):
    backend = QwenEmbeddingBackend()
    vector = backend.embed_text("first")
    assert len(vector) == 2560
    assert vector[0] == 1.0
    assert backend.embed_text("second")[1] == 1.0
    runtime.SentenceTransformer.assert_called_once_with(
        EmbeddingConfig().model_name, device="cpu",
        model_kwargs={"torch_dtype": "float32", "attn_implementation": "sdpa"},
        processor_kwargs={"padding_side": "left"},
    )
    assert runtime.model.encode.call_args.kwargs["prompt_name"] == "query"


def test_batch_order_and_bounded_inference(runtime):
    backend = QwenEmbeddingBackend(EmbeddingConfig(batch_size=2))
    vectors = backend.embed(["second", "first", "second"])
    assert [vector[:2] for vector in vectors] == [[0, 1], [1, 0], [0, 1]]
    assert [call.args[0] for call in runtime.model.encode.call_args_list] == [
        ["second", "first"], ["second"],
    ]
    runtime.SentenceTransformer.assert_called_once()


def test_empty_batch_does_not_load_model(runtime):
    assert QwenEmbeddingBackend().embed([]) == []
    runtime.SentenceTransformer.assert_not_called()


@pytest.mark.parametrize("texts, error", [
    ("first", TypeError), (None, TypeError), ([1], TypeError),
    ([""], ValueError), (["first", "  "], ValueError),
])
def test_invalid_input_before_loading(runtime, texts, error):
    with pytest.raises(error):
        QwenEmbeddingBackend().embed(texts)
    runtime.SentenceTransformer.assert_not_called()


@pytest.mark.parametrize("field, value", [
    ("batch_size", 0), ("max_length", -1), ("dimension", True),
    ("model_name", ""),
])
def test_invalid_configuration(field, value):
    with pytest.raises(ValueError):
        EmbeddingConfig(**{field: value})


def test_loading_failure_can_be_retried(runtime):
    failure = ImportError("Runtime unavailable")
    runtime.SentenceTransformer.side_effect = failure
    backend = QwenEmbeddingBackend()
    with pytest.raises(EmbeddingError, match="Could not load") as caught:
        backend.embed_text("first")
    assert caught.value.__cause__ is failure
    runtime.SentenceTransformer.side_effect = None
    assert len(backend.embed_text("first")) == 2560


def test_inference_failure(runtime):
    failure = RuntimeError("Out of memory")
    runtime.model.encode.side_effect = failure
    with pytest.raises(EmbeddingError, match="index 0") as caught:
        QwenEmbeddingBackend().embed_text("first")
    assert caught.value.__cause__ is failure


@pytest.mark.parametrize("rows", [
    [], [[1.0]], [[float("nan")] * 2560], [[float("inf")] * 2560],
    [[0.0] * 2560], [[1.0] * 2560],
])
def test_invalid_model_output(runtime, rows):
    runtime.model.encode.side_effect = None
    runtime.model.encode.return_value = SimpleNamespace(tolist=lambda: rows)
    with pytest.raises(EmbeddingError):
        QwenEmbeddingBackend().embed_text("first")


def test_chunks_keep_metadata_with_replaceable_backend():
    class FakeBackend:
        def embed(self, texts):
            return [[float(index)] for index, _ in enumerate(texts)]

        def embed_text(self, text):
            return self.embed([text])[0]

    chunks = [
        DocumentChunk("first", "course.pdf", 0, page_numbers=[1]),
        DocumentChunk("second", "course.pdf", 1, metadata={"file_type": "pdf"}),
    ]
    result = embed_chunks(chunks, FakeBackend())
    assert [item.vector for item in result] == [[0.0], [1.0]]
    assert all(item.chunk is chunk for item, chunk in zip(result, chunks))
    assert result[0].chunk.page_numbers == [1]
    assert result[1].chunk.metadata == {"file_type": "pdf"}
    assert embed_chunks([], FakeBackend()) == []


def test_chunk_backend_count_mismatch():
    backend = SimpleNamespace(embed=lambda texts: [])
    with pytest.raises(EmbeddingError, match="number"):
        embed_chunks([DocumentChunk("first", "test.txt", 0)], backend)


@pytest.mark.parametrize("chunks", ["text", None, ["text"]])
def test_invalid_chunks(chunks):
    with pytest.raises(TypeError):
        embed_chunks(chunks, SimpleNamespace())


@pytest.mark.parametrize("device,dtype", [("cpu", "float32"), ("cuda", "float16"), ("mps", "float16")])
def test_explicit_device_preserves_original_weights(runtime, device, dtype):
    backend = QwenEmbeddingBackend(EmbeddingConfig(device=device))
    backend.embed(["first"])
    assert runtime.SentenceTransformer.call_args.kwargs["device"] == device
    assert runtime.SentenceTransformer.call_args.kwargs["model_kwargs"]["torch_dtype"] == dtype
    options = runtime.model.encode.call_args.kwargs
    assert options["normalize_embeddings"] is True
    assert options["prompt"] == ""
    assert runtime.model.max_seq_length == 512


def test_backend_compatibility_name_uses_original_model(runtime):
    from app.rag.embeddings import MLXEmbeddingBackend

    assert MLXEmbeddingBackend is QwenEmbeddingBackend
    MLXEmbeddingBackend().embed(["first"])
    assert runtime.SentenceTransformer.call_args.args == ("Qwen/Qwen3-Embedding-4B",)
