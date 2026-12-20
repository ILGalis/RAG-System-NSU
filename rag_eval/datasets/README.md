# Study guide evaluation

The dataset contains 30 Russian questions, including 25 answerable cases and
five out-of-scope cases. Each answerable case has a reference passage with
half-open character offsets into the project parser's output. The JSON includes
SHA-256 fingerprints of both the original DOCX and parsed text.

Place the matching DOCX in storage/eval/методичка_рец.docx. The current runtime
uses original Qwen/Qwen3-Embedding-4B weights with dependencies from
requirements-embeddings.txt. Historical results used the older MLX index.

Answer validation uses the [DeepSeek API](https://api-docs.deepseek.com/)
directly with the `deepseek-flash` model, JSON output and thinking disabled.
Export `DEEPSEEK_API_KEY` in the shell that runs the evaluation.
Keep the key out of version control and leave its value blank in `.env.example`.

Run source and answer validation:

```sh
.venv/bin/python -m rag_eval.answers --source storage/eval/методичка_рец.docx --dataset rag_eval/datasets/week7_study_guide.json > storage/eval/answer-sources-original.jsonl
```

The command builds a fresh in-memory index and makes up to 30 billable
generation calls. It saves each question, reference answer and evidence,
validated result or error as one JSON line. A real quote establishes provenance;
human review must additionally check whether it supports the generated claims.

Use --case followed by an ID to select a question. Repeat the option for
several questions. Local reports and the original DOCX stay in ignored storage/.
The source response can be serialized through RAGAnswer.to_dict(), including
the point_id/chunk_id aliases and available exact quote offsets.

Retrieval and reranking comparison commands and measured historical results
are documented in the project Wiki [Testing & Evaluation](https://github.com/ILGalis/RAG-System-NSU/wiki/Testing-&-Evaluation).
Some formulas are absent from DOCX text extraction. The reference passages
cover the indexed text, and relevance labels may not include every equivalent
passage in the guide.
