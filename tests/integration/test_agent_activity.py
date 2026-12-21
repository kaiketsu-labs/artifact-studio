"""Follow a fictional agent's claimed slide from the rail into its original thread."""

import os
from pathlib import Path

import pytest
from playwright.sync_api import Page, expect

from tests.integration.support import DECK_ID, RunningApp

pytestmark = [
    pytest.mark.browser,
    pytest.mark.skipif(
        os.environ.get("ARTIFACT_STUDIO_BROWSER_TESTS") != "1", reason="Opt-in browser journeys"
    ),
]


def test_fictional_agent_works_on_claimed_comment(
    live_app: RunningApp, page: Page, artifacts: Path
) -> None:
    """Refresh activity over the real local MCP without rebuilding the reviewer's preview."""
    slide = live_app.store.view(DECK_ID).slides[0]
    event_id = int(
        live_app.store.add_feedback(
            DECK_ID, slide.id, "Simplify the heading.", slide.content_hash, "request-live"
        )
    )
    _ = page.goto(f"{live_app.url}/?deck={DECK_ID}")
    status = page.locator("#slide-activity-status")
    expect(status).to_be_hidden()
    session = "fictional-session-one"
    _ = live_app.call(
        "claim_feedback", deck_id=DECK_ID, event_id=event_id, session_id=session, agent_name="Bee"
    )
    expect(status).to_contain_text("Bee working", timeout=12_000)
    expect(page.locator(".slide-presence-markers .presence-agent")).to_have_count(1)
    status.get_by_role("button").click()
    message = page.locator(f'[data-comment-id="{event_id}"]')
    expect(message).to_be_focused()
    expect(message.locator(".comment-work")).to_have_text("Bee working")
    _ = page.screenshot(path=str(artifacts / "agent-working.png"))
    status.get_by_role("button").focus()
    _ = live_app.call(
        "revise_slide",
        deck_id=DECK_ID,
        slide_id=slide.id,
        session_id=session,
        expected_hash=slide.expected_hash,
        request_id="save-activity",
        patch={"title": "Simplified title"},
    )
    expect(status).to_be_hidden(timeout=12_000)
    expect(message.locator(".comment-work")).to_have_text("Completed")
    expect(message).to_be_focused()
    expect(page.locator(".slide-presence-markers .presence-agent")).to_have_count(0)
