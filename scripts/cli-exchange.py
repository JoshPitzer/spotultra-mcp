"""Project a reviewed CLI corpus checkout into the standalone MCP package."""

import argparse
import json
import os
from pathlib import Path
import re

import yaml


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "packages/servers/cli/config/shared/exchange.json"


class UniqueLoader(yaml.SafeLoader):
    def construct_mapping(self, node, deep=False):
        mapping = super().construct_mapping(node, deep)
        if len(mapping) != len(node.value):
            raise ValueError(f"Duplicate YAML key at {node.start_mark}")
        return mapping


def read(path):
    return yaml.load(path.read_text(encoding="utf-8"), Loader=UniqueLoader)


def identifier(value):
    if (not isinstance(value, str) or not re.fullmatch("[A-Za-z_][A-Za-z_0-9]*", value)
            or value in ("__proto__", "prototype", "constructor")):
        raise ValueError(f"Invalid exchange identifier {value!r}")
    return value


def select(mapping, names):
    return {name: identifier(mapping[name]) for name in names.split()}


def wire(mapping, names):
    # The compiled handlers and the MCP input schemas still own the allowed names.
    fields = select(mapping, names)
    if any(name != value for name, value in fields.items()):
        raise ValueError(f"Unsupported CLI protocol names in {names}")
    return fields


def segment(value):
    if (not isinstance(value, str) or not re.fullmatch(r"[.a-zA-Z0-9_-]+", value)
            or value.startswith("..") or value.endswith(".")):
        raise ValueError(f"Unsafe CLI layout segment {value!r}")
    return value


def location(parts):
    if not isinstance(parts, list) or not parts:
        raise ValueError("Expected a CLI location with at least one segment")
    return [segment(part) for part in parts]


def project(cli):
    tools = read(cli / "exchange/tools.yaml")
    layout = read(cli / "exchange/layout.yaml")
    kinds = read(cli / "exchange/kinds.yaml")
    notebook = read(cli / "profiling-kit/notebook.yaml")
    arguments = wire(tools["arguments"], "workspace item type display_name capacity path name")
    for tool, names in [
        ("deploy", "payload"), ("bind", "bindings"), ("refresh", "full_tables"),
        ("queries", "clear queries"), ("shortcut", "target"), ("job", "parameters exclusive"),
    ]:
        arguments.update(wire(tools["requests"][tool], names))
    if tools["requests"]["write_file"]["payload"] != arguments["payload"]:
        raise ValueError("Deploy and upload payload names disagree")
    downloads = layout["downloads"]
    work = layout["work"]
    item_keys = "model report deploy data_sources item_connections bindings history schedule refresh_runs shape job file"
    items = {key: location(layout["item"][key]) for key in item_keys.split()}
    if len(set(map(tuple, items.values()))) != len(items):
        raise ValueError("Overlapping CLI item paths")
    return {
        "arguments": arguments,
        "controls": wire(tools["controls"], "subject run_id start_token step hold_seconds"),
        "statuses": wire(tools["statuses"], "completed running failed uncertain"),
        "workspace": select(tools["workspace"], "id name state active normalization"),
        "values": wire(tools["values"], "item_id created url matches capacities"),
        "kinds": select(kinds, "semantic_model report discovery probe profiling_lakehouse profiling_notebook profiling_pipeline"),
        "notebook_format": identifier(notebook["format"]),
        "members": select(layout["members"], "workspace_name report_url report_id"),
        "definition_part": select(layout["definition_part"], "path payload payload_type inline"),
        "layout": {
            "work_folder": segment(layout["project_paths"]["work"]),
            "payload_folder": segment(work["payload"]),
            "run_folder": segment(work["run"]),
            "json_extension": segment(work["extension"]),
            "workspace_file": segment(downloads["workspace"]),
            "queries_folder": segment(downloads["queries"]),
            "item": items,
            "payload_parts": {
                "manifest": segment(layout["stored_item"]["manifest"]),
                **select(layout["stored_item"], "parts path file"),
            },
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("build", "check"))
    parser.add_argument("--corpus", type=Path, default=os.getenv("SPOTULTRA_TEST_CORPUS_ROOT") or ROOT.parent / "spotultra-corpus")
    args = parser.parse_args()
    data = project(args.corpus / "cli")
    content = (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    if args.mode == "build":
        OUTPUT.write_bytes(content)
    elif not OUTPUT.is_file() or OUTPUT.read_bytes() != content:
        raise SystemExit("CLI exchange config is stale. Run python3 scripts/cli-exchange.py build with the reviewed corpus checkout.")


if __name__ == "__main__":
    main()
