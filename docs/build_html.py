"""Export the Markdown manuals as standalone, script-free HTML pages."""

from html import escape, unescape
from pathlib import Path
import os
import re
from urllib.parse import quote, unquote, urlsplit, urlunsplit

import mistune


DOCS = Path(__file__).resolve().parent
ROOT = DOCS.parent
OUTPUT = DOCS / "html"

GROUPS = {
    "Start here": {
        "README": "Project handbook",
        "getting-started": "Getting started",
        "example": "Example site",
        "workspace": "Workspace overview",
    },
    "Editing": {
        "admin": "Admin panel",
        "drafts": "Drafts and live preview",
        "localization": "Languages and RTL",
        "media": "Media and uploads",
    },
    "Development": {
        "config": "Configuration",
        "fields": "Field reference",
        "types": "Content types",
        "local-api": "Local API",
        "rest-api": "REST API",
        "search": "Search",
        "auth": "Authentication",
        "payments": "Payments",
    },
    "Operations": {
        "deployment": "Deployment",
        "cli": "CLI and maintenance",
        "postgres": "Postgres",
        "audit-log": "Audit log",
        "dependencies": "Dependencies",
    },
    "Project records": {
        "roadmap": "Roadmap",
        "architecture": "Original design",
        "security-review": "Security review",
        "security": "Security policy",
        "license": "MIT license",
    },
}

PAGES = {
    path.resolve(): "index.html" if path.stem == "README" else f"{path.stem}.html"
    for path in sorted(DOCS.glob("*.md"))
}
PAGES.update(
    {
        ROOT / "README.md": "workspace.html",
        ROOT / "apps/example/README.md": "example.html",
        ROOT / "SECURITY.md": "security.html",
        ROOT / "LICENSE": "license.html",
    }
)


def plain_text(markup):
    return unescape(re.sub(r"<[^>]+>", "", markup))


class GuideRenderer(mistune.HTMLRenderer):
    def __init__(self, source):
        super().__init__(escape=True)
        self.source = source
        self.sections = []
        self.ids = {"main", "docs-nav", "section-nav"}
        self.title = None

    def heading(self, text, level, **attrs):
        label = plain_text(text)
        if self.title is None:
            self.title = label
        base = re.sub(r"[^\w -]", "", label.lower()).replace(" ", "-") or "section"
        anchor = base
        suffix = 1
        while anchor in self.ids:
            anchor = f"{base}-{suffix}"
            suffix += 1
        self.ids.add(anchor)
        if level == 2:
            self.sections.append((anchor, label))
        return f'<h{level} id="{escape(anchor)}">{text}</h{level}>\n'

    def link(self, text, url, title=None):
        parts = urlsplit(url)
        if not parts.scheme and not parts.netloc and parts.path:
            target = (self.source.parent / unquote(parts.path)).resolve()
            path = PAGES.get(target)
            if path is None:
                path = quote(Path(os.path.relpath(target, OUTPUT)).as_posix())
            url = urlunsplit(("", "", path, parts.query, parts.fragment))
        return super().link(text, url, title)

    def block_code(self, code, info=None):
        if info == "mermaid" and self.source.name == "architecture.md":
            return (
                '<figure><figcaption>Request flow in the original design</figcaption>'
                '<p>The REST API and admin actions call the Local API. Operations apply '
                'access rules, validation and change hooks, then write through the database '
                'adapter and run the read pipeline.</p>'
                '<details><summary>Diagram source</summary>'
                f'{super().block_code(code, info)}</details></figure>\n'
            )
        return super().block_code(code, info)


def navigation(active):
    groups = []
    for group, entries in GROUPS.items():
        links = []
        for slug, title in entries.items():
            href = "index.html" if slug == "README" else f"{slug}.html"
            current = ' aria-current="page"' if href == active else ""
            links.append(f'<li><a href="{href}"{current}>{escape(title)}</a></li>')
        groups.append(f'<p>{escape(group)}</p><ul>{"".join(links)}</ul>')
    return "\n".join(groups)


def render(source, filename):
    renderer = GuideRenderer(source)
    markdown = mistune.create_markdown(
        renderer=renderer, plugins=["table", "task_lists", "strikethrough", "url"]
    )
    text = source.read_text(encoding="utf-8")
    if source.name == "LICENSE":
        text = f"# MIT license\n\n```\n{text}\n```\n"
    # The renderer escapes raw HTML, so the README's logo would show up as text.
    text = re.sub(r"<picture>.*?</picture>\s*", "", text, count=1, flags=re.DOTALL)
    body = markdown(text)
    if not renderer.title:
        raise ValueError(f"Missing document title: {source}")
    body = body.replace(
        "<table>", '<div class="table-scroll" tabindex="0" role="region" aria-label="Data table"><table>'
    ).replace("</table>", "</table></div>")
    toc = "".join(
        f'<li><a href="#{quote(anchor)}">{escape(label)}</a></li>'
        for anchor, label in renderer.sections
    )
    contents = (
        f'<nav id="section-nav" aria-label="On this page"><details><summary>On this page</summary><ul>{toc}</ul></details></nav>'
        if toc else ""
    )
    body = body.replace("</h1>", f"</h1>\n{contents}", 1)
    source_link = quote(Path(os.path.relpath(source, OUTPUT)).as_posix())
    return f"""<!doctype html>
<!-- Existing Gluon palette; a reading-first manual with static wayfinding and no runtime. -->
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{escape(renderer.title)} | Gluon CMS docs</title>
  <link rel="stylesheet" href="manual.css">
</head>
<body>
  <a class="skip" href="#main">Skip to content</a>
  <header class="masthead">
    <div class="frame"><a href="index.html">Gluon CMS <span>Documentation</span></a>
    <a class="jump" href="#docs-nav">All guides</a></div>
  </header>
  <div class="frame layout">
    <main id="main" tabindex="-1">
      <article>
{body}
      </article>
      <footer><a href="index.html">Documentation home</a> · <a href="{source_link}">Source file</a></footer>
    </main>
    <nav id="docs-nav" aria-label="All guides" tabindex="-1">
{navigation(filename)}
    </nav>
  </div>
</body>
</html>
"""


if __name__ == "__main__":
    OUTPUT.mkdir(exist_ok=True)
    for source, filename in PAGES.items():
        (OUTPUT / filename).write_text(render(source, filename), encoding="utf-8")
