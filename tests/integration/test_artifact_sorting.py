"""Sort and group fictional artifacts through the visible library controls."""

import os
from pathlib import Path

import pytest
from playwright.sync_api import Page, expect

from artifact_studio.artifact_models import ArtifactFileInput, ArtifactView, ProjectView
from artifact_studio.artifacts import ArtifactStore
from tests.integration.support import RunningApp

pytestmark = [
    pytest.mark.browser,
    pytest.mark.skipif(
        os.environ.get("ARTIFACT_STUDIO_BROWSER_TESTS") != "1", reason="Opt-in browser journeys"
    ),
]


def sorting_project(app: RunningApp, root: Path) -> ProjectView:
    """Seed different formats with creation and modification in different orders."""
    store = ArtifactStore(app.store)
    project = store.create_project("Mission control")
    sources = (
        ("Orbit 10", "index.html", "<h1>Orbit 10</h1>"),
        ("Orbit 2", "guide.md", "# Orbit 2"),
        ("Beacon", "beacon.svg", '<svg xmlns="http://www.w3.org/2000/svg"/>'),
    )
    items: list[ArtifactView] = []
    for title, name, content in sources:
        folder = root / title
        folder.mkdir()
        _ = (folder / name).write_text(content)
        items.append(store.register_artifact(project.id, title, folder, name))
    first = items[0]
    _ = store.revise_artifact(
        first.id,
        [ArtifactFileInput(path="index.html", text="<h1>Orbit 10 updated</h1>")],
        first.content_hash,
        "sorting-fixture-revision",
    )
    return project


def titles(page: Page) -> list[str]:
    """Read displayed card titles in visual source order."""
    return page.locator("#hub-grid .hub-card-title>span").all_text_contents()


def test_sorting_dates_names_groups_and_persistence(
    live_app: RunningApp, page: Page, tmp_path: Path
) -> None:
    """Keep one sort choice while filtering, reloading and switching overviews."""
    project = sorting_project(live_app, tmp_path)
    page.goto(f"{live_app.url}/?project={project.id}")
    control = page.get_by_role("combobox", name="Sort artifacts")
    expect(control).to_have_value("starred")
    expect(page.locator("#hub-grid .hub-card")).to_have_count(3)
    assert titles(page) == ["Orbit 10", "Beacon", "Orbit 2"]
    control.select_option("created")
    assert titles(page) == ["Beacon", "Orbit 2", "Orbit 10"]
    control.select_option("name")
    assert titles(page) == ["Beacon", "Orbit 2", "Orbit 10"]
    page.get_by_role("button", name="Z to A", exact=True).click()
    assert titles(page) == ["Orbit 10", "Orbit 2", "Beacon"]
    expect(page.get_by_role("button", name="A to Z", exact=True)).to_be_focused()
    control.select_option("type")
    groups = page.locator(".hub-type-group")
    expect(groups).to_have_count(3)
    assert groups.locator("h2").all_text_contents() == ["HTML1", "Markdown1", "SVG1"]
    page.get_by_role("searchbox", name="Search artifacts").fill("Orbit")
    expect(groups).to_have_count(2)
    expect(page.locator("#hub-result-count")).to_have_text("2 artifacts")
    page.get_by_role("searchbox", name="Search artifacts").fill("missing")
    expect(page.get_by_role("heading", name="No matching artifacts")).to_be_visible()
    page.get_by_role("searchbox", name="Search artifacts").fill("")
    page.locator('[data-project="all"]').click()
    expect(control).to_have_value("type")
    expect(page.locator(".hub-type-group[data-file-type=presentation]")).to_be_visible()
    page.reload()
    expect(control).to_have_value("type")
    page.locator(f'[data-project="{project.id}"]').click()
    expect(control).to_have_value("type")
    expect(page.locator("#hub-grid .hub-card")).to_have_count(3)


def test_sort_keyboard_focus_and_narrow_dark_layout(
    live_app: RunningApp, page: Page, tmp_path: Path
) -> None:
    """Keep sorting reachable without overflow or losing keyboard focus."""
    project = sorting_project(live_app, tmp_path)
    page.goto(f"{live_app.url}/?project={project.id}")
    control = page.get_by_role("combobox", name="Sort artifacts")
    control.focus()
    control.select_option("type")
    expect(control).to_be_focused()
    page.get_by_role("button", name="Appearance", exact=True).click()
    page.get_by_role("menuitemradio", name="Dark", exact=True).click()
    page.set_viewport_size({"width": 390, "height": 844})
    expect(control).to_be_visible()
    control.select_option("name")
    expect(page.get_by_role("button", name="Z to A", exact=True)).to_be_visible()
    bounds = page.locator(".hub-sort").bounding_box()
    assert bounds is not None and 0 <= bounds["x"] < bounds["x"] + bounds["width"] <= 390
    assert page.locator("body").evaluate("node => node.scrollWidth <= innerWidth")


def test_compact_list_preserves_library_workflow(
    live_app: RunningApp, page: Page, tmp_path: Path
) -> None:
    """Switch layouts without losing filter, sort, access or navigation controls."""
    project = sorting_project(live_app, tmp_path)
    page.goto(f"{live_app.url}/?project={project.id}")
    list_view = page.get_by_role("button", name="List view", exact=True)
    grid_view = page.get_by_role("button", name="Grid view", exact=True)
    expect(grid_view).to_have_attribute("aria-pressed", "true")
    list_view.press("Enter")
    expect(list_view).to_be_focused()
    expect(list_view).to_have_attribute("aria-pressed", "true")
    table = page.get_by_role("table", name="Artifacts")
    expect(table.get_by_role("columnheader", name="Last modified")).to_be_visible()
    expect(table.locator("tbody tr")).to_have_count(3)
    expect(table.locator("tbody tr").first).to_contain_text("Orbit 10")
    expect(table.locator("tbody tr").first).to_contain_text("Mission control")
    expect(table.locator("tbody tr").first.locator(".hub-list-date time")).to_be_visible()
    expect(page.locator("#hub-grid [data-preview-image]")).to_have_count(0)
    page.get_by_role("combobox", name="Sort artifacts").select_option("name")
    assert table.locator(".hub-list-title").all_text_contents() == ["Beacon", "Orbit 2", "Orbit 10"]
    search = page.get_by_role("searchbox", name="Search artifacts")
    search.fill("Orbit")
    expect(table.locator("tbody tr")).to_have_count(2)
    grid_view.click()
    expect(search).to_have_value("Orbit")
    assert titles(page) == ["Orbit 2", "Orbit 10"]
    list_view.click()
    page.reload()
    expect(list_view).to_have_attribute("aria-pressed", "true")
    page.set_viewport_size({"width": 390, "height": 844})
    expect(table.get_by_role("columnheader", name="Last modified")).to_be_hidden()
    expect(table.locator(".hub-list-mobile-details").first).to_contain_text("Mission control")
    assert page.locator("body").evaluate("node => node.scrollWidth <= innerWidth")
    menu_button = page.get_by_role("button", name="Actions for Orbit 2", exact=True)
    menu_button.press("Enter")
    menu = page.get_by_role("menu", name="Artifact actions")
    expect(menu.get_by_role("menuitem", name="Move to project")).to_be_visible()
    page.keyboard.press("Escape")
    expect(menu_button).to_be_focused()
    page.get_by_role("button", name="Open Orbit 2", exact=True).press("Enter")
    expect(page.locator(".hub-edit-heading").get_by_role("heading", name="Orbit 2")).to_be_visible()


def test_list_selection_keyboard_and_header_order(
    live_app: RunningApp, page: Page, tmp_path: Path, artifacts: Path
) -> None:
    """Select by metadata or keyboard, keep selections across sorts, and open by name."""
    project = sorting_project(live_app, tmp_path)
    page.goto(f"{live_app.url}/?project={project.id}")
    page.get_by_role("button", name="List view").click()
    table = page.get_by_role("table", name="Artifacts")
    name = table.get_by_role("columnheader", name="Name")
    name.get_by_role("button").click()
    expect(name).to_have_attribute("aria-sort", "ascending")
    rows = table.locator("tbody tr")
    selected = table.locator('tbody tr[aria-selected="true"]')
    rows.first.locator(".hub-list-kind").click()
    expect(rows.first).to_be_focused()
    page.keyboard.press("ArrowDown")
    expect(rows.nth(1)).to_be_focused()
    expect(selected).to_contain_text("Orbit 2")
    page.keyboard.press("Shift+ArrowUp")
    expect(selected).to_have_count(2)
    rows.last.locator(".hub-list-project").click(modifiers=["Shift"])
    expect(selected).to_have_count(2)
    expect(selected.first).to_contain_text("Orbit 2")
    rows.first.locator(".hub-list-open").click(modifiers=["Meta"])
    expect(selected).to_have_count(3)
    page.keyboard.press(" ")
    expect(selected).to_have_count(2)
    name.get_by_role("button").press("Enter")
    expect(name).to_have_attribute("aria-sort", "descending")
    expect(name.get_by_role("button")).to_be_focused()
    expect(selected.first).to_contain_text("Orbit 10")
    expect(page.locator("#hub-result-count")).to_have_text("3 artifacts · 2 selected")
    selected.first.locator(".hub-list-kind").click(button="right")
    expect(page.get_by_role("menuitem", name="Copy 2 selected links")).to_be_visible()
    page.keyboard.press("Escape")
    _ = page.screenshot(path=artifacts / "selected.png")
    page.get_by_role("button", name="Appearance", exact=True).click()
    page.get_by_role("menuitemradio", name="Dark", exact=True).click()
    _ = page.screenshot(path=artifacts / "selected-dark.png")
    for label, key in [("Project", "project"), ("Kind", "type"), ("Last modified", "updated")]:
        table.get_by_role("columnheader", name=label).get_by_role("button").click()
        expect(page.locator("#hub-sort")).to_have_value(key)
    rows.first.locator(".hub-list-date").click()
    page.keyboard.press("Escape")
    expect(selected).to_have_count(0)
    page.keyboard.press("ArrowDown")
    page.keyboard.press("Enter")
    expect(page.locator(".hub-edit-heading h1")).to_have_text("Beacon")


def test_double_click_list_metadata_opens_artifact(
    live_app: RunningApp, page: Page, tmp_path: Path
) -> None:
    """Open the clicked row in List view even outside the name column."""
    project = sorting_project(live_app, tmp_path)
    page.goto(f"{live_app.url}/?project={project.id}")
    page.get_by_role("button", name="List view").click()
    row = page.locator("tbody tr").filter(has_text="Beacon")
    row.locator(".hub-list-date").dblclick()
    expect(page.locator(".hub-edit-heading h1")).to_have_text("Beacon")


def test_mobile_library_footer_after_projects(
    live_app: RunningApp, page: Page, artifacts: Path
) -> None:
    """Keep the server version below the entire project tree in both mobile libraries."""
    store = ArtifactStore(live_app.store)
    for project in ("Moon", "Mars", "Saturn", "Pluto"):
        _ = store.create_project(project)
    page.set_viewport_size({"width": 390, "height": 730})
    page.goto(live_app.url)
    for view in ("all", "designs"):
        page.locator(f'[data-project="{view}"]').click()
        version = page.locator("[data-server-version]")
        expect(version).to_be_visible()
        version.scroll_into_view_if_needed()
        last = page.locator(".project-tree-row").last.bounding_box()
        footer = version.bounding_box()
        assert last and footer and last["y"] + last["height"] <= footer["y"]
        _ = page.screenshot(path=artifacts / f"footer-{view}.png")
        page.get_by_role("button", name="Pluto", exact=True).click()
        expect(page.locator(".hub-heading h1")).to_have_text("Pluto")
