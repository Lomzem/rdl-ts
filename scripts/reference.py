import json
import sys
from importlib.metadata import version
from pathlib import Path
from tempfile import TemporaryDirectory
from systemrdl import RDLCompileError, RDLCompiler
from systemrdl.messages import MessagePrinter, Severity
from systemrdl.rdltypes import NoValue
from systemrdl.node import AddressableNode, FieldNode, Node, RegNode, RootNode, SignalNode

if version("systemrdl-compiler") != "1.32.2":
    sys.exit("Expected systemrdl-compiler==1.32.2")

def path(node):
    names = []
    while not isinstance(node, RootNode):
        names.append(node.inst_name)
        node = node.parent
    return ".".join(reversed(names))

class Errors(MessagePrinter):
    def __init__(self):
        self.errors = []

    def print_message(self, severity, text, src_ref):
        if severity >= Severity.ERROR:
            self.errors.append(text)

def compile_design(source):
    printer = Errors()
    compiler = RDLCompiler(message_printer=printer)
    try:
        if isinstance(source, str):
            with TemporaryDirectory() as directory:
                path = Path(directory) / "design.rdl"
                path.write_text(source, encoding="utf-8")
                compiler.compile_file(str(path))
            return records_of(compiler.elaborate(top_def_name="top"))
        compiler.compile_file(source["path"], incl_search_paths=source["search"])
        return records_of(compiler.elaborate())
    except RDLCompileError as error:
        return {"errors": printer.errors or [str(error)]}

def records_of(root):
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
            record["sw"] = node.get_property("sw").name
            record["hw"] = node.get_property("hw").name
            reset_signal = node.get_property("resetsignal")
            if isinstance(reset_signal, SignalNode):
                record["resetsignal"] = path(reset_signal)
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
            if value is not None and not isinstance(value, Node):
                record[prop] = " ".join(value.split()) if prop == "desc" else json.dumps(value, separators=(",", ":")) if isinstance(value, list) else str(value)
        records.append(record)
    return records

print(json.dumps([compile_design(text) for text in json.load(sys.stdin)]))
