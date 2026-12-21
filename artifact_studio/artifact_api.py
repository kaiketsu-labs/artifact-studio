"""Local library and artifact review routes, separate from the legacy slide editor."""

import base64
import binascii
import mimetypes
import tempfile
from collections.abc import Callable
from contextlib import nullcontext
from functools import partial
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Query, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from pydantic import Field

from .artifact_context import artifact_context
from .artifact_models import ArtifactFeedback, ArtifactFeedbackInput, ArtifactView, ProjectView
from .artifact_preview import artifact_file_headers, preview_document, preview_headers
from .artifacts import ArtifactStore, relative_path
from .designs.library import DesignLibrary
from .designs.library_api import design_library_routes
from .feedback_previews import feedback_image_response
from .hub_previews import cover_metadata, render_library_cover, request_cover
from .library_trash import trash_routes
from .models import FeedbackWorkflow, ModeInput, SlideSeenInput, StrictModel
from .multiplayer_access import Sharing
from .navigation import Navigation, NavigationSnapshot, NavigationVisit
from .preview_session import preview_handle, preview_response
from .project_tree import ProjectTree, TreeChange, TreeView
from .review import Reviews
from .storage import Store


class ProjectInput(StrictModel):
    """A project name and optional shared brief."""

    title: str = Field(min_length=1, max_length=300)
    context: str = Field(default="", max_length=50_000)


class ProjectAssignment(StrictModel):
    """An explicit change to a related artifact's project membership."""

    project_id: str
    access_hash: str = Field(default="", pattern=r"^(?:[a-f0-9]{64})?$")


def project_move_confirmation(
    sharing: Sharing, workspace: str, artifact: ArtifactView, body: ProjectAssignment
) -> JSONResponse | None:
    """Require confirmation before a project move can affect inherited access."""
    required = sharing.project_move_confirmation(
        workspace, artifact.id, artifact.project_id, body.project_id, body.access_hash
    )
    if required is None:
        return None
    changes: list[str] = []
    if required.destination_shared:
        changes.append(
            "People and agents with access through the destination project may gain access."
        )
    if required.source_shared:
        changes.append("People and agents with access through the current project may lose access.")
    return JSONResponse(
        {
            "detail": " ".join(changes) or "Project access changed. Confirm the move again.",
            "code": "project-access-changed",
            "access_hash": required.access_hash,
        },
        status_code=409,
    )


class UploadFile(StrictModel):
    """A browser-selected file retaining its relative bundle path."""

    name: str = Field(min_length=1, max_length=1000)
    data_base64: str = Field(max_length=70_000_000)


class ArtifactImport(StrictModel):
    """An arbitrary owned bundle with a viewer-selecting entrypoint."""

    project_id: str
    title: str = Field(min_length=1, max_length=300)
    files: list[UploadFile] = Field(min_length=1, max_length=1000)
    entrypoint: str = ""
    kind: str = "auto"
    context: str = Field(default="", max_length=50_000)


class ArtifactApproval(SlideSeenInput):
    """Approval is granted only through the human-facing review endpoint."""

    approved: bool = True


def import_upload(
    artifacts: ArtifactStore, body: ArtifactImport, *, staging_root: Path | None = None
) -> ArtifactView:
    """Validate all uploaded paths and bytes before registering a durable owned copy."""
    if (
        len(body.files) == 1
        and body.files[0].name.lower().endswith(".pptx")
        and body.kind == "auto"
    ):
        from .powerpoint import import_powerpoint

        file = body.files[0]
        _ = relative_path(file.name)
        deck = import_powerpoint(artifacts.store, body.project_id, body.title, file.data_base64)
        return artifacts.get_artifact(deck.id)
    paths: set[str] = set()
    total = 0
    with tempfile.TemporaryDirectory(prefix="artifact-import-", dir=staging_root) as temporary:
        folder = Path(temporary)
        for file in body.files:
            name = relative_path(file.name)
            if name in paths or name in {"", "."}:
                raise ValueError("Bundle files must have unique nonempty paths.")
            paths.add(name)
            try:
                data = base64.b64decode(file.data_base64, validate=True)
            except (ValueError, binascii.Error) as error:
                raise ValueError("Invalid file encoding.") from error
            total += len(data)
            if total > 100 * 1024 * 1024:
                raise ValueError("Import at most 100 MB at once.")
            target = folder / name
            target.parent.mkdir(parents=True, exist_ok=True)
            _ = target.write_bytes(data)
        entrypoint = body.entrypoint or next(
            (name for name in ("index.html", "README.md") if name in paths), body.files[0].name
        )
        return artifacts.register_artifact(
            body.project_id,
            body.title,
            str(folder),
            entrypoint,
            kind=body.kind,
            context=body.context,
        )


def artifact_routes(get_store: Callable[[], Store]) -> APIRouter:
    """Build routes with a late-bound store so isolated workspaces remain testable."""
    router = APIRouter(tags=["Artifact Studio"])

    def artifacts() -> ArtifactStore:
        """Use the currently configured collection and durable review database."""
        return ArtifactStore(get_store())

    @router.get("/api/navigation")
    def quick_access() -> NavigationSnapshot:
        """Share recent projects and verified live connections with web and native menus."""
        return Navigation(get_store()).snapshot()

    @router.post("/api/navigation/visit")
    def visit_project(body: NavigationVisit) -> NavigationSnapshot:
        """Remember an explicit human navigation without changing presentation or review state."""
        return Navigation(get_store()).visit(body)

    @router.get("/api/hub")
    def library() -> dict[str, object]:
        """Discover artifacts without loading discussion or binary source bodies."""
        service = artifacts()
        store = get_store()
        default_design = store.default_design_id()
        presentations = service.presentation_summaries()
        projects = service.list_projects(presentations=presentations)
        return {
            "projects": [item.model_dump(exclude={"context"}) for item in projects],
            "project_tree": ProjectTree(store).view([item.id for item in projects]).model_dump(),
            "artifacts": [
                {
                    **item.model_dump(exclude={"files", "context", "original_source_path"}),
                    **cover_metadata(store, item),
                }
                for item in service.list_artifacts(presentations=presentations)
            ],
            "designs": [
                {**design.model_dump(), "is_default": design.id == default_design}
                for design in DesignLibrary(store).list()
            ],
        }

    @router.post("/api/hub/projects")
    def new_project(body: ProjectInput) -> ProjectView:
        """Create a project with an optional brief and no forced design pack."""
        return artifacts().create_project(body.title, body.context)

    @router.post("/api/hub/project-tree")
    def change_project_tree(body: TreeChange) -> TreeView:
        """Organize projects and nested folders without changing artifact membership."""
        return ProjectTree(get_store()).change(body)

    router.include_router(trash_routes(lambda _: nullcontext(get_store())))
    router.include_router(design_library_routes(lambda _: nullcontext(get_store())))

    @router.get("/api/hub/context")
    def context(artifact_id: str = "", project_id: str = "") -> dict[str, object]:
        """Show guidance availability and the last recorded agent delivery separately."""
        return artifact_context(get_store(), artifact_id=artifact_id, project_id=project_id)

    @router.post("/api/artifacts/import")
    def import_artifact(body: ArtifactImport) -> ArtifactView:
        """Store arbitrary supplied files without executing a build or installation."""
        return import_upload(artifacts(), body)

    @router.get("/api/artifacts/{artifact_id}")
    def artifact(artifact_id: str) -> dict[str, object]:
        """Include human-visible pending discussion only in the local review workspace."""
        service = artifacts()
        view = service.get_artifact(artifact_id)
        workflow = service.workflow(artifact_id)
        return {
            **view.model_dump(),
            "feedback": service.feedback_for(view, include_pending=True),
            "mode": workflow.mode,
            "workflow": workflow,
            "delivery": {"live_available": workflow.review_connected},
        }

    @router.post("/api/artifacts/{artifact_id}/project", response_model=ArtifactView)
    def assign_project(
        request: Request, artifact_id: str, body: ProjectAssignment
    ) -> ArtifactView | JSONResponse:
        """Group related work without relocating canonical source files."""
        service = artifacts()
        sharing = getattr(request.state, "collaboration_sharing", None)
        if isinstance(sharing, Sharing):
            # HostedAuth already holds the collaboration file lock for this request.
            current = service.get_artifact(artifact_id)
            if confirmation := project_move_confirmation(sharing, "default", current, body):
                return confirmation
        return service.set_artifact_project(artifact_id, body.project_id)

    @router.get("/api/artifacts/{artifact_id}/workflow")
    def artifact_workflow(artifact_id: str) -> FeedbackWorkflow:
        """Poll the current review lease without re-reading the artifact bundle."""
        return artifacts().workflow(artifact_id)

    @router.post("/api/artifacts/{artifact_id}/review/disconnect")
    def end_review(artifact_id: str) -> FeedbackWorkflow:
        """End this artifact's host-hook review without releasing or discarding comments."""
        service = artifacts()
        _ = service.get_artifact(artifact_id)
        Reviews(get_store()).disconnect(artifact_id)
        return service.workflow(artifact_id)

    @router.post("/api/artifacts/{artifact_id}/feedback")
    def comment(artifact_id: str, body: ArtifactFeedbackInput) -> ArtifactFeedback:
        """Record feedback and all selected elements against the displayed source hash."""
        return artifacts().add_feedback(artifact_id, body, author="user")

    @router.get("/api/artifacts/{artifact_id}/feedback/{event_id}/files/{index}")
    def feedback_file(
        artifact_id: str, event_id: int, index: int, preview: bool = False, full: bool = False
    ) -> Response:
        """Download human-visible attachments separately from executable artifact bundles."""
        path, metadata = artifacts().resolve_feedback_file(
            artifact_id,
            event_id,
            index,
            include_pending=True,
        )
        if preview:
            return feedback_image_response(metadata, path, full=full)
        return FileResponse(
            path,
            filename=metadata.name,
            media_type="application/octet-stream",
            headers={"Content-Security-Policy": "sandbox; default-src 'none'"},
        )

    @router.post("/api/artifacts/{artifact_id}/approve")
    def approve(artifact_id: str, body: ArtifactApproval) -> ArtifactView:
        """Approve only the exact version the human viewed."""
        return artifacts().approve(artifact_id, body.content_hash, body.approved)

    @router.post("/api/artifacts/{artifact_id}/seen")
    def seen(artifact_id: str, body: SlideSeenInput) -> ArtifactView:
        """Clear the orange unread marker only for the opened version."""
        return artifacts().mark_seen(artifact_id, body.content_hash)

    @router.post("/api/artifacts/{artifact_id}/mode")
    def mode(artifact_id: str, body: ModeInput) -> FeedbackWorkflow:
        """Switch feedback release behavior without releasing a withheld batch."""
        return artifacts().set_mode(artifact_id, body.mode)

    @router.post("/api/artifacts/{artifact_id}/release")
    def release(artifact_id: str) -> FeedbackWorkflow:
        """Explicitly release this artifact's pending human feedback."""
        return artifacts().release_batch(artifact_id)

    @router.get("/api/artifacts/{artifact_id}/preview", response_class=HTMLResponse)
    def preview(
        artifact_id: str,
        request: Request,
        revision: Annotated[int | None, Query(ge=1)] = None,
    ) -> HTMLResponse:
        """Run the owned bundle in an opaque-origin frame with version-pinned resources."""
        service = artifacts()
        version = revision or service.get_artifact(artifact_id).revision
        hosted = getattr(request.app.state, "hosted_previews", None)
        origin = hosted.public_url if hosted else str(request.base_url).rstrip("/")
        if hosted:
            proof = hosted.issue(artifact_id, version)
            root = f"{hosted.preview_url}/_preview/{preview_handle(proof)}"
            document = preview_document(service, artifact_id, origin, version, root)
            return preview_response(document, origin, root, proof, artifact_id, version)
        return HTMLResponse(
            preview_document(service, artifact_id, origin, version),
            headers=preview_headers(artifact_id, version, origin),
        )

    def serve_file(
        artifact_id: str,
        path: str,
        origin: str,
        revision: int | None = None,
        resource_root: str | None = None,
    ) -> FileResponse:
        """Serve owned immutable files; sandbox direct HTML/SVG navigation too."""
        service = artifacts()
        revision = revision or service.get_artifact(artifact_id).revision
        target = service.resolve_file(artifact_id, path, revision)
        return FileResponse(
            target,
            filename=target.name if resource_root else None,
            media_type=mimetypes.guess_type(path)[0] or "application/octet-stream",
            headers=artifact_file_headers(artifact_id, revision, origin, resource_root),
        )

    @router.get("/api/artifacts/{artifact_id}/files/{path:path}")
    def file(
        artifact_id: str,
        path: str,
        request: Request,
        revision: Annotated[int | None, Query(ge=1)] = None,
    ) -> FileResponse:
        """Read an owned file at the requested version, or the current source snapshot."""
        hosted = getattr(request.app.state, "hosted_previews", None)
        origin = hosted.public_url if hosted else str(request.base_url).rstrip("/")
        return serve_file(
            artifact_id, path, origin, revision, hosted.preview_url if hosted else None
        )

    @router.get("/api/artifacts/{artifact_id}/revisions/{revision}/files/{path:path}")
    def revision_file(artifact_id: str, revision: int, path: str, request: Request) -> FileResponse:
        """Keep relative dependencies and module imports within one immutable revision."""
        hosted = getattr(request.app.state, "hosted_previews", None)
        origin = hosted.public_url if hosted else str(request.base_url).rstrip("/")
        return serve_file(
            artifact_id, path, origin, revision, hosted.preview_url if hosted else None
        )

    @router.get("/api/hub/previews/{artifact_id}")
    def thumbnail(artifact_id: str, request: Request) -> Response:
        """Serve a saved exact-version cover or queue one bounded background update."""
        store = get_store()
        reply = request_cover(
            store,
            artifact_id,
            request.query_params.get("v", ""),
            partial(render_library_cover, store),
        )
        if reply.path is not None:
            request.state.cache_cover = True
            return FileResponse(reply.path, media_type="image/png")
        return JSONResponse(
            {"code": reply.code, "message": reply.message},
            status_code=reply.status,
            headers={"Retry-After": str(reply.retry_after), "Cache-Control": "no-store"},
        )

    return router
