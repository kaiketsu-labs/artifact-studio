"""Privacy-preserving request diagnostics for hosted security boundaries."""

import asyncio
import logging
import time
import uuid
from contextvars import ContextVar

from starlette.datastructures import Headers
from starlette.types import ASGIApp, Message, Receive, Scope, Send

logger = logging.getLogger("artifact_studio.hosted.requests")
request_id_context: ContextVar[str | None] = ContextVar("hosted_request_id", default=None)


def route_group(path: str) -> str:
    """Map requests to fixed low-cardinality categories without emitting user input."""
    if path.startswith("/_preview/"):
        return "preview"
    if path == "/mcp" or path.startswith("/mcp/"):
        return "mcp"
    if path == "/api/review/hooks":
        return "hook"
    if path.startswith(("/api/agent/", "/api/agents/")):
        return "agent"
    if path.startswith("/workspaces/"):
        return "shared"
    if path.startswith("/api/"):
        return "api"
    if path.startswith(("/web/", "/runtime/")):
        return "static"
    return "browser"


class RequestDiagnostics:
    def __init__(self, app: ASGIApp, preview_host: str) -> None:
        self.app, self.preview_host = app, preview_host

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        if scope.get("state", {}).get("request_diagnostics_active"):
            await self.app(scope, receive, send)
            return
        scope.setdefault("state", {})["request_diagnostics_active"] = True
        request_id = uuid.uuid4().hex
        context_token = request_id_context.set(request_id)
        start = time.monotonic()
        status: list[int] = [0]
        disconnected = False
        renderer_saturated = False
        cancelled = False
        failed = False
        preview = Headers(scope=scope).get("host", "").lower() == self.preview_host

        async def observed_receive() -> Message:
            nonlocal disconnected
            message = await receive()
            disconnected |= message["type"] == "http.disconnect"
            return message

        async def observed_send(message: Message) -> None:
            nonlocal renderer_saturated
            if message["type"] == "http.response.start":
                status[0] = message["status"]
                renderer_saturated = any(
                    k.lower() == b"x-artifact-error" and v == b"renderer_saturated"
                    for k, v in message.get("headers", [])
                )
                headers = [
                    (k, v) for k, v in message.get("headers", []) if k.lower() != b"x-request-id"
                ]
                headers.append((b"x-request-id", request_id.encode("ascii")))
                message["headers"] = headers
            await send(message)

        try:
            await self.app(scope, observed_receive, observed_send)
        except asyncio.CancelledError:
            cancelled = True
            raise
        except Exception:
            failed = True
            raise
        finally:
            request_id_context.reset(context_token)
            elapsed_ms = round((time.monotonic() - start) * 1000)
            outcome = (
                "client_disconnect"
                if disconnected
                else "cancelled"
                if cancelled
                else "exception"
                if failed
                else "renderer_saturation"
                if renderer_saturated
                else "authorization_failure"
                if status[0] in (401, 403)
                else "preview_capacity"
                if preview and status[0] == 429
                else "origin_timeout"
                if status[0] in (408, 504)
                else "http_error"
                if status[0] >= 400
                else "slow"
                if elapsed_ms >= 5000
                else "ok"
            )
            # Never log paths, query strings, identities, headers, or request bodies.
            logger.log(
                logging.INFO if outcome == "ok" else logging.WARNING,
                "hosted_request id=%s kind=%s outcome=%s status=%d duration_ms=%d%s",
                request_id,
                "preview" if preview else "workspace",
                outcome,
                status[0],
                elapsed_ms,
                f" route={route_group(scope['path'])}"
                if outcome == "authorization_failure"
                else "",
            )
