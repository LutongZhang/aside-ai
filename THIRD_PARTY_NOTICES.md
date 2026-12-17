# Third-party notices

Aside's original code is licensed under Apache-2.0. Third-party software retains
its own license and copyright. Apache-2.0 does not relicense these components.

The desktop build generates `dist-desktop/third-party/DEPENDENCIES.md` and copies
the upstream license texts to `dist-desktop/third-party/licenses/`. Both are
included in `Contents/Resources/app.asar` in the distributed app.

| Component | License / notice location |
| --- | --- |
| React, React DOM, and production npm dependencies | `licenses/npm/`; exact versions and licenses in `DEPENDENCIES.md` |
| SheetJS xlsx, bessel | Apache-2.0; original license texts retained |
| Electron | MIT; `licenses/electron/LICENSE` |
| Chromium and Electron's bundled libraries | `licenses/electron/LICENSES.chromium.html` |
| CPython 3.13.13 and its standalone native libraries | `licenses/python/`; notices from python-build-standalone build 20260414 |
| xlwings core 0.37.17 | BSD-3-Clause; `licenses/python-packages/xlwings-0.37.17.dist-info/` |
| appscript 1.5.0 | Public Domain, as declared in the upstream package metadata |
| psutil 7.2.2 | BSD-3-Clause; upstream license retained |
| lxml 6.2.1 | BSD-3-Clause and additional upstream notices; built against macOS system libxml2/libxslt |

Aside excludes `xlwings/pro` from its bundled Python runtime. xlwings PRO uses
PolyForm Noncommercial / commercial licensing; those features are not part of
Aside's distribution. The upstream package metadata and PRO license notice are
retained for provenance and do not mean PRO is bundled.

The lxml binary wheel statically embeds additional libraries, including LGPL
libiconv. Aside builds lxml from source with Apple's system XML libraries instead.
The build must not depend on Homebrew, Conda, or a developer's local libraries.
The Python launcher and generated license collection are part of every desktop
build. Development tools such as uv, TypeScript and electron-builder are not
distributed as application runtime components.

Codex CLI and Microsoft Office are separately installed by the user; Aside does
not bundle or relicense them. Their terms and the chosen model provider's terms
continue to apply.

Upstream references:

- [xlwings licensing](https://docs.xlwings.org/en/stable/license.html)
- [lxml licensing](https://lxml.de/6.0/licenses.html)
- [python-build-standalone licensing](https://github.com/astral-sh/python-build-standalone/blob/20260414/python-licenses.rst)
- [Electron license](https://github.com/electron/electron/blob/main/LICENSE)
