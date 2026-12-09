#!/usr/bin/env python3
"""Verify live production project registry renders icon-only row actions."""
from __future__ import annotations

import json
from pathlib import Path

from playwright.sync_api import sync_playwright

PASSWORD_FILE = Path('/root/.hermes/profiles/naufal/vault/hollawall-preview-basic-auth')
BASE = 'https://hollawall.com/admin/'
OUT = Path(__file__).resolve().parents[1] / 'artifacts' / 'project-icon-actions-qa'
OUT.mkdir(parents=True, exist_ok=True)


def main() -> int:
    password = PASSWORD_FILE.read_text().strip()
    result: dict = {}
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, executable_path='/usr/bin/google-chrome')
        ctx = browser.new_context(viewport={'width': 1440, 'height': 1000})
        page = ctx.new_page()
        page.goto(BASE, wait_until='domcontentloaded', timeout=60000)
        page.fill('input[name=username]', 'naufal')
        page.fill('input[name=password]', password)
        page.click('button[type=submit]')
        for _ in range(60):
            if 'Dashboard' in page.title():
                break
            page.wait_for_timeout(1000)
        result['title'] = page.title()

        # open Project surface
        nav = page.get_by_role('button', name='Project')
        if nav.count() == 0:
            nav = page.get_by_role('link', name='Project')
        nav.first.click()
        page.wait_for_timeout(2500)

        data = page.evaluate(
            """() => {
              const articles = Array.from(document.querySelectorAll('article'));
              const rows = articles.map(a => ({
                text: (a.querySelector('h3,h4,strong')?.textContent || '').trim().slice(0, 60),
                actionLabels: Array.from(a.querySelectorAll('.row-action-label')).map(n => n.textContent.trim()),
                actions: Array.from(a.querySelectorAll('.row-actions button')).map(b => ({
                  aria: b.getAttribute('aria-label'),
                  title: b.getAttribute('title'),
                  svgs: b.querySelectorAll('svg').length,
                  text: b.textContent.trim(),
                })),
              })).filter(r => r.actions.length > 0);
              return {
                path: location.pathname,
                rowsWithActions: rows.length,
                sample: rows.slice(0, 3),
                rowActionLabelsTotal: document.querySelectorAll('.row-action-label').length,
                projectTargets: document.querySelectorAll('[aria-label^="Selesaikan "], [aria-label^="Ubah "], [aria-label^="Hapus "]').length,
              };
            }"""
        )
        result.update(data)
        page.screenshot(path=str(OUT / 'projects-live.png'), full_page=False)
        ctx.close()
        browser.close()

    (OUT / 'result.json').write_text(json.dumps(result, indent=2, ensure_ascii=False))
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
