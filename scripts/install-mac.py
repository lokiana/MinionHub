import ctypes
import os
import plistlib
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory


BUNDLE_ID = "local.minionhub.desktop"
LAUNCH_SERVICES = (
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/"
    "LaunchServices.framework/Support/lsregister"
)


def verify_app(app):
    with (app / "Contents/Info.plist").open("rb") as info:
        if plistlib.load(info)["CFBundleIdentifier"] != BUNDLE_ID:
            raise ValueError(f"Wrong application at {app}")
    subprocess.run(["codesign", "--verify", "--deep", "--strict", app], check=True)


def designated_requirement(app):
    details = subprocess.check_output(
        ["codesign", "-d", "-r-", app], stderr=subprocess.STDOUT, text=True
    )
    return next(line for line in details.splitlines() if line.startswith("designated => "))


def replace(source, target):
    if not os.path.lexists(target):
        source.rename(target)
        return
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renamex_np(os.fsencode(source), os.fsencode(target), 2):  # RENAME_SWAP
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error), target)


def install(source, destination):
    if destination.name != "MinionHub.app" or source == destination:
        raise ValueError("Choose a separate installation path ending in MinionHub.app.")
    verify_app(source)
    if source.is_symlink():
        if source.resolve() == destination and not destination.is_symlink():
            return
        raise ValueError(f"Unexpected link at {source}")
    if destination.is_symlink():
        if destination.resolve() != source:
            raise ValueError(f"Unexpected link at {destination}")
    elif destination.exists():
        verify_app(destination)
        if designated_requirement(source) != designated_requirement(destination):
            raise ValueError("The build and installed app have different signing identities.")

    with TemporaryDirectory(prefix=".minionhub-install-", dir=destination.parent) as stage:
        new_app = Path(stage) / destination.name
        subprocess.run(["ditto", source, new_app], check=True)
        verify_app(new_app)
        replace(new_app, destination)

    # Keep the build path usable without publishing two app bundles to Spotlight.
    with TemporaryDirectory(prefix=".minionhub-link-", dir=source.parent) as stage:
        link = Path(stage) / source.name
        link.symlink_to(destination, target_is_directory=True)
        replace(link, source)


if __name__ == "__main__":
    source, destination = map(lambda value: Path(value).expanduser().absolute(), sys.argv[1:])
    install(source, destination)
    subprocess.run([LAUNCH_SERVICES, "-f", destination], check=True)
    subprocess.run(["mdimport", "-i", destination], check=True)
    print(destination)
