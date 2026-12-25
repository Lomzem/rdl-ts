import json
import sys
from importlib.metadata import version
from pathlib import Path
from tempfile import TemporaryDirectory
from systemrdl import RDLCompiler
from systemrdl.rdltypes import NoValue
from systemrdl.node import AddressableNode, FieldNode, RegNode, RootNode

if version("systemrdl-compiler") != "1.32.2":
    sys.exit("Expected systemrdl-compiler==1.32.2")

def path(node):
    names = []
    while not isinstance(node, RootNode):
        names.append(node.inst_name)
        node = node.parent
    return ".".join(reversed(names))

def compile_design(text):
    compiler = RDLCompiler()
    with TemporaryDirectory() as directory:
        source = Path(directory) / "design.rdl"
        source.write_text(text, encoding="utf-8")
        compiler.compile_file(str(source))
    root = compiler.elaborate(top_def_name="top")
    records = []
    for node in root.descendants(unroll=False):
        record = {"path": path(node)}
        if isinstance(node, AddressableNode):
            record["address"] = str(node.raw_absolute_address)
            record["size"] = str(node.size)
            if node.array_dimensions:
                record["dimensions"] = ",".join(map(str, node.array_dimensions))
                record["stride"] = str(node.array_stride)
        if isinstance(node, RegNode):
            record["virtual"] = str(node.is_virtual).lower()
            if node.is_alias:
                record["aliasTarget"] = path(node.alias_primary)
        if isinstance(node, FieldNode):
            encoding = node.get_property("encode")
            if encoding is not None:
                record["encode"] = ",".join(f"{m.name}={m.value}" for m in encoding)
            record["lsb"] = str(node.lsb)
            record["msb"] = str(node.msb)
        available = node.list_properties(list_all=True)
        if "flag_p" in node.list_properties():
            assert node.get_property("flag_p") is NoValue
            record["flag_p"] = "unset"
        if "p" in node.list_properties():
            record["p"] = node.get_property("p").name
        for prop in ("reset", "owner", "count", "desc"):
            if prop not in available:
                continue
            value = node.get_property(prop)
            if value is not None:
                record[prop] = json.dumps(value, separators=(",", ":")) if isinstance(value, list) else str(value)
        records.append(record)
    return records

print(json.dumps([compile_design(text) for text in json.load(sys.stdin)]))
