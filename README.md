# RAG-System-NSU

A Retrieval-Augmented Generation (RAG) system for Novosibirsk State University (NSU).

The project aims to help students find information in educational materials and receive AI-generated answers grounded in documents uploaded by instructors. Each course has an isolated RAG space, so answers are based on materials from the appropriate course.

## Roles

- Backend (Participant A): @wits0
- RAG (Participant B): @ILGalis
- Frontend (Participant C): @StK1489

## Team Agreements

Each participant is assigned a weekly GitHub Issue containing the tasks and requirements for their area of responsibility. Every participant commits to completing **all tasks assigned to them for that week**.

- Complete the full scope of the weekly Issue within the corresponding development week.
- Ensure that the implementation satisfies the Issue's requirements and acceptance criteria.
- Communicate blockers, delays, or proposed scope changes to the Team Lead as early as possible.
- Agree on any postponements or changes in scope with the Team Lead **before** treating the weekly assignment as complete.
- Report completed work and outstanding items at the end of the week.

**A weekly assignment is considered complete only after all required tasks have been implemented and verified.** Unfinished tasks must be explicitly reported; they must not be silently deferred to a later week.

## Features

The project is being developed to support:

- User registration and authentication
- Teacher and student roles
- Course-specific RAG spaces and access control
- Educational document upload and management
- Document parsing, chunking, and metadata preservation
- Semantic and hybrid search
- AI-generated answers grounded in course materials
- Source references and supporting quotations

## Technology Stack

| Component | Technology |
| --- | --- |
| Backend | Python 3.12, FastAPI |
| Frontend | HTML, CSS, JavaScript |
| Database | PostgreSQL |
| Vector database | Qdrant |
| Embedding model | Qwen3-Embedding-4B |
| Answer-generation model | DeepSeek V4.1 Flash via OpenRouter |
| OCR | PaddleOCR (planned) |
| Infrastructure | Docker Compose |
| Testing | pytest |
| Linting | Ruff |
| CI | GitHub Actions |

## Architecture

The project consists of three main components.

### Backend

The Backend manages authentication, authorization, user and course data, document storage, RAG spaces, and API endpoints. It connects the frontend to the RAG module.

### RAG Pipeline

**Document processing:**

```text
Documents (PDF / DOCX / TXT and additional formats)
    ↓
Parsing
    ↓
Chunking and source metadata
    ↓
Qwen3-Embedding-4B
    ↓
Qdrant
```

**Question answering (target architecture):**

```text
Student question
    ↓
Query embedding
    ↓
Hybrid retrieval (Dense + BM25)
    ↓
Result fusion and reranking
    ↓
Context construction
    ↓
DeepSeek via OpenRouter
    ↓
Grounded answer + source references
```

The RAG pipeline must respect RAG-space isolation and preserve source references. Some planned capabilities may still be under development.

### Frontend

The frontend provides interfaces for authentication, course management, document uploads, question answering, and viewing source references.

## Development Workflow

- `main` — stable branch.
- `dev` — integration branch.
- `backend-week-N` — Backend feature branch for week `N`.
- `frontend-week-N` — Frontend feature branch for week `N`.

Backend and Frontend participants work in their weekly branches and submit Pull Requests targeting `dev`. The Team Lead reviews these Pull Requests before merging.

The RAG developer / Team Lead commits directly to `dev`.

Weekly Issues follow these naming conventions where applicable:

- `Week N (Backend) — Task Name`
- `Week N (Frontend) — Task Name`
- `Week N (RAG) — Task Name`

## Documentation

Detailed technical documentation is available in the [GitHub Wiki](https://github.com/ILGalis/RAG-System-NSU/wiki), including architecture, document processing, the RAG pipeline, API, database, vector search, authentication, testing, and deployment.

## Project Status

The project is under active development as part of a 34-week plan (October 2026 – May 2027). Current work includes extending document formats, improving retrieval reliability, and preparing integration between RAG and Backend.

## License

A license has not yet been specified.
