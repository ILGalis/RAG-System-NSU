"""Explicit local command to migrate one authorized space to a new collection."""
import argparse
import json
from dataclasses import asdict

from qdrant_client import QdrantClient

from app.rag.embeddings import QwenEmbeddingBackend
from app.rag.reindex import reindex_space


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True)
    parser.add_argument("--source-collection", required=True)
    parser.add_argument("--target-collection", required=True)
    parser.add_argument("--space-id", required=True)
    args = parser.parse_args()
    client = QdrantClient(url=args.url)
    try:
        result = reindex_space(
            client, QwenEmbeddingBackend(), source_collection=args.source_collection,
            target_collection=args.target_collection, space_id=args.space_id,
        )
        print(json.dumps(asdict(result), ensure_ascii=False, indent=2))
    finally:
        client.close()


if __name__ == "__main__":
    main()
