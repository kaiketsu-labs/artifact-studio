"""Hosted capabilities grant only short-lived revision-scoped preview resources."""

import os
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from artifact_studio.artifact_preview import preview_document, preview_headers
from artifact_studio.artifacts import ArtifactStore
from artifact_studio.hosted_preview import HostedPreviewService, hosted_preview_router
from artifact_studio.preview_session import COOKIE, preview_handle
from artifact_studio.storage import Store


def test_capability_files_verify_only_returned_bytes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = ArtifactStore(Store(tmp_path / "workspace", tmp_path / "state/review.sqlite3"))
    source = tmp_path / "source"
    source.mkdir()
    (source / "tiny.txt").write_bytes(b"ok")
    (source / "large.bin").write_bytes(b"x" * (8 * 1024 * 1024))
    project = store.create_project("Fictional resource budget")
    artifact = store.register_artifact(project.id, "Budget", source, "tiny.txt")
    service = HostedPreviewService(store, "https://studio.example", "https://preview.example")
    proof = service.issue(artifact.id, artifact.revision)
    capability = service.preview_url + "/_preview/" + preview_handle(proof)
    target = store.resolve_file(artifact.id, "tiny.txt", artifact.revision)
    (target.parent / "undeclared.txt").write_text("not in this revision")

    def full_inventory(_path: Path) -> None:
        raise AssertionError("A resource request must not hash sibling assets")

    monkeypatch.setattr("artifact_studio.artifacts.tree_inventory", full_inventory)
    app = FastAPI()
    app.include_router(hosted_preview_router(service))
    client = TestClient(app, base_url="https://preview.example")
    assert (
        client.post(capability + "/session", content=proof, headers={"origin": "null"}).status_code
        == 204
    )
    files = f"{capability}/api/artifacts/{artifact.id}/revisions/1/files"
    for _ in range(8):
        response = client.head(f"{files}/tiny.txt")
        assert response.status_code == 200
        assert response.headers["content-length"] == "2"
        assert response.content == b""
    assert client.get(f"{files}/tiny.txt").content == b"ok"
    partial = client.get(f"{files}/tiny.txt", headers={"range": "bytes=1-1"})
    assert partial.status_code == 206
    assert partial.content == b"k"
    assert partial.headers["content-range"] == "bytes 1-1/2"
    assert client.get(f"{files}/tiny.txt", headers={"range": "bytes=-1"}).content == b"k"
    assert client.get(f"{files}/tiny.txt", headers={"range": "bytes=9-"}).status_code == 416
    assert client.get(f"{files}/tiny.txt", headers={"range": "bytes=-0"}).status_code == 416
    assert client.get(f"{files}/tiny.txt", headers={"range": "bytes=0-0,1-1"}).content == b"ok"
    assert (
        client.get(
            f"{files}/tiny.txt", headers={"range": "bytes=1-1", "if-range": '"old"'}
        ).status_code
        == 200
    )
    assert client.get(f"{files}/undeclared.txt").status_code == 404
    target.write_bytes(b"NO")
    assert client.get(f"{files}/tiny.txt").status_code == 404
    target.unlink()
    target.symlink_to(source / "tiny.txt")
    assert client.get(f"{files}/tiny.txt").status_code == 404
    target.unlink()
    if hasattr(os, "mkfifo"):
        os.mkfifo(target)
        assert client.get(f"{files}/tiny.txt").status_code == 404


def test_hosted_capability_scope_and_expiry(tmp_path: Path) -> None:
    store = ArtifactStore(Store(tmp_path / "workspace", tmp_path / "state" / "review.sqlite3"))
    source = tmp_path / "source"
    source.mkdir()
    (source / "index.html").write_text('<script type="module" src="app.js"></script>')
    (source / "app.js").write_text('import "./other.js"')
    (source / "other.js").write_text("export default 1")
    project = store.create_project("Preview")
    artifact = store.register_artifact(project.id, "Bundle", source, "index.html")
    service = HostedPreviewService(
        store, "https://studio.example", "https://preview.example", ttl=60
    )
    proof = service.issue(artifact.id, artifact.revision)
    root = service.preview_url + "/_preview/" + preview_handle(proof)
    path = urlsplit(root).path
    files = f"{path}/api/artifacts/{artifact.id}/revisions/1/files"
    app = FastAPI()
    app.include_router(hosted_preview_router(service))
    client = TestClient(app, base_url="https://preview.example")
    url = f"{files}/app.js"
    assert proof not in url
    assert client.get(url).status_code == 404
    assert (
        client.get(url, headers={"cookie": f"{COOKIE}={preview_handle(proof)}"}).status_code == 404
    )
    assert (
        client.get(url, headers={"cookie": f"{COOKIE}={service.issue(artifact.id, 1)}"}).status_code
        == 404
    )
    assert client.post(path + "/session", content=proof).status_code == 404
    assert (
        client.post(path + "/session", content="fake", headers={"origin": "null"}).status_code
        == 404
    )
    session = client.post(path + "/session", content=proof, headers={"origin": "null"})
    assert session.status_code == 204
    cookie = session.headers["set-cookie"].lower()
    assert "domain=" not in cookie and "httponly" in cookie and "secure" in cookie
    assert "partitioned" in cookie and "samesite=none" in cookie and f"path={path}/" in cookie
    response = client.get(f"{files}/app.js", headers={"Origin": "null"})
    assert response.status_code == 200
    assert response.text == 'import "./other.js"'
    assert response.headers["access-control-allow-origin"] == "null"
    assert client.head(f"{files}/other.js").status_code == 200
    assert client.get(f"{path}/web/artifact-bridge.js").status_code == 200
    assert client.get(f"{path}/web/index.html").status_code == 404
    assert client.get(f"{path}/api/artifacts/other/revisions/1/files/app.js").status_code == 404
    assert (
        client.get(f"{path}/api/artifacts/{artifact.id}/revisions/2/files/app.js").status_code
        == 404
    )
    assert client.get(f"{files}/%2e%2e/index.html").status_code == 404
    assert client.post(f"{files}/app.js").status_code == 405
    assert client.get(f"{path}x/web/artifact-bridge.js").status_code == 404
    for destination in (None, "document", "object", "embed"):
        response = client.get(
            f"{files}/index.html",
            headers={"sec-fetch-dest": destination} if destination else {},
        )
        assert response.headers["content-disposition"].startswith("attachment;")
    embedded = client.get(f"{files}/index.html", headers={"sec-fetch-dest": "iframe"})
    assert embedded.status_code == 200
    assert "content-disposition" not in embedded.headers
    document = preview_document(store, artifact.id, service.public_url, 1, root)
    assert f"{root}/api/artifacts/{artifact.id}/revisions/1/files/" in document
    assert f"{root}/web/artifact-bridge.js" in document
    assert 'data-artifact-parent-origin="https://studio.example"' in document
    assert (
        "frame-ancestors https://studio.example"
        in preview_headers(artifact.id, 1, service.public_url, root)["Content-Security-Policy"]
    )
    import time
    from unittest.mock import patch

    with patch("artifact_studio.hosted_preview.time.time", return_value=time.time() + 63):
        assert client.get(f"{files}/app.js").status_code == 404
        assert (
            client.post(path + "/session", content=proof, headers={"origin": "null"}).status_code
            == 404
        )


def test_pinned_font_credentials_stay_out_of_css_and_html(tmp_path: Path) -> None:
    """Only embed the font from this revision's own source tree, preserving scripts."""
    from artifact_studio.artifact_preview import preview_fonts

    store = ArtifactStore(Store(tmp_path / "workspace", tmp_path / "state/review.sqlite3"))
    source = tmp_path / "fonts"
    (source / "theme").mkdir(parents=True)
    (source / "font.woff2").write_bytes(b"fictional bytes")
    style = "@font-face{font-family: Fixture;src:url(../font.woff2)}"
    script = f"<script>const text = '{style}';</script>"
    markup = f"<style>{style}</style>{script}"
    (source / "theme/index.html").write_text(markup)
    project = store.create_project("Fictional fonts")
    view = store.register_artifact(project.id, "Fonts", source, "theme/index.html")
    rendered = preview_fonts(markup.encode(), store, view.id, 1, "theme/index.html")
    assert rendered.count(b"data:font/woff2;base64,") == 1
    assert script.encode() in rendered
    sheet = preview_fonts(style.encode(), store, view.id, 1, "theme/main.css")
    assert b"data:font/woff2;base64," in sheet
    missing = style.replace("../font.woff2", "../../other/font.woff2").encode()
    assert preview_fonts(missing, store, view.id, 1, "theme/main.css") != sheet
