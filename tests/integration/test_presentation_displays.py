"""Two-window presenting works without automatic monitor-placement support."""

import os
from pathlib import Path

import pytest
from playwright.sync_api import Browser, Page, expect
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError

from tests.integration.support import DECK_ID, PRIVATE_NOTE, RunningApp
from tests.integration.test_browser import open_editor

pytestmark = [
    pytest.mark.browser,
    pytest.mark.skipif(
        os.environ.get("ARTIFACT_STUDIO_BROWSER_TESTS") != "1", reason="Opt-in browser journeys"
    ),
]


def test_pointer_blackout_and_private_reveal_preview(page: Page, live_app: RunningApp) -> None:
    """Keep the audience blacked out and show only the upcoming reveal in presenter view."""
    deck = live_app.store.read(DECK_ID)
    deck.slides[0].html = (
        '<article class="slide"><h1>Overview</h1><p data-build="1">First</p>'
        '<p data-build="2">Second</p></article>'
    )
    deck.slides[1].html = (
        '<article class="slide"><h1>Present with confidence</h1>'
        '<p data-build="1">Not yet visible</p></article>'
    )
    live_app.store.write(DECK_ID, deck)
    page.add_init_script("delete window.getScreenDetails; window.open = () => null;")
    page.goto(f"{live_app.url}/decks/{DECK_ID}/index.html?present=1")
    blackout = page.locator("#single-blackout")
    blackout.click()
    page.mouse.move(50, 50)
    expect(page.locator(".single-controls")).to_have_css("opacity", "0")
    expect(page.get_by_role("heading", name="Overview")).to_have_count(0)
    page.keyboard.press("Tab")
    expect(page.locator(".single-controls")).to_have_css("opacity", "1")
    blackout.click()
    expect(page.get_by_role("heading", name="Overview")).to_be_visible()
    page.locator("#show-presenter").click()
    heading = page.locator(".presenter-side > h2")
    expect(heading).to_have_text("Reveal 1 of 2")
    expect(page.locator('#presenter-current [data-build="1"]')).to_have_attribute(
        "aria-hidden", "true"
    )
    expect(page.locator('#presenter-next [data-build="1"]')).not_to_have_attribute(
        "aria-hidden", "true"
    )
    expect(page.locator('#presenter-next [data-build="2"]')).to_have_attribute(
        "aria-hidden", "true"
    )
    page.locator("#presenter-layout").select_option("notes")
    expect(page.locator(".presenter-reveal-cue")).to_be_visible()
    page.locator("#presenter-next-button").click()
    expect(page.locator(".presenter-reveal-cue")).to_have_text("Reveal 2 of 2")
    page.locator("#presenter-layout").select_option("split")
    expect(heading).to_have_text("Reveal 2 of 2")
    page.locator("#presenter-next-button").click()
    expect(heading).to_have_text("Next slide")
    expect(page.locator("#presenter-next h1")).to_have_text("Present with confidence")
    expect(page.locator("#presenter-next p")).to_have_attribute("aria-hidden", "true")


@pytest.mark.parametrize("display_access", ["unsupported", "denied"])
@pytest.mark.parametrize("window_host", ["editor", "standalone"])
def test_presenter_click_opens_synchronized_audience_without_display_access(
    page: Page, live_app: RunningApp, artifacts: Path, display_access: str, window_host: str
) -> None:
    """An explicit click opens two views even when monitors cannot be enumerated."""
    script = (
        "delete window.getScreenDetails;"
        if display_access == "unsupported"
        else "window.getScreenDetails = async () => {"
        "throw new DOMException('Display permission denied', 'NotAllowedError');};"
    )
    page.add_init_script(script)
    page.context.add_init_script("""(() => {
        const trace = window.__fullscreenTrace = [];
        const record = token => { if (trace.length < 32) trace.push(token); };
        for (const [prototype, method, prefix] of [
            [Element.prototype, 'requestFullscreen', 'r'],
            [Document.prototype, 'exitFullscreen', 'e'],
        ]) {
            const original = prototype[method];
            if (!original) continue;
            prototype[method] = function(...args) {
                record(prefix);
                record(document.hasFocus() ? 'h1' : 'h0');
                record(navigator.userActivation?.isActive ? 'a1' : 'a0');
                try {
                    const result = original.apply(this, args);
                    result.then(() => record(prefix + 's'), error =>
                        record(prefix + (error?.name === 'NotAllowedError' ? 'n' : 'x')));
                    return result;
                } catch (error) {
                    record(prefix + (error?.name === 'NotAllowedError' ? 'n' : 'x'));
                    throw error;
                }
            };
        }
        document.addEventListener('fullscreenchange', () =>
            record(document.fullscreenElement ? 'c1' : 'c0'));
    })()""")
    _ = (live_app.store.folder(DECK_ID) / "presentation.js").write_text(
        "/* Older offline viewer; the running app supplies current controls. */"
    )
    if window_host == "editor":
        open_editor(page, live_app)
        page.get_by_role("link", name="Present", exact=True).click()
        viewer = page.frame_locator('iframe[title="Presentation"]')
    else:
        page.goto(f"{live_app.url}/decks/{DECK_ID}/index.html#cover")
        page.get_by_role("button", name="Present", exact=True).click()
        viewer = page
    expect(viewer.locator("#stage h1")).to_have_text("Review together")
    with page.expect_popup() as opened:
        viewer.get_by_role("button", name="Presenter view", exact=True).click()
    audience = opened.value
    expect(viewer.locator("#presenter-view")).to_be_visible()
    expect(viewer.get_by_role("textbox", name="Speaker notes", exact=True)).to_have_value(
        PRIVATE_NOTE
    )
    expect(audience.locator("#stage h1")).to_have_text("Review together")
    expect(audience.locator("#presenter-view")).to_be_hidden()
    assert PRIVATE_NOTE not in audience.locator("body").inner_text()
    expect(viewer.locator("#display-status")).to_contain_text(
        "browser" if display_access == "unsupported" else "denied"
    )
    viewer.get_by_role("button", name="Pause timer", exact=True).click()
    viewer.locator("#audience-view-button").click()
    viewer.get_by_role("button", name="Presenter view", exact=True).click()
    expect(viewer.get_by_role("button", name="Resume timer", exact=True)).to_be_visible()
    audience.bring_to_front()
    audience.wait_for_function("document.hasFocus()")
    already_fullscreen = audience.evaluate(
        """() => {
            const active = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
            if (window.__fullscreenTrace.length < 32)
                window.__fullscreenTrace.push(active ? 'q1' : 'q0');
            return active;
        }"""
    )
    if not already_fullscreen:
        audience.evaluate(
            "if (window.__fullscreenTrace.length < 32) window.__fullscreenTrace.push('k')"
        )
        audience.get_by_role("button", name="Fullscreen", exact=True).click()
    try:
        audience.wait_for_function(
            "Boolean(document.fullscreenElement || document.webkitFullscreenElement)"
        )
    except PlaywrightTimeoutError as error:
        trace = audience.evaluate("window.__fullscreenTrace || []")
        error.add_note("FULLSCREEN_TRACE=" + ",".join(trace))
        raise
    viewer.locator("#presenter-next-button").click()
    expect(audience.locator("#stage h1")).to_have_text("Present with confidence")
    expect(viewer.locator("#presenter-current h1")).to_have_text("Present with confidence")
    _ = page.screenshot(path=str(artifacts / "presenter-window.png"))
    _ = audience.screenshot(path=str(artifacts / "audience-window.png"))
    viewer.get_by_role("button", name="End", exact=True).click()
    expect(page.locator('iframe[title="Presentation"]')).to_have_count(0)
    expect(page.frame_locator("#preview").locator("h1")).to_have_text("Present with confidence")
    assert audience.is_closed()


def test_blocked_audience_popup_keeps_presenter_retry_available(
    page: Page, live_app: RunningApp
) -> None:
    """A popup blocker leaves an explicit retry without losing the slide or notes."""
    page.add_init_script("delete window.getScreenDetails; window.open = () => null;")
    open_editor(page, live_app)
    page.get_by_role("link", name="Present", exact=True).click()
    viewer = page.frame_locator('iframe[title="Presentation"]')
    viewer.get_by_role("button", name="Presenter view", exact=True).click()
    expect(viewer.locator("#presenter-view")).to_be_visible()
    expect(viewer.locator("#display-status")).to_contain_text("Pop-up blocked")
    expect(viewer.get_by_role("button", name="Open audience window", exact=True)).to_be_visible()
    expect(viewer.get_by_role("textbox", name="Speaker notes", exact=True)).to_have_value(
        PRIVATE_NOTE
    )
    viewer.get_by_role("button", name="End", exact=True).click()
    expect(page.locator('iframe[title="Presentation"]')).to_have_count(0)


@pytest.mark.parametrize("width", [375, 390])
def test_narrow_presenter_controls_and_notes_remain_usable(
    page: Page, live_app: RunningApp, width: int
) -> None:
    """The presenter can navigate and edit notes without overlapping controls on a phone."""
    page.set_viewport_size({"width": width, "height": 844})
    page.add_init_script("delete window.getScreenDetails; window.open = () => null;")
    open_editor(page, live_app)
    page.get_by_role("link", name="Present", exact=True).click()
    viewer = page.frame_locator('iframe[title="Presentation"]')
    viewer.get_by_role("button", name="Presenter view", exact=True).click()
    next_button = viewer.locator("#presenter-next-button")
    box = next_button.bounding_box()
    assert box and box["width"] >= 44 and box["height"] >= 44
    next_button.click()
    expect(viewer.locator("#presenter-current h1")).to_have_text("Present with confidence")
    viewer.locator("#presenter-previous").click()
    expect(viewer.locator("#presenter-current h1")).to_have_text("Review together")
    notes = viewer.get_by_role("textbox", name="Speaker notes", exact=True)
    expect(notes).to_have_value(PRIVATE_NOTE)
    notes.fill("Updated fictional speaker notes")
    expect(viewer.locator("#presenter-note-status")).to_have_text("Saved")
    viewer.get_by_role("button", name="End", exact=True).click()
    expect(page.locator('iframe[title="Presentation"]')).to_have_count(0)
    expect(page.frame_locator("#preview").locator("h1")).to_have_text("Review together")
    assert live_app.store.read(DECK_ID).slides[0].notes == "Updated fictional speaker notes"


@pytest.mark.parametrize("popup_blocked", [False, True])
def test_previously_granted_displays_preserve_fullscreen_lifecycle(
    page: Page, live_app: RunningApp, popup_blocked: bool
) -> None:
    """Automatic placement preserves the show; a blocked popup keeps Escape usable."""
    page.add_init_script(
        "navigator.permissions.query = async () => ({state: 'granted'});"
        "const current = {label:'This display',left:0,top:0,width:1600,height:1000};"
        "const other = {label:'Audience display',left:1600,top:0,width:1600,height:1000,"
        "availLeft:1600,availTop:0,availWidth:1600,availHeight:1000};"
        "window.getScreenDetails = async () => ({screens:[current,other],"
        "currentScreen:current,addEventListener(){},removeEventListener(){}});"
        + ("window.open = () => null;" if popup_blocked else "")
    )
    open_editor(page, live_app)
    if popup_blocked:
        page.get_by_role("link", name="Present", exact=True).click()
        viewer = page.frame_locator('iframe[title="Presentation"]')
        expect(viewer.locator("#stage h1")).to_have_text("Review together")
        expect(viewer.locator("#presenter-view")).to_be_hidden()
        page.wait_for_function("Boolean(document.fullscreenElement)")
        page.keyboard.press("Escape")
        expect(page.locator('iframe[title="Presentation"]')).to_have_count(0)
    else:
        with page.expect_popup() as opened:
            page.get_by_role("link", name="Present", exact=True).click()
        audience = opened.value
        viewer = page.frame_locator('iframe[title="Presentation"]')
        expect(viewer.locator("#presenter-view")).to_be_visible()
        expect(audience.locator("#stage h1")).to_have_text("Review together")
        viewer.get_by_role("button", name="End", exact=True).click()
        expect(page.locator('iframe[title="Presentation"]')).to_have_count(0)
        assert audience.is_closed()


def test_presenter_motion_override_is_scoped_and_synchronizes_audience(
    browser: Browser, live_app: RunningApp
) -> None:
    """A presenter can replay entry motion while retaining click steps and audience privacy."""
    from artifact_studio.models import Slide

    _ = live_app.store.add_slide(
        DECK_ID,
        Slide(
            id="forecast",
            title="Fictional forecast",
            html=(
                '<article class="slide"><h1>Fictional forecast</h1>'
                '<div data-animate-grow="x" data-animate-duration="20000">Revenue</div>'
                '<p data-build="1">Next quarter</p></article>'
            ),
        ),
    )
    context = browser.new_context(reduced_motion="reduce")
    context.add_init_script("delete window.getScreenDetails;")
    page = context.new_page()
    url = f"{live_app.url}/decks/{DECK_ID}/index.html?present=1"
    page.goto(url + "#forecast")
    reduced = page.get_by_role("button", name="Reduced motion. Play slide animations")
    enabled = page.get_by_role("button", name="Animations on. Use system motion setting")
    bar = page.locator("#stage [data-animate-grow]")
    expect(reduced).to_be_visible()
    expect(bar).to_have_css("clip-path", "none")
    expect(page.locator('#stage [data-build="1"]')).to_have_attribute("aria-hidden", "true")
    reduced.focus()
    page.keyboard.press("Enter")
    expect(enabled).to_be_visible()
    expect(bar).not_to_have_css("clip-path", "none")

    with page.expect_popup() as popup:
        page.locator("#show-presenter").click()
    audience = popup.value
    expect(audience.locator("#motion-setting")).to_be_hidden()
    audience_bar = audience.locator("#stage [data-animate-grow]")
    expect(audience_bar).not_to_have_css("clip-path", "none")
    expect(page.locator("#presenter-view #motion-setting")).to_be_visible()
    enabled.click()
    expect(audience_bar).to_have_css("clip-path", "none")
    expect(page.locator("#presenter-current [data-animate-grow]")).to_have_css("clip-path", "none")
    page.locator("#presenter-next-button").click()
    expect(audience.locator('#stage [data-build="1"]')).to_have_css("opacity", "1")
    audience.close()

    page.goto(url + "&motion=1#forecast")
    expect(enabled).to_be_visible()
    expect(bar).not_to_have_css("clip-path", "none")
    page.goto(url + "#forecast")
    expect(reduced).to_be_visible()
    expect(bar).to_have_css("clip-path", "none")
    page.emulate_media(reduced_motion="no-preference")
    expect(page.locator("#motion-setting")).to_be_hidden()
    page.emulate_media(reduced_motion="reduce")
    expect(reduced).to_be_visible()


@pytest.mark.parametrize("width", [1440, 1024, 390])
def test_private_layout_switch_preserves_show(
    page: Page, live_app: RunningApp, artifacts: Path, width: int
) -> None:
    """Changing the private layout keeps the audience, draft, timer and slide in place."""
    if width == 1024:
        deck = live_app.store.read(DECK_ID)
        for slide in deck.slides:
            slide.html = slide.html.replace(
                "<article ", '<article data-pptx-width="1200" data-pptx-height="900" ', 1
            )
        live_app.store.write(DECK_ID, deck)
    page.set_viewport_size({"width": width, "height": 768 if width == 1024 else 900})
    page.add_init_script("delete window.getScreenDetails")
    open_editor(page, live_app)
    page.get_by_role("link", name="Present", exact=True).click()
    viewer = page.frame_locator('iframe[title="Presentation"]')
    with page.expect_popup() as popup:
        viewer.get_by_role("button", name="Presenter view", exact=True).click()
    audience = popup.value
    layout = viewer.get_by_role("combobox", name="Presenter layout")
    expect(layout).to_have_value("classic")
    notes = viewer.get_by_role("textbox", name="Speaker notes")
    expect(notes).to_have_value(PRIVATE_NOTE)
    viewer.get_by_role("button", name="Pause timer").click()
    notes.fill("Private rehearsal note")
    page.bring_to_front()
    layout.focus()
    layout.press("ArrowDown")
    expect(layout).to_have_value("notes")
    expect(viewer.locator("#presenter-current h1")).to_have_text("Review together")
    expect(viewer.locator("#presenter-next")).to_be_hidden()
    expect(notes).to_have_value("Private rehearsal note")
    expect(viewer.get_by_role("button", name="Resume timer")).to_be_visible()
    expect(audience.locator("#stage h1")).to_have_text("Review together")
    expect(audience.get_by_role("combobox", name="Presenter layout")).to_have_count(0)
    assert "Private rehearsal note" not in audience.locator("body").inner_text()
    current = viewer.locator("#presenter-current").bounding_box()
    large = notes.bounding_box()
    assert large and current and large["height"] > 140
    if width > 700:
        assert large["x"] >= current["x"] + current["width"] - 1
    _ = page.screenshot(path=str(artifacts / f"notes-{width}.png"))
    layout.select_option(label="Side by side")
    expect(viewer.locator("#presenter-next h1")).to_have_text("Present with confidence")
    if width > 700:
        first = viewer.locator("#presenter-current").bounding_box()
        second = viewer.locator("#presenter-next").bounding_box()
        area = notes.bounding_box()
        assert first and second and area
        assert first["x"] + first["width"] <= second["x"]
        assert abs(first["y"] - second["y"]) <= 2
        if width == 1024:
            assert abs(first["width"] / first["height"] - 4 / 3) < 0.02
        assert area["y"] >= max(first["y"] + first["height"], second["y"] + second["height"]) - 1
    _ = page.screenshot(path=str(artifacts / f"split-{width}.png"))
    layout.select_option(label="Classic")
    expect(notes).to_have_value("Private rehearsal note")
    expect(viewer.locator("#presenter-note-status")).to_have_text("Saved")
    assert layout.evaluate(
        "e=>{const doc=e.ownerDocument.documentElement;return doc.scrollWidth<=doc.clientWidth}"
    )
    viewer.locator("#presenter-next-button").click()
    expect(audience.locator("#stage h1")).to_have_text("Present with confidence")
    audience.close()
