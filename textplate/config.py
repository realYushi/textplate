"""Move a design between the CLI's `Config` and the web app's config object.

The CLI and the web app implement the same generator twice, once in Python and
once in JavaScript, and their configs were never interchangeable: the web side
stores camelCase, the CLI snake_case, so a JSON written by one was read by the
other as "no fields known, use the defaults" and silently produced a different
keychain. This is the Python half of the bridge; `web/core.js` holds the other,
and `tests/test_config_map.py` fails if the two disagree.

Two differences are NOT a case change, and both are handled by name rather than
by pattern:

* `ring_slot`. The web app stores the slot's length in **millimetres**, the CLI
  a **multiple of `ring_hole`** (default 1.5, i.e. 6 mm on a 4 mm hole). Copying
  the number across turns a 7 mm web slot into 28 mm, and 1.5 the other way into
  a sliver.
* Six keys exist on one side only (see PY_ONLY / WEB_ONLY). Dropping them is the
  only correct option, so they are dropped loudly.
"""

from __future__ import annotations

import re
from dataclasses import fields

from .model import Config, _fold_legacy_icon, icon_slots

# Keys only one side has. Data, not prose, so the test can check that between
# them these two tuples account for every real difference.
PY_ONLY = ("name", "out_dir", "preview")
WEB_ONLY = (
    "scaleHole",
    "scaleMode",
    "targetAxis",
    "targetH",
    "targetWidth",
    "targetZ",
)

# What to do instead, so an ignored key comes with the flag to reach for.
_WEB_ONLY_HINT = {
    "targetWidth": "use --max-width for an upper bound",
    "targetH": "use --max-width for an upper bound",
    "targetZ": "no CLI equivalent",
    "targetAxis": "no CLI equivalent",
    "scaleMode": "the CLI always scales every millimetre input",
    "scaleHole": "the CLI always scales the hole with --scale",
}


def camel(name: str) -> str:
    head, *rest = name.split("_")
    return head + "".join(w[:1].upper() + w[1:] for w in rest)


def snake(name: str) -> str:
    return re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", name).lower()


def to_web(cfg: Config) -> dict:
    """A `Config` as the object the web app stores, ready to hand to it."""
    out = {}
    for f in fields(Config):
        if f.name in PY_ONLY:
            continue
        value = getattr(cfg, f.name)
        out[camel(f.name)] = value
    out["icons"] = {side: str(v or "") for side, v in icon_slots(cfg).items()}
    # mm, not a multiple: see the module docstring.
    out["ringSlot"] = round(cfg.ring_hole * cfg.ring_slot, 6)
    # The web-only fields, at their web defaults, so the object is complete
    # rather than something the web side has to patch.
    out.update(scaleMode="object", scaleHole=True, targetAxis="w",
               targetWidth=0, targetH=0, targetZ=0)
    return out


def _migrate_mode(out: dict, notes: list[str]) -> None:
    """Drop the retired `floating` mode from a config that still says it.

    Removed rather than kept as a fourth valid mode: it produced a part with no
    plate, so "plate margin", "plate height", the magnets and the keyring tab
    were all silently inert in it — four controls that look live and do nothing.
    A design saved in that mode is a shape this program no longer makes, and
    raising to `raised` is the nearest thing it does make. Saying so in a note
    is the difference between a migration and a surprise.
    """
    if out.get("mode") == "floating":
        out["mode"] = "raised"
        notes.append("mode 'floating' was removed — using 'raised'")


def _migrate_size_auto(out: dict, notes: list[str]) -> None:
    """Drop the retired `size_auto` flag, keeping the design it described.

    The flag meant "one size for every line". Now that it is gone, the two
    sliders are always both read, so a config that asked for one size would
    quietly grow its second line from `size_line1` to the stored
    `size_line2` — a different keychain, with no error to notice.
    Copying the first line's size into the second keeps the shape exactly as
    the author saw it.
    """
    if "size_auto" not in out:
        return
    if out.pop("size_auto"):
        out["size_line2"] = out.get("size_line1", Config.size_line1)
        notes.append("size_auto was removed — both lines use size_line1")


def from_web(data: dict, notes: list[str] | None = None) -> Config:
    """Read a config the web app wrote, folding it onto `Config`.

    Unknown keys are dropped. The web-only ones come with a note naming the
    flag to use instead, because "my 50 mm width was ignored" is otherwise a
    silent surprise.
    """
    if not isinstance(data, dict):
        raise ValueError("config must be a JSON object")
    notes = notes if notes is not None else []
    known = {f.name for f in fields(Config)}
    out: dict = {}
    for key, value in data.items():
        if key in WEB_ONLY:
            hint = _WEB_ONLY_HINT.get(key)
            notes.append(f"{key} has no CLI field" + (f" ({hint})" if hint else ""))
            continue
        name = snake(key)
        # `size_auto` is no longer a field, so the `known` filter below would
        # drop it before the migration could read it. Let it through to be
        # folded into `size_line2` instead of silently changing the design.
        if name == "size_auto":
            out[name] = value
            continue
        if name not in known:
            notes.append(f"ignored unknown key {key!r}")
            continue
        out[name] = value

    # Slot length arrives in mm; the CLI wants a multiple of the hole diameter.
    # A hole of 0 is an error, not a cue to fall back to the default: `or` would
    # do exactly that here, quietly dividing by 4 instead of refusing.
    # The multiple is left at full float precision on purpose. It is a ratio,
    # not a distance, so rounding it here costs accuracy for nothing and shows
    # up as a slot a few nanometres short after a round trip.
    if "ring_slot" in out:
        hole = out.get("ring_hole")
        hole = Config.ring_hole if hole is None else float(hole)
        if hole > 0:
            out["ring_slot"] = float(out["ring_slot"]) / hole
        else:
            notes.append("ring_slot ignored: ring_hole is 0")
            out.pop("ring_slot")

    out = _fold_legacy_icon(out)
    if isinstance(out.get("icons"), dict):
        out["icons"] = dict(out["icons"])
    _migrate_mode(out, notes)
    _migrate_size_auto(out, notes)
    return Config(**out)


def looks_like_web(data: dict) -> bool:
    """True when a config was written by the web app rather than the CLI.

    Decided by key SPELLING, not a version field: only the web side emits
    camelCase, only the CLI emits snake_case. A file with neither an underscore
    nor an uppercase letter is ambiguous (an empty object, say) and is treated
    as a CLI config, the format that tolerates missing keys.
    """
    if not isinstance(data, dict):
        return False
    for key in data:
        if not isinstance(key, str):
            continue
        if "_" in key:
            return False
        if any(c.isupper() for c in key):
            return True
    return False


def load_data(data: dict, notes: list[str] | None = None) -> Config:
    """A config dict in EITHER spelling, as a `Config`.

    The single place the two formats are told apart. Every reader — `Config.load`
    on disk, the `textplate config` subcommand, tests — goes through here, so a
    caller can never be the one that picks the wrong converter and quietly
    divides a millimetre slot by the hole diameter a second time.
    """
    if not isinstance(data, dict):
        raise ValueError("config must be a JSON object")
    if looks_like_web(data):
        return from_web(data, notes)
    known = {f.name for f in fields(Config)}
    notes = notes if notes is not None else []
    # Migrate BEFORE filtering to fields: a retired key such as `size_auto` is no
    # longer a field, so filtering first would drop it and the migration would
    # have nothing to read — which is how case 1 slipped through a test.
    folded = _fold_legacy_icon(data)
    _migrate_mode(folded, notes)
    _migrate_size_auto(folded, notes)
    out = {k: v for k, v in folded.items() if k in known}
    return Config(**out)
