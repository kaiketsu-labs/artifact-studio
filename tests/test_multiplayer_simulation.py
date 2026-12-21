"""Two independent MCP peers collaborate on real presentation source over HTTP."""

import json
import shutil
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from typing import cast

import httpx
import pytest
from mcp.types import LATEST_PROTOCOL_VERSION, CallToolResult, TextContent

from artifact_studio.multiplayer_access import Sharing
from artifact_studio.storage import Store
from tests.integration.multiplayer_fixture import MultiplayerApp, running_multiplayer_app
from tests.test_multiplayer_server import accept, grant, human


class Peer:
    def __init__(self, app: MultiplayerApp, token: str) -> None:
        self.client = httpx.Client(
            base_url=app.url,
            timeout=30,
            headers={
                "host": "studio.example.test",
                "authorization": "Bearer " + token,
                "accept": "application/json, text/event-stream",
            },
        )
        self.sequence = 0
        self.rpc(
            "initialize",
            {
                "protocolVersion": LATEST_PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {"name": "simulation", "version": "1"},
            },
        )
        response = self.client.post(
            "/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"}
        )
        assert response.status_code == 202

    def rpc(self, method: str, params: dict[str, object]) -> dict[str, object]:
        self.sequence += 1
        response = self.client.post(
            "/mcp", json={"jsonrpc": "2.0", "id": self.sequence, "method": method, "params": params}
        )
        assert response.status_code == 200, response.text
        result = response.json()
        assert not result.get("error"), result
        return cast(dict[str, object], result["result"])

    def call(self, name: str, **arguments: object) -> CallToolResult:
        return CallToolResult.model_validate(
            self.rpc("tools/call", {"name": name, "arguments": arguments})
        )

    def value(self, name: str, **arguments: object) -> dict[str, object]:
        result = self.call(name, **arguments)
        assert not result.is_error, result
        if result.structured_content is not None:
            return result.structured_content
        text = next(item.text for item in result.content if isinstance(item, TextContent))
        return cast(dict[str, object], json.loads(text))


def test_slide_activity_is_explicit_scoped_and_revocable(tmp_path: Path) -> None:
    """Publish anonymous activity only for current readers of the slide's deck."""
    with (
        running_multiplayer_app(tmp_path / "app", tmp_path / "server.log", unified=True) as app,
        human(app, "owner") as owner,
        human(app, "alice") as alice,
        human(app, "bob") as bob,
    ):
        accept(alice, grant(owner, "alice", app.deck_id, role="view"))
        connections = "/api/workspaces/default/agents"
        request = {"kind": "artifact", "resource": app.deck_id, "name": "Private agent label"}
        editor = owner.post(connections, json=request).json()
        reader = alice.post(connections, json=request).json()
        endpoint = f"/api/workspaces/default/artifacts/{app.deck_id}/presence"
        slide = {"tab": "b" * 32, "slide_id": "cover"}
        marker = {"name": "Agent working", "slide_id": "cover", "agent": True}
        peer = Peer(app, editor["token"])
        reader_peer = Peer(app, reader["token"])
        with closing(peer.client), closing(reader_peer.client):
            args = {"deck_id": app.deck_id, "slide_id": "cover"}
            assert not peer.call("get_slide", **args).is_error
            assert alice.post(endpoint, json=slide).json() == []
            assert reader_peer.call("set_slide_activity", **args, active=True).is_error
            assert peer.call(
                "set_slide_activity", **{**args, "slide_id": "absent"}, active=True
            ).is_error
            assert peer.call(
                "set_slide_activity", **{**args, "deck_id": app.sibling_id}, active=True
            ).is_error
            assert peer.value("set_slide_activity", **args, active=True) == {"expires_in": 90}
            assert alice.post(endpoint, json=slide).json() == [marker]
            assert bob.post(endpoint, json=slide).status_code == 404
            assert peer.value("set_slide_activity", **args, active=False) == {"expires_in": 0}
            assert alice.post(endpoint, json=slide).json() == []
            peer.value("set_slide_activity", **args, active=True)
            assert owner.post(f"/api/agents/{editor['id']}/revoke").is_success
            assert alice.post(endpoint, json=slide).json() == []


def test_shared_history_requires_owner_opt_in_and_preserves_agent_tasks(tmp_path: Path) -> None:
    """Check live permission changes and isolation of private and unreleased messages."""
    with (
        running_multiplayer_app(tmp_path / "app", tmp_path / "server.log", unified=True) as app,
        human(app, "owner") as owner,
        human(app, "alice") as alice,
    ):
        accept(alice, grant(owner, "alice", app.deck_id))
        agents = "/api/workspaces/default/agents"
        body = {"kind": "artifact", "resource": app.deck_id, "name": "Fictional assistant"}
        connection = owner.post(agents, json=body)
        connection.raise_for_status()
        connection_id, token = connection.json()["id"], connection.json()["token"]
        guest_connection = alice.post(agents, json=body)
        guest_connection.raise_for_status()
        base = f"/api/workspaces/default/artifacts/{app.deck_id}"
        setting = f"{base}/agents/{connection_id}/shared-history"
        assert owner.get(setting).json() == {"enabled": False}
        assert alice.post(setting, json={"enabled": True}).status_code == 404
        foreign = f"{base}/agents/{guest_connection.json()['id']}/shared-history"
        assert owner.post(foreign, json={"enabled": True}).status_code == 404
        state = owner.get(base + "/state").json()
        shared = alice.post(
            base + "/chat",
            json={
                "message": "Fictional shared context",
                "request_id": "shared-context",
                "content_hash": state["content_hash"],
                "files": [{"name": "context.txt", "data_base64": "ZmljdGlvbg=="}],
            },
        )
        shared.raise_for_status()
        for identifier, slide_id, released in (
            ("other-slide", "next", True),
            ("withheld", None, False),
        ):
            alice.post(
                base + "/chat",
                json={
                    "message": identifier,
                    "request_id": f"fictional-context-{identifier}",
                    "released": released,
                    "target": {"kind": "slide", "slide_id": slide_id} if slide_id else None,
                },
            ).raise_for_status()
        for channel in ("shared", "private"):
            owner.post(
                base + "/chat",
                json={
                    "message": f"Fictional {channel} request",
                    "channel": channel,
                    "request_id": f"assigned-{channel}",
                    "assigned": connection_id,
                    "include_shared_context": channel == "shared",
                    "content_hash": state["content_hash"],
                },
            ).raise_for_status()
        for channel, released in (("shared", False), ("private", True)):
            alice.post(
                base + "/chat",
                json={
                    "message": f"Hidden {channel}",
                    "channel": channel,
                    "request_id": f"hidden-{channel}",
                    "released": released,
                    "content_hash": state["content_hash"],
                },
            ).raise_for_status()
        with closing((peer := Peer(app, token)).client):
            args = {"artifact_id": app.deck_id}
            guide = peer.value("get_authoring_guide", topic="slide_designs")
            assert "unique HTML id" in cast(str, guide["guide"])
            retained_guide = peer.value(
                "get_authoring_guide", topic="slide_designs", known_hash=guide["guide_hash"]
            )
            assert retained_guide["guide_included"] is False
            assert retained_guide["guide"] == ""
            context = peer.value("get_working_context", **args)
            assert "rules_hash" not in context
            sizing = cast(dict[str, str], context["presentation_sizing"])
            assert sizing["aspect_ratio"] == "16:9"
            assert "100%" in sizing["layout"] and "cqw" in sizing["layout"]
            workflow = peer.value("get_authoring_guide", topic="workflow")
            assert "slide_json" in cast(str, workflow["guide"])
            assert "expected_sections_hash" in cast(str, workflow["guide"])
            for topic in ("workflow", "live_review"):
                initial = peer.value("get_authoring_guide", topic=topic)
                assert initial["guide_included"] is True and initial["guide"]
                retained = peer.value(
                    "get_authoring_guide", topic=topic, known_hash=initial["guide_hash"]
                )
                assert retained["guide_included"] is False and retained["guide"] == ""
                assert retained["guide_hash"] == initial["guide_hash"]
                stale = peer.value("get_authoring_guide", topic=topic, known_hash="stale")
                assert stale["guide_included"] is True and stale["guide"] == initial["guide"]
                metadata = set(initial) - {"guide", "guide_hash", "guide_included"}
                assert metadata
                for key in metadata:
                    assert retained[key] == stale[key] == initial[key]
            attachment = {**args, "event_id": shared.json()["id"], "file_index": 0}

            def history(channel: str) -> list[str]:
                result = peer.call("read_chat", **args, channel=channel)
                assert not result.is_error
                return [
                    cast(str, json.loads(block.text)["message"])
                    for block in result.content
                    if isinstance(block, TextContent)
                ]

            assert history("shared") == ["Fictional shared request"]
            assert peer.call("read_chat_attachment", **attachment).is_error
            events = cast(list[dict[str, object]], peer.value("read_feedback", **args)["events"])
            expected_context = [{"id": shared.json()["id"], "message": "Fictional shared context"}]
            assert {event["channel"] for event in events} == {"shared", "private"}
            assert (
                next(event for event in events if event["channel"] == "shared")["shared_context"]
                == expected_context
            )
            assert "shared_context" not in next(
                event for event in events if event["channel"] == "private"
            )
            assert owner.post(setting, json={"enabled": True}).json() == {"enabled": True}
            assert history("shared") == [
                "Fictional shared context",
                "other-slide",
                "Fictional shared request",
            ]
            assert history("private") == ["Fictional private request"]
            assert peer.value("read_chat_attachment", **attachment)["text"] == "fiction"
            for event in events:
                event_id = event["id"]
                claim = peer.value(
                    "claim_feedback", **args, event_id=event_id, session_id="fictional-peer"
                )
                reply = peer.value(
                    "reply_to_feedback",
                    **args,
                    event_id=event_id,
                    claim=claim["claim"],
                    message="Fictional response",
                    request_id=f"response-{event_id}",
                )
                assert reply["channel"] == event["channel"]
            assert owner.post(setting, json={"enabled": False}).json() == {"enabled": False}
            assert history("shared") == ["Fictional shared request", "Fictional response"]
            assert peer.call("read_chat_attachment", **attachment).is_error


def test_shared_claim_exposes_status_but_private_target_stays_private(tmp_path: Path) -> None:
    """A claim updates only its visible conversation and shared slide presence."""
    with (
        running_multiplayer_app(tmp_path / "app", tmp_path / "server.log", unified=True) as app,
        human(app, "owner") as owner,
        human(app, "alice") as alice,
    ):
        accept(alice, grant(owner, "alice", app.deck_id, role="view"))
        base = f"/api/workspaces/default/artifacts/{app.deck_id}"
        editor = owner.post(
            "/api/workspaces/default/agents",
            json={"kind": "artifact", "resource": app.deck_id, "name": "Private agent"},
        ).json()
        state = owner.get(base + "/state").json()
        with closing((peer := Peer(app, editor["token"])).client):
            presence = {"tab": "b" * 32, "slide_id": "cover", "include_work": True}
            for channel in ("private", "shared"):
                posted = owner.post(
                    base + "/chat",
                    json={
                        "channel": channel,
                        "message": f"Fictional {channel} request",
                        "request_id": f"activity-{channel}-request",
                        "assigned": editor["id"],
                        "content_hash": state["content_hash"],
                        "target": {"kind": "slide", "slide_id": "cover"},
                    },
                )
                posted.raise_for_status()
                event_id = posted.json()["id"]
                claim = peer.value(
                    "claim_feedback",
                    artifact_id=app.deck_id,
                    event_id=event_id,
                    session_id="fictional-session",
                )
                visible = alice.post(base + "/presence", json=presence).json()
                assert bool(visible) == (channel == "shared")
                if channel == "private":
                    assert not alice.get(base + "/chat?channel=shared").json()
                else:
                    assert visible[0]["event_id"] == -event_id
                    assert "claim" not in visible[0]
                    slide = peer.value("get_slide", deck_id=app.deck_id, slide_id="cover")
                    peer.value(
                        "revise_slide",
                        deck_id=app.deck_id,
                        slide_id="cover",
                        expected_hash=slide["expected_hash"],
                        request_id="activity-save",
                        session_id="fictional-session",
                        patch_json=json.dumps({"title": "Updated"}),
                    )
                    saved = alice.post(base + "/presence", json=presence).json()
                    assert saved[0]["done"]
                peer.value(
                    "reply_to_feedback",
                    artifact_id=app.deck_id,
                    event_id=event_id,
                    claim=claim["claim"],
                    message="Fictional response",
                    request_id=f"activity-{channel}-reply",
                )
                after = alice.post(base + "/presence", json=presence).json()
                assert all(item["done"] for item in after)


def test_two_people_two_agents_two_workspaces_and_conflicting_slides(tmp_path: Path) -> None:
    with (
        running_multiplayer_app(tmp_path / "server", tmp_path / "server.log") as app,
        human(app, "owner") as owner,
        human(app, "alice") as alice,
    ):
        accept(alice, grant(owner, "alice", app.deck_id))
        peers: list[Peer] = []
        agent_ids: list[str] = []
        for client, name in ((owner, "Owner agent"), (alice, "Alice agent")):
            response = client.post(
                "/api/workspaces/default/agents",
                json={
                    "kind": "artifact",
                    "resource": app.deck_id,
                    "name": name,
                },
            )
            assert response.status_code == 200
            peers.append(Peer(app, response.json()["token"]))
            agent_ids.append(response.json()["id"])
        first, second = peers
        try:
            outline = first.value("get_presentation_outline", deck_id=app.deck_id)
            slides = cast(list[dict[str, object]], outline["slides"])
            slide_id = cast(str, slides[0]["id"])
            sources = [
                peer.value("get_slide", deck_id=app.deck_id, slide_id=slide_id) for peer in peers
            ]
            assert sources[0]["expected_hash"] == sources[1]["expected_hash"]
            batch = second.value(
                "get_presentation_outline", deck_id=app.deck_id, source_slide_ids=[slide_id]
            )
            parts = cast(dict[str, dict[str, object]], batch["slide_sources"])[slide_id]
            assert parts["html"] == sources[1]["html"]
            assert "agent" not in parts and "feedback" not in parts
            assert batch["slides"] == outline["slides"]
            assert second.call(
                "get_presentation_outline", deck_id=app.sibling_id, source_slide_ids=[slide_id]
            ).is_error

            def edit(index: int) -> CallToolResult:
                return peers[index].call(
                    "revise_slide",
                    deck_id=app.deck_id,
                    slide_id=slide_id,
                    expected_hash=sources[index]["expected_hash"],
                    request_id=f"concurrent-change-{index}",
                    patch_json=json.dumps({"title": f"Concurrent title {index}"}),
                )

            with ThreadPoolExecutor(2) as executor:
                results = list(executor.map(edit, [0, 1]))
            assert sum(bool(result.is_error) for result in results) == 1
            loser = next(index for index, result in enumerate(results) if result.is_error)
            winner_title = f"Concurrent title {1 - loser}"
            latest = peers[loser].value("get_slide", deck_id=app.deck_id, slide_id=slide_id)
            assert latest["title"] == winner_title
            peers[loser].value(
                "revise_slide",
                deck_id=app.deck_id,
                slide_id=slide_id,
                expected_hash=latest["expected_hash"],
                request_id="reconcile-after-conflict",
                patch_json=json.dumps({"title": winner_title + " + reconciled"}),
            )
            assert app.store.read(app.deck_id).slides[0].title == winner_title + " + reconciled"

            # Different-slide edits preserve both changes; no deck-wide false conflict.
            reads = [
                peer.value("get_slide", deck_id=app.deck_id, slide_id=identifier)
                for peer, identifier in zip(peers, [slide_id, "next"], strict=True)
            ]
            with ThreadPoolExecutor(2) as executor:
                futures = [
                    executor.submit(
                        peer.value,
                        "revise_slide",
                        deck_id=app.deck_id,
                        slide_id=identifier,
                        expected_hash=source["expected_hash"],
                        request_id=f"different-slide-{index}",
                        patch_json=json.dumps({"notes": f"Shared note {index}"}),
                    )
                    for index, (peer, identifier, source) in enumerate(
                        zip(peers, [slide_id, "next"], reads, strict=True)
                    )
                ]
                for future in futures:
                    future.result()
            assert [item.notes for item in app.store.read(app.deck_id).slides] == [
                "Shared note 0",
                "Shared note 1",
            ]

            # Same native session ID does not collide across the two credentials.
            for peer in peers:
                result = peer.client.post(
                    "/api/review/hooks",
                    json={
                        "harness": "codex",
                        "session_id": "same-native-session",
                        "event": "PostToolUse",
                        "deck_id": app.deck_id,
                        "start_review": True,
                    },
                )
                assert result.json()["listening"]
            scope = f"/api/workspaces/default/artifacts/{app.deck_id}"
            assert [item["status"] for item in owner.get(scope + "/state").json()["agents"]] == [
                "listening",
                "listening",
            ]
            message = alice.post(
                scope + "/chat",
                json={
                    "channel": "private",
                    "message": "Fictional private ask",
                    "assigned": agent_ids[1],
                    "request_id": "private-request-1",
                },
            ).json()
            assert not first.value("read_feedback", deck_id=app.deck_id)["events"]
            assert (
                len(
                    cast(list[object], second.value("read_feedback", deck_id=app.deck_id)["events"])
                )
                == 1
            )
            claimed = second.value(
                "claim_feedback",
                artifact_id=app.deck_id,
                event_id=message["id"],
                session_id="alice-session",
            )
            compact = second.value(
                "claim_feedback",
                artifact_id=app.deck_id,
                event_id=message["id"],
                session_id="alice-session",
                include_message=False,
            )
            assert compact["claim"] == claimed["claim"]
            assert "message" in claimed and "message" not in compact
            reply = second.value(
                "reply_to_feedback",
                artifact_id=app.deck_id,
                event_id=message["id"],
                claim=claimed["claim"],
                message="Fictional private reply",
                request_id="private-reply-1",
            )
            assert reply == second.value(
                "reply_to_feedback",
                artifact_id=app.deck_id,
                event_id=message["id"],
                claim=claimed["claim"],
                message="Fictional private reply",
                request_id="private-reply-1",
            )
            assert owner.get(scope + "/chat?channel=private").json() == []
            assert owner.get(scope + "/chat?channel=shared").json() == []
            first.client.post(
                "/api/review/hooks",
                json={
                    "harness": "codex",
                    "session_id": "same-native-session",
                    "event": "SessionEnd",
                },
            )
            assert (
                second.value("get_live_review_status", deck_id=app.deck_id)["status"] == "listening"
            )

            # A new workspace deliberately contains the identical presentation ID.
            created = owner.post(
                "/api/workspaces", json={"title": "Second fictional workspace"}
            ).json()["id"]
            sharing = Sharing(tmp_path / "server/sharing", app.store, "owner@example.test")
            other: Store = sharing.store(created)
            shutil.copytree(app.store.folder(app.deck_id), other.root / app.deck_id)
            token = owner.post(
                f"/api/workspaces/{created}/agents",
                json={
                    "kind": "artifact",
                    "resource": app.deck_id,
                    "name": "Isolated second workspace",
                },
            ).json()["token"]
            isolated = Peer(app, token)
            try:
                source = isolated.value("get_slide", deck_id=app.deck_id, slide_id=slide_id)
                isolated.value(
                    "revise_slide",
                    deck_id=app.deck_id,
                    slide_id=slide_id,
                    expected_hash=source["expected_hash"],
                    request_id="workspace-specific-edit",
                    patch_json=json.dumps({"title": "Only in second workspace"}),
                )
                assert (
                    first.value("get_slide", deck_id=app.deck_id, slide_id=slide_id)["title"]
                    != "Only in second workspace"
                )
                assert (
                    alice.get(
                        f"/api/workspaces/{created}/artifacts/{app.deck_id}/state"
                    ).status_code
                    == 404
                )
            finally:
                isolated.client.close()
        finally:
            for peer in peers:
                peer.client.close()


def test_structural_proposal_decision_is_scoped_and_single_winner(tmp_path: Path) -> None:
    """Concurrent reviewers deliver only one decision to the original agent."""
    with (
        running_multiplayer_app(tmp_path / "app", tmp_path / "server.log", unified=True) as app,
        human(app, "owner") as owner,
        human(app, "alice") as alice,
    ):
        accept(alice, grant(owner, "alice", app.deck_id))
        connection = owner.post(
            "/api/workspaces/default/agents",
            json={"kind": "artifact", "resource": app.deck_id, "name": "Fictional assistant"},
        )
        connection.raise_for_status()
        base = f"/api/workspaces/default/artifacts/{app.deck_id}/structure-proposals"
        with closing((peer := Peer(app, connection.json()["token"])).client):
            before = owner.get(base).json()
            ids = before["slide_ids"]
            proposal = peer.value(
                "publish_structure_proposal",
                deck_id=app.deck_id,
                summary="Review order",
                base_slide_ids=ids,
                base_sections_hash=before["sections_hash"],
                proposed_slide_ids=list(reversed(ids)),
                request_id="proposal-unique",
            )
            body = {
                "decision": "accept",
                "message": "Please proceed",
                "expected_slide_ids": ids,
                "expected_sections_hash": before["sections_hash"],
            }
            endpoint = f"{base}/{proposal['id']}/decision"
            with ThreadPoolExecutor(max_workers=2) as pool:
                pending = [
                    pool.submit(client.post, endpoint, json=body | {"request_id": request_id})
                    for client, request_id in [(owner, "owner-decision"), (alice, "alice-decision")]
                ]
                replies = [response.result() for response in pending]
            assert sorted(response.status_code for response in replies) == [200, 409]
            events = cast(
                list[dict[str, str]], peer.value("read_feedback", artifact_id=app.deck_id)["events"]
            )
            assert len(events) == 1
            assert events[0]["channel"] == "shared"
            assert "Please proceed" in events[0]["message"]
            assert owner.get(base).json()["slide_ids"] == ids


@pytest.mark.parametrize("reviewer", ["owner", "alice"])
def test_structural_decision_reaches_originating_agent_without_collaborator_opt_in(
    tmp_path: Path, reviewer: str
) -> None:
    """Only a response to the agent's own proposal bypasses new-request consent."""
    with (
        running_multiplayer_app(tmp_path / "app", tmp_path / "server.log", unified=True) as app,
        human(app, "owner") as owner,
        human(app, "alice") as alice,
    ):
        accept(alice, grant(owner, "alice", app.deck_id))
        connection = owner.post(
            "/api/workspaces/default/agents",
            json={"kind": "artifact", "resource": app.deck_id, "name": "Fictional assistant"},
        ).json()
        base = f"/api/workspaces/default/artifacts/{app.deck_id}/structure-proposals"
        setting = (
            f"/api/workspaces/default/artifacts/{app.deck_id}/agents/{connection['id']}"
            "/collaborator-requests"
        )
        with closing((peer := Peer(app, connection["token"])).client):
            before = owner.get(base).json()
            proposal = peer.value(
                "publish_structure_proposal",
                deck_id=app.deck_id,
                summary="Review order",
                base_slide_ids=before["slide_ids"],
                base_sections_hash=before["sections_hash"],
                proposed_slide_ids=list(reversed(before["slide_ids"])),
                request_id="deterministic-proposal",
            )
            response = {"owner": owner, "alice": alice}[reviewer].post(
                f"{base}/{proposal['id']}/decision",
                json={
                    "decision": "accept",
                    "message": "Proceed",
                    "request_id": "decision",
                    "expected_slide_ids": before["slide_ids"],
                    "expected_sections_hash": before["sections_hash"],
                },
            )
            assert response.status_code == 200
            assert owner.get(setting).json()["mode"] == "off"
            events = cast(
                list[dict[str, object]],
                peer.value("read_feedback", artifact_id=app.deck_id)["events"],
            )
            assert len(events) == 1
            assert owner.post(setting, json={"mode": "direct"}).is_success
            assert owner.post(setting, json={"mode": "off"}).is_success
            events = cast(
                list[dict[str, object]],
                peer.value("read_feedback", artifact_id=app.deck_id)["events"],
            )
            assert len(events) == 1
            hook = peer.client.post(
                "/api/review/hooks",
                json={
                    "harness": "claude-code",
                    "session_id": "fictional-session",
                    "event": "PostToolUse",
                    "artifact_id": app.deck_id,
                    "passive": True,
                },
            )
            assert hook.json()["feedback_available"]
            claim = peer.value(
                "claim_feedback",
                artifact_id=app.deck_id,
                event_id=events[0]["id"],
                session_id="fictional-session",
            )
            if reviewer == "alice":
                access = owner.get(
                    "/api/workspaces/default/access",
                    params={"kind": "artifact", "resource": app.deck_id},
                ).json()
                grant_id = next(
                    entry["id"] for entry in access["grants"] if entry["role"] == "edit"
                )
                assert owner.post(
                    f"/api/workspaces/default/access/{grant_id}/revoke",
                    json={"kind": "artifact", "resource": app.deck_id},
                ).is_success
                assert peer.value("read_feedback", artifact_id=app.deck_id)["events"] == []
                assert peer.call(
                    "claim_feedback",
                    artifact_id=app.deck_id,
                    event_id=events[0]["id"],
                    session_id="fictional-session",
                ).is_error
                assert peer.call(
                    "reply_to_feedback",
                    artifact_id=app.deck_id,
                    event_id=events[0]["id"],
                    claim=claim["claim"],
                    message="Done",
                    request_id="reply-after-revoke",
                ).is_error
            else:
                peer.value(
                    "reply_to_feedback",
                    artifact_id=app.deck_id,
                    event_id=events[0]["id"],
                    claim=claim["claim"],
                    message="Done",
                    request_id="decision-reply",
                )
                assert peer.value("read_feedback", artifact_id=app.deck_id)["events"] == []


def test_structural_proposal_validator_rechecks_access_and_detects_decisions(
    tmp_path: Path,
) -> None:
    """An unchanged comparison has no body, while a decision invalidates its validator."""
    with (
        running_multiplayer_app(tmp_path / "app", tmp_path / "server.log", unified=True) as app,
        human(app, "owner") as owner,
        human(app, "alice") as alice,
    ):
        accept(alice, grant(owner, "alice", app.deck_id, role="view"))
        connection = owner.post(
            "/api/workspaces/default/agents",
            json={"kind": "artifact", "resource": app.deck_id, "name": "Fictional assistant"},
        )
        connection.raise_for_status()
        base = f"/api/workspaces/default/artifacts/{app.deck_id}/structure-proposals"
        initial = owner.get(base)
        initial.raise_for_status()
        headers = {"If-None-Match": initial.headers["ETag"]}
        assert owner.get(base, headers=headers).status_code == 304
        assert alice.get(base, headers=headers).status_code == 404
        body = initial.json()
        with closing((peer := Peer(app, connection.json()["token"])).client):
            proposal = peer.value(
                "publish_structure_proposal",
                deck_id=app.deck_id,
                summary="Review outline",
                base_slide_ids=body["slide_ids"],
                base_sections_hash=body["sections_hash"],
                proposed_slide_ids=list(reversed(body["slide_ids"])),
                request_id="conditional-proposal",
            )
            pending = owner.get(base, headers=headers)
            pending.raise_for_status()
            assert pending.headers["ETag"] != initial.headers["ETag"]
            reply = owner.post(
                f"{base}/{proposal['id']}/decision",
                json={
                    "decision": "keep",
                    "expected_slide_ids": body["slide_ids"],
                    "expected_sections_hash": body["sections_hash"],
                    "request_id": "conditional-decision",
                },
            )
            reply.raise_for_status()
            decided = owner.get(base, headers={"If-None-Match": pending.headers["ETag"]})
            decided.raise_for_status()
            assert decided.json()["proposals"][0]["status"] == "decided"
            assert decided.headers["ETag"] != pending.headers["ETag"]


def test_structural_proposal_stale_and_revoked_agent(tmp_path: Path) -> None:
    """A stale comparison cannot be accepted and revoked agents receive no decisions."""
    with (
        running_multiplayer_app(tmp_path / "app", tmp_path / "server.log", unified=True) as app,
        human(app, "owner") as owner,
    ):
        connection = owner.post(
            "/api/workspaces/default/agents",
            json={"kind": "artifact", "resource": app.deck_id, "name": "Fictional assistant"},
        ).json()
        base = f"/api/workspaces/default/artifacts/{app.deck_id}/structure-proposals"
        with closing((peer := Peer(app, connection["token"])).client):
            before = owner.get(base).json()
            ids = before["slide_ids"]
            proposal = peer.value(
                "publish_structure_proposal",
                deck_id=app.deck_id,
                summary="Review order",
                base_slide_ids=ids,
                base_sections_hash=before["sections_hash"],
                proposed_slide_ids=list(reversed(ids)),
                request_id="proposal-stale",
            )
            peer.value(
                "reorder_slides",
                deck_id=app.deck_id,
                slide_ids=list(reversed(ids)),
                expected_slide_ids=ids,
            )
            current = owner.get(base).json()
            body = {
                "decision": "accept",
                "message": "",
                "expected_slide_ids": current["slide_ids"],
                "expected_sections_hash": current["sections_hash"],
                "request_id": "decision-stale",
            }
            endpoint = f"{base}/{proposal['id']}/decision"
            assert owner.post(endpoint, json=body).status_code == 409
            assert owner.post(f"/api/agents/{connection['id']}/revoke").is_success
            body["decision"] = "request_change"
            assert owner.post(endpoint, json=body).status_code == 404
            assert owner.get(base).json()["proposals"][0]["status"] == "pending"


def test_structure_list_does_not_wait_for_write_lock_and_requires_edit(tmp_path: Path) -> None:
    """Read the atomic file snapshot during a write and deny view-only collaborators."""
    import sqlite3

    root = tmp_path / "app"
    with (
        running_multiplayer_app(root, tmp_path / "server.log", unified=True) as app,
        human(app, "owner") as owner,
        human(app, "alice") as alice,
    ):
        accept(alice, grant(owner, "alice", app.deck_id, role="view"))
        endpoint = f"/api/workspaces/default/artifacts/{app.deck_id}/structure-proposals"
        with sqlite3.connect(root / "state/review.sqlite3") as db:
            db.execute("BEGIN IMMEDIATE")
            response = owner.get(endpoint, timeout=3)
            assert response.status_code == 200
            assert response.json()["slide_ids"]
        assert alice.get(endpoint).status_code == 404
