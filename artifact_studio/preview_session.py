"""Exchange preview proof in a request body for a resource-scoped browser cookie."""

import asyncio
import hashlib
import hmac
import json
import re
from html.parser import HTMLParser

from fastapi import HTTPException, Request
from fastapi.responses import HTMLResponse, Response
from starlette.datastructures import Headers
from starlette.types import Scope

from .artifact_preview import preview_headers, with_preview_head

COOKIE = "__Secure-StudioPreview"
_SESSION = re.compile(r"/_preview/(?:s\.)?[a-f0-9]{64}/session")
_CORS = {"Access-Control-Allow-Origin": "null", "Access-Control-Allow-Credentials": "true"}


def preview_handle(secret: str) -> str:
    """A public routing label cannot authenticate a resource request."""
    prefix = "s." if "." in secret else ""
    return prefix + hashlib.sha256(secret.encode()).hexdigest()


def preview_request(scope: Scope, headers: Headers) -> bool:
    """Extract only the preview cookie before stripping all browser credentials."""
    path = scope["path"]
    if not path.startswith("/_preview/"):
        return False
    if scope["method"] == "POST":
        if not _SESSION.fullmatch(path) or headers.getlist("origin") != ["null"]:
            return False
        scope.setdefault("state", {})["preview_exchange"] = True
        return True
    if scope["method"] not in {"GET", "HEAD"}:
        return False
    scope.setdefault("state", {})["preview_proof"] = Request(scope).cookies.get(COOKIE, "")
    return True


def resource_proof(request: Request, handle: str) -> str:
    """Bind the host-only cookie to this exact public path."""
    value: str = getattr(request.state, "preview_proof", request.cookies.get(COOKIE, ""))
    if not value or not handle.isascii() or not hmac.compare_digest(preview_handle(value), handle):
        raise HTTPException(404, "Preview resource unavailable")
    return value


async def session_proof(request: Request, handle: str) -> str:
    """Accept only a small text POST from the sandboxed workspace preview."""
    if request.headers.getlist("origin") != ["null"] or request.url.query:
        raise HTTPException(404, "Preview resource unavailable")
    data = bytearray()
    try:
        async with asyncio.timeout(5):
            async for chunk in request.stream():
                if len(data) + len(chunk) > 1024:
                    raise ValueError
                data.extend(chunk)
        value = data.decode("ascii")
        if not re.fullmatch(r"[a-zA-Z0-9_.~-]+", value) or preview_handle(value) != handle:
            raise ValueError
    except TimeoutError, ValueError:
        raise HTTPException(404, "Preview resource unavailable") from None
    return value


def preview_cookie(secret: str, ttl: int) -> Response:
    """Use a separate host-only, partitioned, HTTP-only cookie for each revision."""
    response = Response(status_code=204, headers={**_CORS, "Cache-Control": "no-store"})
    response.set_cookie(
        COOKIE,
        secret,
        max_age=ttl,
        path=f"/_preview/{preview_handle(secret)}/",
        secure=True,
        httponly=True,
        samesite="none",
        partitioned=True,
    )
    return response


class _ModuleTags(HTMLParser):
    """Mark module trees for credentialed CORS without reserializing the source."""

    def __init__(self, source: str) -> None:
        super().__init__(convert_charrefs=False)
        self.offsets = [0]
        self.offsets.extend(match.end() for match in re.finditer("\n", source))
        self.positions: list[int] = []
        self.feed(source)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = dict(attrs)
        if (tag == "script" and str(values.get("type")).lower() == "module") or (
            tag == "link" and str(values.get("rel")).lower() == "modulepreload"
        ):
            line, column = self.getpos()
            self.positions.append(self.offsets[line - 1] + column + 1 + len(tag))


def credentialed_document(source: str, root: str) -> str:
    """Keep author fetch and ES modules working inside an opaque sandbox."""
    chunks: list[str] = []
    previous = 0
    for pos in _ModuleTags(source).positions:
        chunks.extend((source[previous:pos], ' crossorigin="use-credentials"'))
        previous = pos
    chunks.append(source[previous:])
    script = """<script>(() => {
    const root = ROOT, send = window.fetch.bind(window);
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url, ...args) {
        open.call(this, method, url, ...args);
        if (new URL(url, document.baseURI).href.startsWith(root)) this.withCredentials = true;
    };
    window.fetch = (input, options) => {
        const url = new URL(input instanceof Request ? input.url : input, document.baseURI);
        if (!url.href.startsWith(root)) return send(input, options);
        return send(input, {...options, credentials: 'include'});
    };
    })();</script>""".replace("ROOT", json.dumps(root + "/"))
    return with_preview_head("".join(chunks), script)


def preview_response(
    document: str, public_url: str, root: str, secret: str, artifact: str, revision: int
) -> HTMLResponse:
    """Authorize subresources before parsing any authored markup or running scripts."""
    headers = preview_headers(artifact, revision, public_url, root)
    headers["Content-Security-Policy"] = headers["Content-Security-Policy"].replace(
        "connect-src ", f"connect-src {root}/session "
    )
    content = json.dumps(credentialed_document(document, root), ensure_ascii=False).replace(
        "<", r"\u003c"
    )
    return HTMLResponse(
        f"""<!doctype html><meta charset="utf-8"><body><script>
        (async () => {{
            const response = await fetch({json.dumps(root + "/session")}, {{
                method:"POST", credentials:"include", redirect:"error", body:{json.dumps(secret)}
            }});
            if (!response.ok) throw Error();
            document.open();
            document.write({content});
            document.close();
        }})().catch(() => {{
            document.body.textContent = "Preview unavailable. Reload to retry.";
        }});
        </script></body>""",
        headers=headers,
    )
