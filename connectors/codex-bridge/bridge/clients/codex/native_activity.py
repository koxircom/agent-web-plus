"""Read active status from an existing Codex app-server without resuming threads."""

import math
import queue
import threading
import time


_MAX_RPC_WORKERS = 8
_MAX_PER_CALL_WORKERS = 8
_MAX_TOTAL_TIMEOUT = 8.0
_MAX_RPC_TIMEOUT = 5.0
_MAX_PAGE_LIMIT = 100
_MAX_PAGES = 200
_RPC_WORKER_SLOTS = threading.BoundedSemaphore(_MAX_RPC_WORKERS)
_RPC_WORKER_NAME = "codex-native-activity-rpc"
_NO_TAG = object()


def _launch_request(backend, method, params, deadline, completed, tag=_NO_TAG):
    """Start one bounded daemon call; a wedged backend cannot block its caller."""
    remaining = deadline - time.monotonic()
    if remaining <= 0 or not _RPC_WORKER_SLOTS.acquire(blocking=False):
        return False
    timeout = min(remaining, _MAX_RPC_TIMEOUT)

    def run():
        try:
            try:
                response = backend.request(method, params, timeout=timeout)
                completed.put((True, response) if tag is _NO_TAG else (tag, True, response))
            except Exception as error:
                completed.put((False, error) if tag is _NO_TAG else (tag, False, error))
        finally:
            _RPC_WORKER_SLOTS.release()

    worker = threading.Thread(target=run, name=_RPC_WORKER_NAME, daemon=True)
    try:
        worker.start()
    except Exception:
        _RPC_WORKER_SLOTS.release()
        return False
    return True


def _request(backend, method, params, deadline):
    completed = queue.Queue(maxsize=1)
    if not _launch_request(backend, method, params, deadline, completed):
        return False, None
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        return False, None
    try:
        return completed.get(timeout=remaining)
    except queue.Empty:
        return False, None


def _loaded_threads(backend, deadline, page_limit, max_pages):
    loaded, seen_cursors = set(), set()
    cursor = None
    complete = False
    for _ in range(max_pages):
        params = {"limit": page_limit}
        if cursor is not None:
            params["cursor"] = cursor
        ok, page = _request(backend, "thread/loaded/list", params, deadline)
        if not ok or not isinstance(page, dict) or not isinstance(page.get("data"), list):
            break
        data = page["data"]
        if any(not isinstance(thread_id, str) or not thread_id for thread_id in data):
            break
        loaded.update(data)
        next_cursor = page.get("nextCursor")
        if next_cursor is None:
            complete = True
            break
        if not isinstance(next_cursor, str) or not next_cursor or next_cursor in seen_cursors:
            break
        seen_cursors.add(next_cursor)
        cursor = next_cursor
    return loaded, complete


def _activity_status(response, requested_id):
    if not isinstance(response, dict):
        return "unknown"
    thread = response.get("thread")
    if not isinstance(thread, dict) or thread.get("id") != requested_id:
        return "unknown"
    status = thread.get("status")
    status = status.get("type") if isinstance(status, dict) else status
    return status if status in ("active", "idle") else "unknown"


def snapshot_native_activity(
    backend,
    authorized_ids,
    *,
    timeout=3.0,
    max_concurrency=4,
    page_limit=100,
    max_pages=100,
):
    """Return a status per caller-authorized ID using loaded-list/read only.

    Entries start as ``unknown``. Only IDs found in a complete or partial
    loaded-list page are read, and only explicit ``active``/``idle`` replies
    with the exact requested thread ID replace that default. An incomplete
    page walk therefore cannot turn unseen sessions into idle. Each call is
    bounded by one wall-clock deadline; daemon RPC workers share a process-wide
    cap so a timed-out backend cannot accumulate threads across snapshots.
    """
    try:
        ids = list(dict.fromkeys(value for value in authorized_ids if isinstance(value, str)))
        budget = float(timeout)
        workers = int(max_concurrency)
        page_limit = int(page_limit)
        max_pages = int(max_pages)
    except (TypeError, ValueError, OverflowError):
        return {}
    statuses = dict.fromkeys(ids, "unknown")
    if not ids or not math.isfinite(budget) or budget <= 0:
        return statuses
    budget = min(budget, _MAX_TOTAL_TIMEOUT)
    workers = max(1, min(workers, _MAX_PER_CALL_WORKERS))
    page_limit = max(1, min(page_limit, _MAX_PAGE_LIMIT))
    max_pages = max(1, min(max_pages, _MAX_PAGES))
    deadline = time.monotonic() + budget

    loaded, _complete = _loaded_threads(backend, deadline, page_limit, max_pages)
    candidates = [thread_id for thread_id in ids if thread_id in loaded]
    remaining = iter(candidates)
    completed = queue.Queue()
    in_flight = 0

    while time.monotonic() < deadline:
        while in_flight < workers and time.monotonic() < deadline:
            try:
                thread_id = next(remaining)
            except StopIteration:
                break
            if not _launch_request(
                backend,
                "thread/read",
                {"threadId": thread_id, "includeTurns": False},
                deadline,
                completed,
                tag=thread_id,
            ):
                # Global worker saturation is a fail-closed boundary. Do not
                # spin or queue more work after this call's available budget.
                return statuses
            in_flight += 1

        if not in_flight:
            break
        remaining_time = deadline - time.monotonic()
        if remaining_time <= 0:
            break
        try:
            thread_id, ok, response = completed.get(timeout=remaining_time)
        except queue.Empty:
            break
        in_flight -= 1
        if ok:
            statuses[thread_id] = _activity_status(response, thread_id)

    return statuses
