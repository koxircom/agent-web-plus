"""Read-only descendant admission for native delete. Never edits native files.

This is bridge preflight, not a substitute for native writer/reference locks.
Membership must be unchanged at the final check; unknown/truncated data is denied.
"""
import uuid
from pathlib import Path


def descendant_ids(store, root_id):
    if store is None or not callable(getattr(store, "deletion_descendants", None)):
        raise ValueError("Cannot verify deletion descendants; nothing deleted")
    result = store.deletion_descendants(root_id)
    if not isinstance(result, dict) or result.get("limited") is not False:
        raise ValueError("Deletion descendant list is incomplete; nothing deleted")
    rows = result.get("agents")
    if not isinstance(rows, list):
        raise ValueError("Deletion descendant list is invalid; nothing deleted")
    ids = set()
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("id"), str):
            raise ValueError("Invalid deletion descendant identity")
        identifier = row["id"]
        if str(uuid.UUID(identifier)) != identifier or identifier == root_id or identifier in ids:
            raise ValueError("Invalid or duplicate deletion descendant identity")
        ids.add(identifier)
    return tuple(sorted(ids))


def preflight_descendants(store, root_id, request, authorize, check_local):
    before = descendant_ids(store, root_id)
    for identifier in before:
        metadata = store.deletion_metadata(root_id, identifier)
        if not isinstance(metadata, dict):
            raise ValueError("Cannot verify descendant metadata")
        authorize(metadata)
        check_local(identifier)
        thread = request("thread/read", {"threadId": identifier, "includeTurns": False}).get("thread")
        if not isinstance(thread, dict) or thread.get("id") != identifier:
            raise ValueError("Descendant identity changed; nothing deleted")
        if not metadata.get("cwd") or not thread.get("cwd"):
            raise ValueError("Cannot verify descendant directory")
        if Path(thread["cwd"]).resolve() != Path(metadata["cwd"]).resolve():
            raise PermissionError("Descendant directory changed; nothing deleted")
        authorize(thread)
        status = thread.get("status")
        status = status.get("type") if isinstance(status, dict) else status
        if status not in ("idle", "notLoaded"):
            raise ValueError("Descendant is active or status unknown; nothing deleted")
        queued = request("thread/queue/list", {"threadId": identifier, "limit": 1})
        if not isinstance(queued, dict) or not isinstance(queued.get("data"), list):
            raise ValueError("Cannot verify descendant queue")
        if queued["data"] or queued.get("nextCursor") is not None:
            raise ValueError("Descendant has pending messages; nothing deleted")
    if descendant_ids(store, root_id) != before:
        raise ValueError("Deletion descendants changed; refresh before deleting")
    # Recheck local queues after native RPC waits. This never retries a mutation.
    for identifier in before:
        check_local(identifier)
    return before
