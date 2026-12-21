"""Opt-in multi-workspace server, hosted behind an authenticated HTTPS tunnel.

Run with uvicorn artifact_studio.multiplayer:create_app --factory. The ordinary
local application and its collection are never imported or globally retargeted.
"""

import asyncio
import os
import secrets
import time
from collections.abc import AsyncGenerator
from contextlib import AsyncExitStack, asynccontextmanager
from functools import cache
from pathlib import Path
from typing import Annotated, Literal, cast
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from mcp.server.transport_security import TransportSecuritySettings
from pydantic import Field
from starlette.concurrency import run_in_threadpool

from . import __version__
from .artifact_models import ArtifactTarget
from .artifact_preview import artifact_file_headers, preview_document
from .artifacts import ArtifactStore
from .authentication import AuthProvider, Principal, load_auth_provider
from .deck_presence import DeckPresence, DeckViewer, PresenceInput
from .deployment import DeploymentConfig
from .designs.hosted import reference_routes
from .designs.preview import hosted_slide_thumbnail
from .designs.thumbnails import raster_thumbnail
from .grant_recovery import preview_staged_grants, restore_staged_grants
from .hosted_preview import verified_file_response
from .invitation_landing import CONTINUE_PATH, LANDING_PATH, handoff_response
from .invitation_provisioning import InvitationProvisioning, invitation_destination
from .models import FileInput, StrictModel
from .multiplayer_access import (
    AccessDenied,
    Actor,
    Kind,
    Role,
    Scope,
    Sharing,
    checksum,
    workspace_editor_path,
)
from .multiplayer_chat import Channel, ChatProposal, CollaboratorRequestMode, Conversations
from .multiplayer_http import IMPORT_DISK_RESERVE, MultiplayerAuth
from .multiplayer_tools import MultiplayerTools
from .offline_delivery import (
    OfflineCommentInput,
    OfflineDelivery,
    OfflineEditInput,
    OfflineReceiptInput,
    OfflineSnapshotInput,
)
from .offline_identity import cache_scope
from .preview_session import (
    preview_cookie,
    preview_handle,
    preview_response,
    resource_proof,
    session_proof,
)
from .project_sync import (
    ProjectGitHubSync,
    ProjectSyncResolution,
    ProjectSyncSettings,
    ProjectSyncView,
)
from .renderer_health import RendererBusy
from .review import ReviewHookInput
from .storage import ConflictError, Store
from .structure_proposals import StructureDecision, StructureProposals
from .tool_server import ToolServer
from .visuals import ScopedDeckEmbedder

# The separator is outside the ordinary ticket alphabet.
HISTORY_PREVIEW_PREFIX = "history~"

PROJECT = Path(__file__).resolve().parents[1]


class ScopeInput(StrictModel):
    kind: Kind = "workspace"
    resource: str = Field(default="", max_length=200)


class InviteInput(ScopeInput):
    email: str = Field(max_length=254)
    role: Literal["view", "comment", "edit"] = "edit"
    no_expiry: bool = False


class RoleChange(ScopeInput):
    """Apply a direct role change only to the permission the owner reviewed."""

    expected: Role
    role: Role


class ProvisioningRetry(StrictModel):
    email: str = Field(max_length=254)


class GrantRecoveryConfirmation(StrictModel):
    """Confirm the exact staged grant preview."""

    preview_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    restore_human_grants: Literal[True]


class AgentInput(ScopeInput):
    name: str = Field(min_length=1, max_length=80)


class PowerPointUpload(StrictModel):
    title: str = Field(min_length=1, max_length=160)
    data_base64: str = Field(max_length=66_666_668)
    request_id: str = Field(min_length=8, max_length=100)


class SharedHistoryInput(StrictModel):
    """Set the history permission for a single agent."""

    enabled: bool


class CollaboratorRequestsInput(StrictModel):
    """Set the collaborator request mode of one presentation connection."""

    mode: CollaboratorRequestMode


class TitleInput(StrictModel):
    title: str = Field(min_length=1, max_length=160)


class AcceptInput(StrictModel):
    token: str = Field(min_length=32, max_length=200)


class ChatInput(StrictModel):
    collaborator_request_generation: int = Field(default=0, ge=0)
    channel: Channel = "shared"
    message: str = Field(max_length=10000)
    request_id: str = Field(min_length=8, max_length=100)
    reply_to: int | None = Field(default=None, strict=True, ge=1, le=2**63 - 1)
    assigned: str = Field(default="", max_length=100)
    released: bool = True
    include_shared_context: bool = False
    target: ArtifactTarget | None = None
    content_hash: str = Field(default="", max_length=64)
    slide_content_hash: str = Field(default="", max_length=64)
    proposal: ChatProposal | None = None
    files: list[FileInput] = Field(default_factory=list, max_length=5)


def actor_of(request: Request) -> Actor:
    return cast(Actor, request.state.actor)


def create_app(
    config: DeploymentConfig | None = None,
    provider: AuthProvider | None = None,
    sharing: Sharing | None = None,
    project_sync: ProjectGitHubSync | None = None,
    invitation_provisioning: InvitationProvisioning | None = None,
) -> FastAPI:
    """Build with explicit dependencies so real HTTP tests never touch a user's collection."""
    config = config or DeploymentConfig.from_env()
    if config.mode != "hosted":
        raise ValueError("Multiplayer requires hosted mode and an authenticated HTTPS tunnel.")
    if sharing is None:
        owner = os.environ.get("ARTIFACT_STUDIO_MULTIPLAYER_OWNER", "")
        if not owner or owner.lower() not in config.member_emails:
            raise ValueError("Set ARTIFACT_STUDIO_MULTIPLAYER_OWNER to a configured member email.")
        collection = Path(
            os.environ.get("ARTIFACT_STUDIO_COLLECTION", Path.home() / "Documents/Artifacts")
        )
        database = Path(
            os.environ.get("ARTIFACT_STUDIO_DATABASE", PROJECT / ".state/review.sqlite3")
        )
        root = Path(
            os.environ.get("ARTIFACT_STUDIO_MULTIPLAYER_STATE", database.parent / "multiplayer")
        )
        if root.resolve().is_relative_to(collection.resolve()):
            raise ValueError("Keep multiplayer credentials outside the artifact collection.")
        sharing = Sharing(
            root,
            Store(collection, database),
            owner,
            personal_workspace_emails=config.personal_workspace_emails,
        )
    hub = sharing
    github_sync = project_sync or ProjectGitHubSync.from_env(hub)
    admission = invitation_provisioning or InvitationProvisioning.from_env(hub, config)
    if admission is not None and admission.sharing is not hub:
        raise ValueError("Invitation provisioner must use this sharing registry.")
    landing_enabled = os.environ.get("ARTIFACT_STUDIO_INVITATION_LANDING") == "1"
    if landing_enabled and admission is None:
        raise ValueError("Invitation landing requires the configured admission provisioner.")
    chat = Conversations(hub)
    presence = DeckPresence(hub)
    structure = StructureProposals(hub)
    mcp = ToolServer[None](
        "Artifact Studio Multiplayer",
        version=__version__,
        instructions=(
            "Start with get_working_context. Your token selects one workspace and access scope. "
            "Only assigned released requests appear in read_feedback. Claim before acting. "
            "Use expected hashes and stable request IDs. Replies stay in the original chat. "
            "For a new deck, follow the first-draft review in its presentation_sizing context."
        ),
    )
    toolset = MultiplayerTools(hub, chat, config.public_url, presence)
    toolset.register(mcp)
    mcp_app = mcp.stateless_app(
        max_request_body_size=2 * 1024 * 1024,
        transport_security=TransportSecuritySettings(
            enable_dns_rebinding_protection=True,
            allowed_hosts=[config.public_url.removeprefix("https://")],
            allowed_origins=[],
        ),
    )

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncGenerator[None]:
        async with mcp.session_manager.run(), github_sync.worker(), AsyncExitStack() as stack:
            if admission is not None:
                await stack.enter_async_context(admission.worker())
            yield

    app = FastAPI(
        title="Artifact Studio Multiplayer",
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    app.state.sharing, app.state.chat = hub, chat
    app.include_router(reference_routes(hub, disk_reserve=IMPORT_DISK_RESERVE))
    app.add_middleware(
        MultiplayerAuth,
        config=config,
        provider=provider or load_auth_provider(config),
        sharing=hub,
        invitation_landing=landing_enabled,
    )

    @app.get(CONTINUE_PATH)
    def continue_invitation(request: Request) -> HTMLResponse:
        if not landing_enabled or request.url.query:
            raise AccessDenied
        return handoff_response("continue")

    @app.exception_handler(AccessDenied)
    async def denied(_: Request, __: AccessDenied) -> JSONResponse:
        return JSONResponse({"detail": "This item is unavailable or your access has changed."}, 404)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(_: Request, error: RequestValidationError) -> JSONResponse:
        """Return field diagnostics without echoing submitted files or secrets."""
        detail = [
            {
                "loc": [str(part)[:100] for part in item["loc"][:8]],
                "type": item["type"],
                "msg": item["msg"][:200],
            }
            for item in error.errors()[:10]
        ]
        return JSONResponse({"detail": detail}, status_code=422)

    @app.exception_handler(ConflictError)
    async def conflict(_: Request, error: ConflictError) -> JSONResponse:
        return JSONResponse({"detail": str(error)}, 409)

    @app.exception_handler(RendererBusy)
    async def renderer_busy(_: Request, __: RendererBusy) -> JSONResponse:
        return JSONResponse(
            {"detail": "The renderer is busy. Try again shortly.", "code": "renderer_saturated"},
            status_code=503,
            headers={"Retry-After": "2", "X-Artifact-Error": "renderer_saturated"},
        )

    @app.exception_handler(ValueError)
    async def invalid(_: Request, __: ValueError) -> JSONResponse:
        return JSONResponse({"detail": "Invalid request. Check the selected item and fields."}, 400)

    @app.exception_handler(FileNotFoundError)
    async def missing(_: Request, __: FileNotFoundError) -> JSONResponse:
        return JSONResponse({"detail": "Item unavailable."}, 404)

    @app.get("/", response_class=HTMLResponse)
    @app.get("/together", response_class=HTMLResponse)
    def index() -> str:
        return (PROJECT / "web/multiplayer.html").read_text()

    @app.get("/web/{name}")
    def static(name: str) -> FileResponse:
        if name not in {
            "multiplayer.js",
            "multiplayer.css",
            "chat-timeline.js",
            "chat-timeline.css",
            "chat-copy.js",
            "native-conversation.js",
        }:
            raise AccessDenied
        return FileResponse(PROJECT / "web" / name)

    @app.get("/api/session")
    @app.get("/api/together/session")
    def session(request: Request) -> dict[str, object]:
        actor = actor_of(request)
        with hub.locked(), hub.connect() as db:
            person = db.execute("SELECT email FROM people WHERE id=?", (actor.person,)).fetchone()
            assert person is not None
            rows = db.execute("SELECT * FROM workspaces ORDER BY title,id").fetchall()
            workspaces: list[dict[str, object]] = []
            for row in rows:
                scope = Scope(cast(str, row["id"]))
                sources = hub.sources(actor, scope)
                grants = db.execute(
                    "SELECT 1 FROM grants WHERE workspace=? AND person=?",
                    (scope.workspace, actor.person),
                ).fetchone()
                if sources or grants:
                    workspaces.append(
                        {
                            "id": scope.workspace,
                            "title": row["title"] if sources else "Shared with me",
                            "owner": row["owner"] == actor.person,
                        }
                    )
            return {
                "person": actor.person,
                "email": person["email"],
                "workspaces": workspaces,
                "can_create": person["email"] == hub.owner_email,
                "mcp_url": config.public_url + "/mcp",
                "editor_available": (
                    person["email"] == hub.owner_email
                    and getattr(request.state, "unified_studio", False)
                ),
                "scoped_editor_available": getattr(request.state, "unified_studio", False),
            }

    @app.post("/api/workspaces")
    def create_workspace(request: Request, body: TitleInput) -> dict[str, str]:
        return {"id": hub.create_workspace(actor_of(request), body.title.strip())}

    def invitation_result(request: Request, scope: Scope) -> dict[str, str]:
        """Build the same safe destination for a first visit and an existing grant."""
        result = {"workspace": scope.workspace, "kind": scope.kind, "resource": scope.resource}
        if admission is not None:
            result["destination"] = invitation_destination(
                scope, unified=bool(getattr(request.state, "unified_studio", False))
            )
        return result

    @app.post("/api/invitations/resolve")
    def resolve_invitation(request: Request, body: AcceptInput) -> dict[str, str]:
        """Return no invitation metadata until the recipient already has access."""
        scope = hub.joined_scope(actor_of(request), body.token)
        return invitation_result(request, scope) if scope else {}

    @app.post("/api/invitations/accept")
    def accept(request: Request, body: AcceptInput) -> dict[str, str]:
        return invitation_result(request, hub.accept(actor_of(request), body.token))

    @app.get("/api/workspaces/{workspace}/invitation-provisioning")
    def provisioning_status(request: Request, workspace: str) -> list[dict[str, object]]:
        if admission is None:
            raise AccessDenied
        return admission.status(actor_of(request), workspace)

    @app.post("/api/workspaces/{workspace}/invitation-provisioning/retry")
    def retry_provisioning(
        request: Request, workspace: str, body: ProvisioningRetry
    ) -> dict[str, bool]:
        if admission is None:
            raise AccessDenied
        admission.retry(actor_of(request), workspace, body.email)
        return {"ok": True}

    @app.get("/api/workspaces/{workspace}/catalog")
    def catalog(request: Request, workspace: str) -> dict[str, object]:
        actor = actor_of(request)
        with hub.locked(), hub.connect() as db:
            store = hub.store(workspace)
            projects = ArtifactStore(store).list_projects()
            visible_projects = {
                item.id: item
                for item in projects
                if hub.level(actor, Scope(workspace, "project", item.id))
            }
            items = [
                item
                for item in ArtifactStore(store).list_artifacts()
                if hub.level(actor, Scope(workspace, "artifact", item.id))
            ]
            if not (items or visible_projects or hub.level(actor, Scope(workspace))):
                raise AccessDenied
            grants = db.execute(
                "SELECT kind,resource FROM grants WHERE workspace=?", (workspace,)
            ).fetchall()

            def badge(scope: Scope) -> str:
                ancestors = hub.ancestors(scope)
                if any((row["kind"], row["resource"]) in ancestors for row in grants):
                    return "Shared"
                if scope.kind == "workspace" and grants:
                    return "Contains shared items"
                if scope.kind == "project" and any(
                    row["kind"] == "artifact"
                    and ("project", scope.resource)
                    in hub.ancestors(Scope(workspace, "artifact", cast(str, row["resource"])))
                    for row in grants
                ):
                    return "Contains shared items"
                return "Private"

            return {
                "owner": hub.owner(actor, workspace),
                "can_create_project": hub.level(actor, Scope(workspace)) >= 3,
                "sharing": badge(Scope(workspace)),
                "projects": [
                    {
                        "id": item.id,
                        "title": item.title,
                        "sharing": badge(Scope(workspace, "project", item.id)),
                    }
                    for item in visible_projects.values()
                ],
                "artifacts": [
                    {
                        "id": item.id,
                        "title": item.title,
                        "kind": item.kind,
                        "project_id": item.project_id
                        if item.project_id in visible_projects
                        else "",
                        "content_hash": item.content_hash,
                        "sharing": badge(Scope(workspace, "artifact", item.id)),
                    }
                    for item in items
                ],
            }

    @app.get("/api/workspaces/{workspace}/github-sync-projects")
    def project_sync_projects(request: Request, workspace: str) -> list[str]:
        """Advertise configured sync only to the workspace owner."""
        return github_sync.projects(actor_of(request), workspace)

    @app.get("/api/workspaces/{workspace}/projects/{project}/github-sync")
    def project_sync_status(request: Request, workspace: str, project: str) -> ProjectSyncView:
        """Show the owning human the current project sync checkpoint."""
        return github_sync.status(actor_of(request), Scope(workspace, "project", project))

    @app.put("/api/workspaces/{workspace}/projects/{project}/github-sync")
    def configure_project_sync(
        request: Request, workspace: str, project: str, body: ProjectSyncSettings
    ) -> ProjectSyncView:
        """Enable or pause the operator-approved project destination."""
        return github_sync.configure(
            actor_of(request), Scope(workspace, "project", project), body.enabled
        )

    @app.post("/api/workspaces/{workspace}/projects/{project}/github-sync/check")
    def run_project_sync(request: Request, workspace: str, project: str) -> ProjectSyncView:
        """Check and synchronize an explicitly configured project on demand."""
        return github_sync.run(actor_of(request), Scope(workspace, "project", project))

    @app.post("/api/workspaces/{workspace}/projects/{project}/github-sync/{artifact}/resolve")
    def resolve_project_sync(
        request: Request, workspace: str, project: str, artifact: str, body: ProjectSyncResolution
    ) -> ProjectSyncView:
        """Apply a conflict choice only if the current comparison still matches it."""
        return github_sync.run(
            actor_of(request), Scope(workspace, "project", project), artifact, body
        )

    @app.post("/api/workspaces/{workspace}/projects")
    def create_project(request: Request, workspace: str, body: TitleInput) -> dict[str, str]:
        with hub.guard(actor_of(request), Scope(workspace), "edit") as store:
            item = ArtifactStore(store).create_project(body.title.strip())
            return {"id": item.id, "title": item.title}

    @app.get("/api/workspaces/{workspace}/access")
    def access(
        request: Request, workspace: str, kind: Kind = "workspace", resource: str = ""
    ) -> dict[str, object]:
        return hub.access(actor_of(request), Scope(workspace, kind, resource))

    @app.get("/api/workspaces/{workspace}/grant-recovery")
    def grant_recovery_preview(request: Request, workspace: str) -> dict[str, object]:
        """Show the active workspace owner's fixed, staged human grant recovery."""
        staged, preview_hash = preview_staged_grants(hub, actor_of(request), workspace, config)
        return {
            "archive_sha256": staged.archive_sha256,
            "preview_hash": preview_hash,
            "owner": staged.snapshot.owner_email,
            "issuer": staged.snapshot.issuer,
            "audience": staged.snapshot.audience,
            "grants": [grant.model_dump() for grant in staged.snapshot.grants],
        }

    @app.post("/api/workspaces/{workspace}/grant-recovery")
    def grant_recovery_apply(
        request: Request, workspace: str, body: GrantRecoveryConfirmation
    ) -> dict[str, int]:
        """Apply only a fresh, explicitly approved owner preview."""
        count = restore_staged_grants(hub, actor_of(request), workspace, config, body.preview_hash)
        return {"restored": count}

    @app.post("/api/workspaces/{workspace}/invitations")
    def invite(request: Request, workspace: str, body: InviteInput) -> dict[str, str]:
        invitation = hub.invite(
            actor_of(request),
            Scope(workspace, body.kind, body.resource),
            body.email,
            body.role,
            no_expiry=body.no_expiry,
        )
        path = (
            LANDING_PATH
            if landing_enabled
            else (
                workspace_editor_path(workspace)
                if getattr(request.state, "unified_studio", False)
                else "/"
            )
        )
        # Fragment keeps the secret out of HTTP access logs and Referer headers.
        return {
            "id": invitation["id"],
            "url": config.public_url + path + "#invite=" + invitation["token"],
        }

    @app.post("/api/workspaces/{workspace}/access/{identifier}/role")
    def change_role(
        request: Request, workspace: str, identifier: str, body: RoleChange
    ) -> dict[str, bool]:
        """Allow the workspace owner to revise an existing grant in place."""
        hub.change_role(
            actor_of(request),
            Scope(workspace, body.kind, body.resource),
            identifier,
            body.expected,
            body.role,
        )
        return {"ok": True}

    @app.post("/api/workspaces/{workspace}/access/{identifier}/revoke")
    def revoke(
        request: Request, workspace: str, identifier: str, body: ScopeInput
    ) -> dict[str, bool]:
        hub.revoke(actor_of(request), Scope(workspace, body.kind, body.resource), identifier)
        return {"ok": True}

    @app.post("/api/agent/projects/{project_id}/powerpoint")
    def agent_import_powerpoint(
        request: Request, project_id: str, body: PowerPointUpload
    ) -> dict[str, object]:
        """Import a staged PowerPoint for a project-scoped agent."""
        from .agent_io import deck_receipt
        from .powerpoint import import_powerpoint
        from .version_authors import revision_author

        actor = actor_of(request)
        record = hub.agent_record(actor)
        scope = Scope(str(record["workspace"]), "project", project_id)
        with (
            hub.guard(actor, scope, "edit") as store,
            revision_author(str(record["name"]) + " · agent"),
        ):
            return deck_receipt(
                import_powerpoint(
                    store,
                    project_id,
                    body.title,
                    body.data_base64,
                    hub.request_id(actor, body.request_id),
                )
            ).model_dump(mode="json")

    @app.get("/api/agent/decks/{deck_id}/exports/pptx")
    def agent_export_powerpoint(request: Request, deck_id: str) -> Response:
        """Download current presentation bytes with the agent's existing bearer grant."""
        from .powerpoint.agent_export import presentation_project
        from .powerpoint.download import powerpoint_bytes, powerpoint_response

        actor = actor_of(request)
        record = hub.agent_record(actor)
        scope = Scope(str(record["workspace"]), "artifact", deck_id)
        with hub.guard(actor, scope) as store:
            project = presentation_project(store, deck_id)
        data = powerpoint_bytes(store, deck_id)
        with hub.guard(actor, scope):
            if presentation_project(store, deck_id) != project:
                raise AccessDenied
        return powerpoint_response(data, deck_id)

    @app.post("/api/workspaces/{workspace}/agents")
    def connect_agent(request: Request, workspace: str, body: AgentInput) -> dict[str, str]:
        result = hub.connect_agent(
            actor_of(request), Scope(workspace, body.kind, body.resource), body.name
        )
        return {**result, "mcp_url": config.public_url + "/mcp"}

    @app.post("/api/agents/{identifier}/revoke")
    def revoke_agent(request: Request, identifier: str) -> dict[str, bool]:
        hub.revoke_agent(actor_of(request), identifier)
        return {"ok": True}

    @app.get("/api/workspaces/{workspace}/agents")
    def own_agents(request: Request, workspace: str) -> list[dict[str, object]]:
        return hub.own_agents(actor_of(request), workspace)

    @app.get("/api/workspaces/{workspace}/artifacts/{artifact}/agents/{agent}/shared-history")
    def agent_shared_history(
        request: Request, workspace: str, artifact: str, agent: str
    ) -> dict[str, bool]:
        """Read the owner's current presentation history permission for one agent."""
        scope = Scope(workspace, "artifact", artifact)
        return {"enabled": chat.shared_history_access(actor_of(request), scope, agent)}

    @app.post("/api/workspaces/{workspace}/artifacts/{artifact}/agents/{agent}/shared-history")
    def set_agent_shared_history(
        request: Request, workspace: str, artifact: str, agent: str, body: SharedHistoryInput
    ) -> dict[str, bool]:
        """Allow or revoke full Shared history for one connection and presentation."""
        scope = Scope(workspace, "artifact", artifact)
        return {
            "enabled": chat.shared_history_access(actor_of(request), scope, agent, body.enabled)
        }

    @app.get(
        "/api/workspaces/{workspace}/artifacts/{artifact}/agents/{agent}/collaborator-requests"
    )
    def agent_collaborator_requests(
        request: Request, workspace: str, artifact: str, agent: str
    ) -> dict[str, CollaboratorRequestMode]:
        scope = Scope(workspace, "artifact", artifact)
        return {"mode": chat.collaborator_requests(actor_of(request), scope, agent)}

    @app.post(
        "/api/workspaces/{workspace}/artifacts/{artifact}/agents/{agent}/collaborator-requests"
    )
    def set_agent_collaborator_requests(
        request: Request, workspace: str, artifact: str, agent: str, body: CollaboratorRequestsInput
    ) -> dict[str, CollaboratorRequestMode]:
        scope = Scope(workspace, "artifact", artifact)
        return {"mode": chat.collaborator_requests(actor_of(request), scope, agent, body.mode)}

    @app.get("/api/workspaces/{workspace}/artifacts/{artifact}/state")
    def artifact_state(request: Request, workspace: str, artifact: str) -> dict[str, object]:
        actor, scope = actor_of(request), Scope(workspace, "artifact", artifact)
        with hub.guard(actor, scope) as store:
            item = ArtifactStore(store).get_artifact(artifact)
            slides: list[dict[str, str]] = []
            if item.legacy_deck_id:
                slides = [
                    {
                        "id": slide.id,
                        "title": slide.title,
                        "content_hash": item.presentation_versions[slide.id][0],
                    }
                    for slide in store.read(artifact).slides
                    if slide.id in item.presentation_versions
                ]
            with hub.connect() as db:
                draft_counts = {
                    cast(str, row["channel"]): cast(int, row["count"])
                    for row in db.execute(
                        "SELECT channel,COUNT(*) AS count FROM conversations "
                        "WHERE workspace=? AND artifact=? AND person=? AND released=0 "
                        "GROUP BY channel",
                        (workspace, artifact, actor.person),
                    )
                }
            return {
                "id": artifact,
                "title": item.title,
                "content_hash": item.content_hash,
                "revision": item.revision,
                "slides": slides,
                "access": hub.access(actor, scope),
                "agents": chat.agents(actor, scope),
                "draft_counts": draft_counts,
                "contacts": [] if actor.agent else chat.contacts(actor, scope),
                "mentions": [] if actor.agent else chat.mentions(actor, scope),
                "incoming_cursors": {} if actor.agent else chat.incoming_cursors(actor, scope),
            }

    @app.get("/api/workspaces/{workspace}/artifacts/{artifact}/structure-proposals")
    def structure_list(request: Request, workspace: str, artifact: str) -> Response:
        """Return presentation structure and its agent proposals."""
        result, validator = structure.snapshot(
            actor_of(request),
            Scope(workspace, "artifact", artifact),
            request.headers.get("If-None-Match", ""),
        )
        headers = {"ETag": validator} if validator else {}
        if result is None:
            return Response(status_code=304, headers=headers)
        return JSONResponse(result, headers=headers)

    @app.post(
        "/api/workspaces/{workspace}/artifacts/{artifact}/structure-proposals/{proposal_id}/decision"
    )
    def structure_decision(
        request: Request, workspace: str, artifact: str, proposal_id: str, body: StructureDecision
    ) -> dict[str, object]:
        """Deliver a reviewed decision to the proposal's originating agent."""
        return structure.decide(
            actor_of(request), Scope(workspace, "artifact", artifact), proposal_id, body
        )

    @app.post(
        "/api/workspaces/{workspace}/artifacts/{artifact}/presence",
        response_model_exclude_defaults=True,
    )
    def deck_presence(
        request: Request, workspace: str, artifact: str, body: PresenceInput
    ) -> list[DeckViewer]:
        """Refresh one human's slide position and return current viewers of this deck."""
        actor = actor_of(request)
        scope = Scope(workspace, "artifact", artifact)
        with hub.locked():
            viewers = presence.update(actor, scope, body)
            if body.include_work and body.slide_id:
                viewers.extend(chat.slide_work(actor, scope, body.slide_id))
            return viewers

    @app.get("/api/workspaces/{workspace}/artifacts/{artifact}/chat")
    def history(
        request: Request,
        workspace: str,
        artifact: str,
        channel: Channel = "shared",
        before: int = 0,
    ) -> list[dict[str, object]]:
        return chat.history(
            actor_of(request), Scope(workspace, "artifact", artifact), channel, before
        )

    @app.get("/api/workspaces/{workspace}/artifacts/{artifact}/chat/updates")
    def chat_updates(
        request: Request,
        workspace: str,
        artifact: str,
        channel: Channel = "shared",
        after: int = Query(ge=0, le=2**63 - 1),
    ) -> dict[str, bool]:
        """Tell the active editor whether it should fetch updated history."""
        return {
            "changed": chat.has_updates(
                actor_of(request), Scope(workspace, "artifact", artifact), channel, after
            )
        }

    @app.get("/api/workspaces/{workspace}/artifacts/{artifact}/contacts")
    def chat_contacts(request: Request, workspace: str, artifact: str) -> list[dict[str, str]]:
        """Suggest only current collaborators for mentions."""
        return chat.contacts(actor_of(request), Scope(workspace, "artifact", artifact))

    @app.get("/api/workspaces/{workspace}/artifacts/{artifact}/mentions")
    def chat_mentions(request: Request, workspace: str, artifact: str) -> list[dict[str, object]]:
        """Report unread mentions in a currently accessible artifact."""
        return chat.mentions(actor_of(request), Scope(workspace, "artifact", artifact))

    @app.post("/api/workspaces/{workspace}/artifacts/{artifact}/mentions/{event}/read")
    def read_chat_mention(
        request: Request, workspace: str, artifact: str, event: int
    ) -> dict[str, bool]:
        """Acknowledge one mention addressed to the signed-in person."""
        chat.read_mention(actor_of(request), Scope(workspace, "artifact", artifact), event)
        return {"ok": True}

    @cache
    def offline_delivery() -> OfflineDelivery:
        """Initialize offline storage only after checking feature access."""
        return OfflineDelivery(hub)

    def offline_context(request: Request, workspace: str) -> tuple[str, OfflineDelivery]:
        """Open offline storage for a verified human using the enabled feature."""
        principal = getattr(request.state, "authenticated_principal", None)
        namespace = cache_scope(
            config, principal if isinstance(principal, Principal) else None, workspace
        )
        if namespace is None:
            raise AccessDenied
        return namespace, offline_delivery()

    @app.post("/api/workspaces/{workspace}/artifacts/{artifact}/offline-snapshot")
    def offline_snapshot(
        request: Request, workspace: str, artifact: str, body: OfflineSnapshotInput
    ) -> dict[str, object]:
        namespace, delivery = offline_context(request, workspace)
        return {
            "cache_scope": namespace,
            **delivery.issue_snapshot(
                actor_of(request),
                Scope(workspace, "artifact", artifact),
                namespace,
                body.slides,
                receipt_version=body.receipt_version,
            ),
        }

    @app.post("/api/workspaces/{workspace}/artifacts/{artifact}/offline-receipts")
    def offline_receipt(
        request: Request, workspace: str, artifact: str, body: OfflineReceiptInput
    ) -> dict[str, str]:
        namespace, delivery = offline_context(request, workspace)
        receipt = delivery.issue(
            actor_of(request),
            Scope(workspace, "artifact", artifact),
            namespace,
            body.slide_id,
            body.content_hash,
            body.expected_hash,
            body.channel,
        )
        return {"receipt": receipt}

    @app.post("/api/workspaces/{workspace}/artifacts/{artifact}/offline-edits")
    def offline_edit(
        request: Request, workspace: str, artifact: str, body: OfflineEditInput
    ) -> dict[str, object]:
        namespace, delivery = offline_context(request, workspace)
        return delivery.edit(
            actor_of(request),
            Scope(workspace, "artifact", artifact),
            namespace,
            body.receipt,
            body.request_id,
            body.html,
            body.overwrite_expected,
            body.base_html,
        )

    @app.post("/api/workspaces/{workspace}/artifacts/{artifact}/offline-comments")
    def offline_comment(
        request: Request, workspace: str, artifact: str, body: OfflineCommentInput
    ) -> dict[str, object]:
        namespace, delivery = offline_context(request, workspace)
        return delivery.comment(
            actor_of(request),
            Scope(workspace, "artifact", artifact),
            namespace,
            body.receipt,
            body.request_id,
            body.message,
            body.channel,
        )

    @app.post("/api/workspaces/{workspace}/artifacts/{artifact}/chat")
    def post(request: Request, workspace: str, artifact: str, body: ChatInput) -> dict[str, object]:
        return chat.post(
            actor_of(request),
            Scope(workspace, "artifact", artifact),
            body.channel,
            body.message,
            body.request_id,
            body.assigned,
            body.released,
            body.target,
            body.content_hash,
            body.files,
            slide_content_hash=body.slide_content_hash,
            proposal=body.proposal,
            include_shared_context=body.include_shared_context,
            collaborator_request_generation=body.collaborator_request_generation,
            reply_to=body.reply_to,
        )

    @app.get("/api/workspaces/{workspace}/artifacts/{artifact}/chat/{event_id}/files/{index}")
    def chat_file(
        request: Request,
        workspace: str,
        artifact: str,
        event_id: int,
        index: int,
        preview: bool = False,
        full: bool = False,
    ) -> Response:
        """Serve a visible message's original file or a newly encoded raster preview."""
        metadata, data = chat.attachment(
            actor_of(request), Scope(workspace, "artifact", artifact), event_id, index
        )
        headers = {
            "Content-Security-Policy": "sandbox; default-src 'none'",
            "Cross-Origin-Resource-Policy": "same-origin",
        }
        if preview:
            try:
                raster = raster_thumbnail(data, maximum=2048 if full else 640)
            except FileNotFoundError:
                return Response(status_code=204, headers=headers)
            return Response(raster, media_type="image/png", headers=headers)
        filename = quote(metadata["name"], safe="")
        headers["Content-Disposition"] = f"attachment; filename*=UTF-8''{filename}"
        return Response(data, media_type="application/octet-stream", headers=headers)

    @app.post("/api/workspaces/{workspace}/artifacts/{artifact}/release")
    def release(
        request: Request, workspace: str, artifact: str, channel: Channel = "shared"
    ) -> dict[str, bool]:
        chat.release(actor_of(request), Scope(workspace, "artifact", artifact), channel)
        return {"ok": True}

    @app.post("/api/review/hooks")
    async def hook(request: Request, body: ReviewHookInput) -> dict[str, object]:
        actor = actor_of(request)
        deadline = time.monotonic() + 24
        while True:
            result = await run_in_threadpool(chat.hook, actor, body)
            if body.event != "Stop" or not result["listening"] or result["feedback_available"]:
                return result
            if time.monotonic() >= deadline or await request.is_disconnected():
                return result
            await asyncio.sleep(0.3)

    @app.get(
        "/api/workspaces/{workspace}/artifacts/{artifact}/preview", response_class=HTMLResponse
    )
    def preview(
        request: Request,
        workspace: str,
        artifact: str,
        slide_id: str = "",
        history_revision: Annotated[int | None, Query(ge=1, le=2**63 - 1)] = None,
        thumbnail: bool = False,
    ) -> HTMLResponse:
        if request.headers.get("sec-fetch-dest") not in {"iframe", "frame"}:
            raise HTTPException(403, "Open this preview inside the workspace.")
        actor = actor_of(request)
        scope = Scope(workspace, "artifact", artifact)
        with hub.guard(actor, scope) as store:
            service = ArtifactStore(store)
            item = service.get_artifact(artifact)
            if history_revision is not None and (
                item.legacy_deck_id or not hub.owner(actor, workspace)
            ):
                raise AccessDenied
            if item.legacy_deck_id:
                if thumbnail and slide_id:
                    return hosted_slide_thumbnail(store, artifact, slide_id, config.public_url)
                deck = store.read(artifact)
                slide = store.locate(deck, slide_id) if slide_id else deck.slides[0]
                embedder = ScopedDeckEmbedder(store, artifact)
                css = (
                    (PROJECT / "runtime/viewer.css").read_text()
                    + "\n"
                    + embedder.css(embedder.local_path("theme.css").read_text())
                )
                css += (
                    "\nhtml,body{height:100%;margin:0;overflow:hidden;"
                    "background:transparent}.slide{height:100%}"
                )
                content = embedder.markup(slide.interactive_html or slide.html)
                document = (
                    "<!doctype html><html><head><meta charset=utf-8><style>"
                    + css.replace("<", r"\3c ")
                    + "</style></head><body>"
                    + content
                    + "</body></html>"
                )
                policy = (
                    "sandbox allow-scripts; default-src 'none'; "
                    "script-src 'unsafe-inline' 'unsafe-eval'; "
                    "style-src 'unsafe-inline'; img-src data: blob:; "
                    "font-src data:; media-src data: blob:; "
                    "connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; "
                    f"form-action 'none'; frame-ancestors {config.public_url}"
                )
                return HTMLResponse(document, headers={"Content-Security-Policy": policy})
            token = "v2~" + secrets.token_urlsafe(32)
            if history_revision is not None:
                token = HISTORY_PREVIEW_PREFIX + token
            revision = history_revision if history_revision is not None else item.revision
            root = config.preview_url + "/_preview/" + preview_handle(token)
            document = preview_document(service, artifact, config.public_url, revision, root)
            with hub.connect() as db:
                db.execute("DELETE FROM preview_tickets WHERE expires<?", (time.time(),))
                db.execute(
                    "INSERT INTO preview_tickets VALUES (?,?,?,?,?,?)",
                    (
                        checksum(token),
                        actor.person,
                        workspace,
                        artifact,
                        revision,
                        time.time() + 3600,
                    ),
                )
            return preview_response(document, config.public_url, root, token, artifact, revision)

    @app.post("/_preview/{token}/session")
    async def preview_session(token: str, request: Request) -> Response:
        proof = await session_proof(request, token)
        if not proof.removeprefix(HISTORY_PREVIEW_PREFIX).startswith("v2~"):
            raise AccessDenied
        with hub.connect() as db:
            row = db.execute(
                "SELECT expires FROM preview_tickets WHERE token=? AND expires>?",
                (checksum(proof), time.time()),
            ).fetchone()
        if not row:
            raise AccessDenied
        return preview_cookie(proof, max(1, int(row["expires"] - time.time())))

    @app.api_route("/_preview/{token}/{path:path}", methods=["GET", "HEAD"])
    def preview_file(token: str, path: str, request: Request) -> Response:
        proof = resource_proof(request, token)
        if not proof.removeprefix(HISTORY_PREVIEW_PREFIX).startswith("v2~"):
            raise AccessDenied
        with hub.locked(), hub.connect() as db:
            row = db.execute(
                "SELECT * FROM preview_tickets WHERE token=? AND expires>?",
                (checksum(proof), time.time()),
            ).fetchone()
            if not row:
                raise AccessDenied
            actor, scope = (
                Actor(cast(str, row["person"])),
                Scope(cast(str, row["workspace"]), "artifact", cast(str, row["artifact"])),
            )
            hub.require(actor, scope)
            if proof.startswith(HISTORY_PREVIEW_PREFIX) and not hub.owner(actor, scope.workspace):
                raise AccessDenied
            revision = cast(int, row["revision"])
            root = config.preview_url + "/_preview/" + token
            prefix = f"api/artifacts/{scope.resource}/revisions/{revision}/files/"
            headers = artifact_file_headers(scope.resource, revision, config.public_url, root)
            if request.headers.get("sec-fetch-dest", "document") in {"document", "object", "embed"}:
                headers["Content-Disposition"] = "attachment"
            if path in {
                "web/artifact-bridge.js",
                "web/vendor/marked-18.1.2.js",
                "web/marquee.js",
                "web/image-export.js",
            }:
                return FileResponse(PROJECT / path, headers=headers)
            if not path.startswith(prefix):
                raise AccessDenied
            return verified_file_response(
                ArtifactStore(hub.store(scope.workspace)),
                scope.resource,
                revision,
                path[len(prefix) :],
                headers,
                request,
            )

    app.mount("/", mcp_app)
    return app
