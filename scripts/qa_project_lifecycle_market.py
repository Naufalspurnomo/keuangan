#!/usr/bin/env python3
from __future__ import annotations

import json
import os
import re
import shutil
from pathlib import Path

from playwright.sync_api import sync_playwright

URL = os.getenv("QA_URL", "http://127.0.0.1:5173/")
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "artifacts" / "project-lifecycle-market-qa"
OUT.mkdir(parents=True, exist_ok=True)

VIEWPORTS = (
    ("desktop-1440", 1440, 1000),
    ("laptop-1024", 1024, 768),
    ("mobile-390", 390, 844),
    ("mobile-320", 320, 720),
)
THEMES = ("light", "dark")
COMPANIES = ("Holla", "Hojja", "Texturin Bali", "Texturin Surabaya")


def open_projects(page, width: int) -> None:
    page.goto(URL, wait_until="domcontentloaded", timeout=30_000)
    page.get_by_role("heading", name="Dashboard", exact=True).wait_for()
    if width <= 900:
        page.get_by_role("button", name="Buka navigasi").click()
    page.locator(".sidebar nav button").filter(has_text=re.compile(r"^(Project|Proyek)$", re.I)).click()
    page.get_by_role("heading", name="Umur dan status Project", exact=True).wait_for()
    page.locator(".project-market-report").scroll_into_view_if_needed()


def audit_page(page, width: int, label: str) -> dict:
    console_errors: list[str] = []
    page_errors: list[str] = []
    request_failures: list[str] = []
    page.on("console", lambda message: console_errors.append(message.text) if message.type == "error" else None)
    page.on("pageerror", lambda error: page_errors.append(str(error)))
    page.on("requestfailed", lambda request: request_failures.append(f"{request.method} {request.url}: {request.failure}"))
    open_projects(page, width)

    overview = page.evaluate("""() => ({
      viewportWidth: document.documentElement.clientWidth,
      documentWidth: document.documentElement.scrollWidth,
      summaries: [...document.querySelectorAll('[data-company-summary]')].map(item => item.dataset.companySummary),
      canvases: document.querySelectorAll('.project-market-canvas').length,
    })""")
    assert overview["documentWidth"] <= overview["viewportWidth"] + 1, (label, "overview document overflow", overview)
    assert overview["summaries"] == list(COMPANIES), (label, "portfolio overview", overview)
    assert overview["canvases"] == 0, (label, "overview should not render tape", overview)
    page.evaluate("window.scrollTo(0, 0)")
    page.screenshot(path=str(OUT / f"{label}-overview.png"), full_page=True)

    if width <= 700:
        page.get_by_role("combobox", name="Perusahaan grafik").select_option("Holla")
    else:
        page.get_by_role("button", name="Lihat timeline Holla").click()
    page.locator('.project-market-canvas').wait_for()

    metrics = page.evaluate("""() => {
      const visible = element => element.offsetParent !== null;
      const viewport = document.querySelector('.project-market-viewport');
      const report = document.querySelector('.project-market-report');
      const controls = document.querySelector('.project-controls');
      const register = document.querySelector('.project-register');
      const targets = [...document.querySelectorAll('.project-market-global-toolbar button, .market-company-select select, .project-market-company-tabs button')]
        .filter(visible)
        .map(element => ({ width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height }));
      return {
        viewportWidth: document.documentElement.clientWidth,
        documentWidth: document.documentElement.scrollWidth,
        canvasCount: document.querySelectorAll('.project-market-canvas').length,
        viewportCount: document.querySelectorAll('.project-market-viewport').length,
        axisCount: document.querySelectorAll('.project-market-axis').length,
        monthCount: document.querySelectorAll('.project-market-month').length,
        groups: [...document.querySelectorAll('.project-market-company')].filter(visible).map(group => group.dataset.projectCompany),
        candles: [...document.querySelectorAll('[data-project-candle]')].filter(visible).length,
        completed: [...document.querySelectorAll('.project-market-candle.is-completed')].filter(visible).length,
        completedEnds: [...document.querySelectorAll('.project-market-completed')].filter(visible).length,
        transactionRails: [...document.querySelectorAll('.project-market-wick')].filter(visible).length,
        overflowX: Boolean(viewport && viewport.scrollWidth > viewport.clientWidth),
        overflowY: Boolean(viewport && getComputedStyle(viewport).overflowY !== 'hidden'),
        ordered: Boolean(report && controls && register &&
          (controls.compareDocumentPosition(register) & Node.DOCUMENT_POSITION_FOLLOWING) &&
          (register.compareDocumentPosition(report) & Node.DOCUMENT_POSITION_FOLLOWING)),
        targets,
      };
    }""")

    assert metrics["documentWidth"] <= metrics["viewportWidth"] + 1, (label, "document overflow", metrics)
    assert metrics["canvasCount"] == 1 and metrics["viewportCount"] == 1, (label, "shared canvas", metrics)
    assert metrics["axisCount"] == 1 and metrics["monthCount"] == 12, (label, "shared axis", metrics)
    assert metrics["groups"] == ["Holla"], (label, "focused company", metrics)
    assert metrics["candles"] > 0, (label, "project marks", metrics)
    assert metrics["completed"] == metrics["completedEnds"] and metrics["completed"] > 0, (label, "completion end-caps", metrics)
    assert metrics["transactionRails"] > 0, (label, "transaction rails", metrics)
    assert not metrics["overflowY"], (label, "vertical overflow contract", metrics)
    if width <= 700:
        assert metrics["overflowX"], (label, "mobile horizontal overflow", metrics)
    assert metrics["ordered"], (label, "register-before-analysis order", metrics)
    if width <= 700:
        assert all(target["width"] >= 44 and target["height"] >= 44 for target in metrics["targets"]), (label, "mobile target", metrics["targets"])
        selector = page.get_by_role("combobox", name="Perusahaan grafik")
        for company in COMPANIES:
            selector.select_option(company)
            assert page.locator(".project-market-company").get_attribute("data-project-company") == company, (label, company)
    else:
        assert page.get_by_role("combobox", name="Perusahaan grafik").is_hidden(), (label, "desktop selector visible")
        company_tabs = page.get_by_role("navigation", name="Pilih perusahaan timeline")
        for company in COMPANIES:
            company_tabs.get_by_role("button", name=re.compile(f"^{re.escape(company)}")).click()
            assert page.locator(".project-market-company").get_attribute("data-project-company") == company, (label, company)

    if width <= 700:
        page.get_by_role("combobox", name="Perusahaan grafik").select_option("Holla")
    else:
        page.get_by_role("navigation", name="Pilih perusahaan timeline").get_by_role("button", name=re.compile("^Holla")).click()

    months = page.locator(".project-market-month").all_text_contents()
    assert months == ["DES", "NOV", "OKT", "SEP", "AGU", "JUL", "JUN", "MEI", "APR", "MAR", "FEB", "JAN"], (label, months)

    viewport = page.locator(".project-market-viewport")
    initial_height = viewport.evaluate("el => el.scrollHeight")
    initial_width = page.locator(".project-market-chart").evaluate("el => parseFloat(el.style.getPropertyValue('--market-width'))")
    page.get_by_role("button", name="Perbesar timeline").click()
    page.wait_for_timeout(50)
    zoomed_width = page.locator(".project-market-chart").evaluate("el => parseFloat(el.style.getPropertyValue('--market-width'))")
    assert zoomed_width > initial_width and viewport.evaluate("el => el.scrollHeight") == initial_height, (label, "horizontal-only zoom")
    page.get_by_role("button", name="Pas tahun").click()
    assert "100%" in page.locator(".project-market-controls > p strong").inner_text(), (label, "fit year")

    # Capture the neutral visual state before keyboard focus and route navigation.
    page.evaluate("window.scrollTo(0, 0)")
    page.screenshot(path=str(OUT / f"{label}.png"), full_page=True)

    # Keyboard activation selects first, then the explicit action opens the route.
    mark = page.locator(".project-market-candle.is-active").first
    mark.focus()
    page.keyboard.press("Enter")
    dock = page.locator(".project-market-selection")
    dock.wait_for()
    assert mark.get_attribute("aria-pressed") == "true", (label, "keyboard selection")
    page.get_by_role("button", name="Buka Project", exact=True).click()
    page.get_by_role("button", name="Kembali ke Project").wait_for()
    assert page.evaluate("window.location.hash").startswith("#projects?project="), (label, "project route")
    page.go_back(wait_until="domcontentloaded")
    page.get_by_role("heading", name="Umur dan status Project", exact=True).wait_for()

    assert not console_errors, (label, console_errors)
    assert not page_errors, (label, page_errors)
    assert not request_failures, (label, request_failures)
    return {
        "viewport": label,
        "companies": metrics["groups"],
        "months": metrics["monthCount"],
        "candles": metrics["candles"],
        "shared_canvas": True,
        "horizontal_overflow": metrics["overflowX"],
        "vertical_overflow": False,
        "console_errors": 0,
    }


with sync_playwright() as playwright:
    executable = os.getenv("CHROMIUM_PATH") or shutil.which("chrome") or shutil.which("google-chrome") or shutil.which("chromium") or r"C:\Program Files\Google\Chrome\Application\chrome.exe"
    browser = playwright.chromium.launch(headless=True, executable_path=executable if Path(executable).exists() else None, args=["--no-sandbox"])
    results = []
    for theme in THEMES:
        for name, width, height in VIEWPORTS:
            context = browser.new_context(viewport={"width": width, "height": height}, color_scheme=theme, reduced_motion="reduce")
            context.add_init_script(f"localStorage.setItem('hollawall-theme', '{theme}'); localStorage.removeItem('hollawall-finance-demo-v3');")
            page = context.new_page()
            results.append(audit_page(page, width, f"{name}-{theme}"))
            context.close()
    browser.close()

(OUT / "result.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
print(json.dumps({"status": "PASS", "viewports": len(results), "results": results}, indent=2))