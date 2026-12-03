#!/usr/bin/env python3
"""Package an Android APK into a standard XAPK (v2) bundle."""

import argparse
import json
import os
import re
import sys
import xml.etree.ElementTree as ET
import zipfile


def parse_gradle_defaults(gradle_path: str) -> dict:
    defaults = {
        "package_name": "com.aistudio.livefyiptv.kxmvqp",
        "version_code": "1",
        "version_name": "1.1.01",
        "min_sdk_version": "24",
        "target_sdk_version": "36",
    }
    if not os.path.isfile(gradle_path):
        return defaults
    content = open(gradle_path, "r", encoding="utf-8").read()
    patterns = {
        "package_name": r'applicationId\s*=\s*"([^"]+)"',
        "version_code": r"versionCode\s*=\s*(\d+)",
        "version_name": r'versionName\s*=\s*"([^"]+)"',
        "min_sdk_version": r"minSdk\s*=\s*(\d+)",
        "target_sdk_version": r"targetSdk\s*=\s*(\d+)",
    }
    for key, pat in patterns.items():
        match = re.search(pat, content)
        if match:
            defaults[key] = match.group(1).strip()
    return defaults


def parse_manifest_permissions(manifest_path: str) -> list:
    if not os.path.isfile(manifest_path):
        return []
    try:
        tree = ET.parse(manifest_path)
        root = tree.getroot()
        ns = "{http://schemas.android.com/apk/res/android}"
        perms = []
        for elem in root.findall("uses-permission"):
            name = elem.attrib.get(f"{ns}name") or elem.attrib.get("android:name")
            if name and name not in perms:
                perms.append(name)
        return perms
    except Exception:
        return []


def resolve_app_name(strings_path: str, fallback: str = "ADMxTV") -> str:
    if not os.path.isfile(strings_path):
        return fallback
    try:
        tree = ET.parse(strings_path)
        for elem in tree.getroot().findall("string"):
            if elem.attrib.get("name") == "app_name" and elem.text:
                return elem.text.strip()
    except Exception:
        pass
    return fallback


def build_xapk(
    apk_path: str,
    out_path: str,
    package_name: str,
    app_name: str,
    version_code: str,
    version_name: str,
    min_sdk: str,
    target_sdk: str,
    permissions: list,
    icon_path: str | None,
) -> None:
    if not os.path.isfile(apk_path) or os.path.getsize(apk_path) == 0:
        raise FileNotFoundError(f"APK file not found or empty: {apk_path}")

    apk_size = os.path.getsize(apk_path)
    internal_apk_name = f"{package_name}.apk"
    has_icon = bool(icon_path and os.path.isfile(icon_path) and os.path.getsize(icon_path) > 0)

    manifest = {
        "xapk_version": 2,
        "package_name": package_name,
        "name": app_name,
        "version_code": str(version_code),
        "version_name": str(version_name),
        "min_sdk_version": str(min_sdk),
        "target_sdk_version": str(target_sdk),
        "permissions": permissions,
        "split_apks": [
            {
                "file": internal_apk_name,
                "id": "base",
            }
        ],
        "total_size": apk_size,
    }
    if has_icon:
        manifest["icon"] = "icon.png"

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with zipfile.ZipFile(out_path, "w") as zf:
        zf.writestr(
            "manifest.json",
            json.dumps(manifest, indent=2) + "\n",
            compress_type=zipfile.ZIP_DEFLATED,
        )
        if has_icon and icon_path:
            zf.write(icon_path, "icon.png", compress_type=zipfile.ZIP_STORED)
        zf.write(apk_path, internal_apk_name, compress_type=zipfile.ZIP_STORED)

    print(
        f"Created XAPK: {out_path} ({os.path.getsize(out_path)} bytes) "
        f"[{package_name} v{version_name} ({version_code})]"
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Build an XAPK v2 bundle from an APK")
    parser.add_argument("--apk", required=True, help="Path to source APK")
    parser.add_argument("--out", required=True, help="Output .xapk path")
    parser.add_argument("--gradle", default="app/build.gradle.kts", help="Path to app build.gradle.kts")
    parser.add_argument("--manifest", default="app/src/main/AndroidManifest.xml", help="Path to AndroidManifest.xml")
    parser.add_argument("--strings", default="app/src/main/res/values/strings.xml", help="Path to strings.xml")
    parser.add_argument("--icon", default="public/assets/icon-512.png", help="Path to app icon PNG")
    parser.add_argument("--package", dest="package_name", default=None)
    parser.add_argument("--name", dest="app_name", default=None)
    parser.add_argument("--version-code", dest="version_code", default=None)
    parser.add_argument("--version-name", dest="version_name", default=None)
    args = parser.parse_args()

    defaults = parse_gradle_defaults(args.gradle)
    permissions = parse_manifest_permissions(args.manifest)
    app_name = args.app_name or resolve_app_name(args.strings, "ADMxTV")

    icon_path = args.icon
    if not os.path.isfile(icon_path):
        fallback_icon = "app/src/main/res/mipmap-xxxhdpi/ic_launcher.png"
        icon_path = fallback_icon if os.path.isfile(fallback_icon) else None

    build_xapk(
        apk_path=args.apk,
        out_path=args.out,
        package_name=args.package_name or defaults["package_name"],
        app_name=app_name,
        version_code=args.version_code or defaults["version_code"],
        version_name=args.version_name or defaults["version_name"],
        min_sdk=defaults["min_sdk_version"],
        target_sdk=defaults["target_sdk_version"],
        permissions=permissions,
        icon_path=icon_path,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
