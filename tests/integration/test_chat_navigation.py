"""Exercise slide-scoped chat, unread navigation and private agent recovery."""

import os
import re
from pathlib import Path

import pytest
from playwright.sync_api import Browser, expect

from tests.integration.multiplayer_fixture import (
    WORKSPACE,
    routed_multiplayer_context,
    running_multiplayer_app,
)
from tests.test_multiplayer_server import accept, agent, grant, human
from tests.test_multiplayer_simulation import Peer

pytestmark = [
    pytest.mark.browser,
    pytest.mark.skipif(
        os.environ.get("ARTIFACT_STUDIO_BROWSER_TESTS") != "1", reason="Opt-in browser journeys"
    ),
]


def test_unread_slide_jump_and_mobile_reference_keep_drafts(
    browser: Browser, tmp_path: Path
) -> None:
    """Follow a new slide comment and inspect its heading without losing either draft."""
    with (
        running_multiplayer_app(tmp_path / "app", tmp_path / "server.log", unified=True) as app,
        human(app, "owner") as owner,
        human(app, "alice") as alice,
        routed_multiplayer_context(browser, app, "owner") as author,
        routed_multiplayer_context(browser, app, "alice") as reader,
    ):
        accept(alice, grant(owner, "alice", app.deck_id, role="edit"))
        sender, guest = author.new_page(), reader.new_page()
        sender.goto(f"{WORKSPACE}/?deck={app.deck_id}#next")
        guest.goto(f"{WORKSPACE}/?deck={app.deck_id}#cover")
        draft = guest.locator("#feedback-text")
        draft.fill("Keep on cover")
        sender.frame_locator("#preview").get_by_role("heading", level=1).click()
        sender.locator("#feedback-text").fill("Check this heading")
        sender.locator("#feedback-text").press("Enter")
        target = guest.locator('#slides [data-id="next"]')
        expect(target.locator(".thumb-unread")).to_be_visible(timeout=12_000)
        expect(target).to_have_accessible_name(re.compile("Unread Shared messages"))
        expect(guest.locator('#slides [data-id="cover"] .thumb-unread')).to_have_count(0)
        jump = guest.get_by_role("button", name="Next unread · Slide 2")
        jump.press("Enter")
        expect(guest.locator("#feedback-list .comment")).to_be_focused()
        expect(guest.locator("#feedback-list")).to_contain_text("Check this heading")
        expect(jump).to_be_hidden()
        expect(target.locator(".thumb-unread")).to_have_count(0)
        expect(draft).to_have_value("")
        guest.frame_locator("#preview").get_by_text("Create, review and present.").click()
        expect(guest.locator("#target-label")).to_contain_text("Create, review and present.")
        draft.fill("Keep on slide two")
        guest.set_viewport_size({"width": 390, "height": 844})
        open_chat = guest.get_by_role("button", name="Open chat", exact=True)
        open_chat.click()
        guest.locator(".comment-target").click()
        expect(guest.locator("#chat-panel")).to_be_hidden()
        expect(guest.locator("#selection-box")).to_be_visible()
        expect(guest.frame_locator("#preview").get_by_role("heading", level=1)).to_be_focused()
        open_chat.click()
        expect(draft).to_have_value("Keep on slide two")
        expect(guest.locator("#target-label")).to_contain_text("Create, review and present.")
        expect(guest.locator("#feedback-list")).to_contain_text("Check this heading")
        guest.set_viewport_size({"width": 1440, "height": 900})
        guest.locator('#slides [data-id="cover"]').click()
        expect(draft).to_have_value("Keep on cover")


def test_agent_retry_requires_explicit_private_send(browser: Browser, tmp_path: Path) -> None:
    """Keep the original private request out of Shared through connection and manual retry."""
    with (
        running_multiplayer_app(tmp_path / "app", tmp_path / "server.log", unified=True) as app,
        human(app, "owner") as owner,
        routed_multiplayer_context(browser, app) as context,
    ):
        page = context.new_page()
        page.set_viewport_size({"width": 390, "height": 844})
        page.emulate_media(color_scheme="dark")
        page.goto(f"{WORKSPACE}/?deck={app.deck_id}#next")
        page.get_by_role("button", name="Open chat", exact=True).click()
        tab = page.locator("#chat-tab-private")
        tab.click()
        page.mouse.move(0, 0)
        expect(tab).to_have_css("border-bottom-color", "rgb(139, 171, 255)")
        draft = page.locator("#feedback-text")
        draft.fill("Private request")
        expect(page.locator("#private-chat-label")).to_be_visible()
        draft.press("Enter")
        recovery = page.locator("#feedback-agent-recovery")
        expect(recovery).to_contain_text("Your draft is private")
        page.locator("#chat-tab-shared").click()
        expect(recovery).to_be_hidden()
        expect(draft).to_have_value("")
        tab.click()
        expect(draft).to_have_value("Private request")
        recovery.get_by_role("button", name="Connect agent").click()
        dialog = page.get_by_role("dialog", name="Agent connection")
        expect(dialog.get_by_label("Agent name")).to_be_visible()
        peer = Peer(app, agent(owner, app.deck_id))
        try:
            hook = {
                "harness": "codex",
                "session_id": "chat-retry",
                "deck_id": app.deck_id,
                "event": "PostToolUse",
                "start_review": True,
            }
            assert peer.client.post("/api/review/hooks", json=hook).json()["listening"]
            dialog.get_by_role("button", name="Close agent connection").click()
            expect(page.locator("#chat-agent-status .listener-label")).to_have_text("Listening")
            expect(recovery).not_to_contain_text("Connect an agent")
            expect(draft).to_have_value("Private request")
            chat = f"/api/workspaces/default/artifacts/{app.deck_id}/chat"
            assert owner.get(chat + "?channel=private").json() == []
            recovery.get_by_role("button", name="Retry").click()
            expect(page.locator("#feedback-list")).to_contain_text("Private request")
            expect(recovery).to_be_hidden()
            assert owner.get(chat).json() == []
            assert len(owner.get(chat + "?channel=private").json()) == 1
        finally:
            peer.client.close()


def test_heading_edit_retries_after_connecting_an_agent(browser: Browser, tmp_path: Path) -> None:
    """Keep a failed edit in place and send it only after an explicit retry."""
    with (
        running_multiplayer_app(tmp_path / "app", tmp_path / "server.log", unified=True) as app,
        human(app, "owner") as owner,
        routed_multiplayer_context(browser, app) as context,
    ):
        page = context.new_page()
        page.goto(f"{WORKSPACE}/?deck={app.deck_id}#next")
        page.locator("#chat-tab-private").click()
        expect(page.locator("#feedback-text")).to_be_enabled(timeout=12_000)
        heading = page.frame_locator("#preview").get_by_role("heading", level=1)
        heading.click()
        page.locator("#element-properties [data-panel=objects]").click()
        page.locator("#edit-element-text").click()
        heading.fill("A clearer heading")
        page.locator("#commit-element-text").click()
        recovery = page.locator("#edit-agent-recovery")
        expect(recovery).to_contain_text("Connect your agent")
        expect(heading).to_have_text("A clearer heading")
        recovery.get_by_role("button", name="Connect agent").click()
        dialog = page.get_by_role("dialog", name="Agent connection")
        dialog.get_by_label("Agent name").fill("Fictional editor")
        dialog.get_by_role("button", name="Connect agent", exact=True).click()
        expect(dialog.locator("#studio-scope-token")).to_be_visible()
        dialog.get_by_role("button", name="Close agent connection").click()
        retry = recovery.get_by_role("button", name="Retry edit")
        expect(retry).to_be_enabled()
        chat = f"/api/workspaces/default/artifacts/{app.deck_id}/chat"
        assert owner.get(chat + "?channel=private").json() == []
        retry.click()
        expect(recovery).to_be_hidden()
        expect(page.locator("#feedback-list")).to_contain_text("A clearer heading")
        assert owner.get(chat).json() == []
