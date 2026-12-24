"""macOS window placement for the exact Electron 43 bundles checked by the report patch."""

from pathlib import Path
import re

ASSETS = Path(__file__).parent / "report"
SHELL = "dist/assets/index-CgMKVvEx.js"
SHELL_CSS = "dist/assets/index-8T_3X3BE.css"
DUAL = "dist/assets/DualReportWindow-D61kQ3O3.js"
DIGESTS = {
    SHELL: "79b80f3ee89774f0a512454d0e44f00949c17e7c60a9d060ae79179d350b4caf",
    SHELL_CSS: "695fe83530e5e4cfa0f3e3f21ad56eaf7d22bb51ef71f914b2488d68e8a84b66",
    DUAL: "ec1995cd48e9d77e938a98a21315ce214ea6e342f8cba2970e6ae3df5879d454",
}


def replace_one(text, token, replacement):
    if text.count(token) != 1:
        raise ValueError(f"Expected one macOS marker: {token}")
    return text.replace(token, replacement, 1)


def patch_main(source):
    # Splash and notification overlays intentionally have no controls.
    # Restrict substitutions to the respective constructor. The hash check
    # in the caller rejects a changed build before applying these anchors.
    windows = {
        "width:1400,height:900": "main",
        "width:700,height:600": "agreement",
        "width:960,height:680": "welcome",
        "width:1120,height:800": "error",
        "width:l,height:u": "video",
        "width:900,height:700": "image",
        "width:600,height:800": "history",
        "width:600,height:820": "chat",
    }
    for size, kind in windows.items():
        marker = "new r.BrowserWindow({" + size + ","
        if source.count(marker) != 1:
            raise ValueError(f"Unexpected {kind} window")
        start = source.index(marker)
        stop = source.index("})", start)
        options = source[start:stop]
        if kind in ("agreement", "video", "chat"):
            old = re.search(r"titleBarStyle:`hidden`,titleBarOverlay:\{[^}]+\}", options)
            if old is None:
                raise ValueError(f"Unexpected {kind} overlay")
            frame = old.group()
        elif kind == "welcome":
            frame = "frame:!1,transparent:!0,backgroundColor:`#00000000`,hasShadow:!1"
        else:
            frame = "frame:!1"
        replacement = f'...weflowWindowChrome("{kind}",{{{frame}}})'
        source = source[:start] + replace_one(options, frame, replacement) + source[stop:]
    source = replace_one(source, "process.platform===`darwin`&&e.setWindowButtonVisibility(!1);", "")
    return source + "\n" + (ASSETS / "macos-windows.js").read_text()


def patch_shell(source):
    marker = "function Dr({title:e,sidebarCollapsed:t=!1,"
    source = replace_one(
        source,
        marker,
        'const weflowMac=window.electronAPI?.process?.platform==="darwin";'
        'if(weflowMac)document.documentElement.setAttribute("data-weflow-mac","");' + marker,
    )
    # Do not leave hidden duplicate controls or unnecessary IPC listeners.
    source = replace_one(
        source,
        "if(r)return window.electronAPI.window.isMaximized()",
        "if(r&&!weflowMac)return window.electronAPI.window.isMaximized()",
    )
    marker = "r?(0,P.jsxs)(`div`,{className:`title-window-controls`"
    return replace_one(source, marker, "r&&!weflowMac" + marker[1:])


def patch_back_button(source):
    # Both report views replace the main router. Their X navigates home,
    # whereas closing the native window goes through WeFlow's close handler.
    pattern = r"(className:`(?:window-close-btn )?close-btn`,[^{}]+?)children:(\(0,u.jsx\)\(n,\{size:16\}\))"
    mac = 'document.documentElement.hasAttribute("data-weflow-mac")'
    source, count = re.subn(
        pattern,
        lambda m: m[1] + '...(' + mac + '?{title:"返回首页","aria-label":"返回首页"}:{}),'
        + 'children:' + mac + '?"返回首页":' + m[2],
        source,
    )
    if count != 3:
        raise ValueError(f"Unexpected number of report return buttons: {count}")
    return source
