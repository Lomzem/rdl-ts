import json
import sys
from concurrent.futures import ProcessPoolExecutor
from importlib.metadata import version
from pathlib import Path
from tempfile import TemporaryDirectory
import systemrdl.compiler
from systemrdl import RDLCompileError, RDLCompiler
from systemrdl.ast.ast_node import ASTNode
from systemrdl.component import Reg
from systemrdl.core.ComponentVisitor import ComponentVisitor
from systemrdl.core.elaborate import StructuralPlacementListener
from systemrdl.messages import MessagePrinter, Severity
from systemrdl.rdltypes import NoValue, PropertyReference, is_user_enum
from systemrdl.node import (
    AddressableNode, AddrmapNode, FieldNode, MemNode, Node, RegfileNode, RegNode, RootNode, SignalNode,
)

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

class Placement(StructuralPlacementListener):
    """Notes which places the source gives, before the reference fills in the others."""
    def enter_AddressableComponent(self, node):
        node.inst.explicit_stride = node.inst.array_stride is not None

    def resolve_addresses(self, node, is_bridge=False):
        for child in node.children(skip_not_present=False):
            if isinstance(child, AddressableNode):
                child.inst.explicit_address = child.inst.addr_offset is not None
        super().resolve_addresses(node, is_bridge)

systemrdl.compiler.StructuralPlacementListener = Placement

apply_local_properties = ComponentVisitor.apply_local_properties
assign_local_property = ComponentVisitor.visitLocal_property_assignment

def enums_in(names):
    """What the current place can name."""
    known = {}
    for scope in reversed(names.type_ns_stack):
        for name in scope:
            known.setdefault(name, names.lookup_type(name))
    return " ".join(
        f"{name}:" + ",".join(f"{m.name}={m.value}" for m in type_)
        for name, type_ in known.items() if is_user_enum(type_)
    )

def note_and_assign(self, ctx):
    """Notes what an `encode` of the component itself can name."""
    if ctx.encode_prop_assign() is not None and ctx.DEFAULT_kw() is None:
        self.component.known_enums = enums_in(self.compiler.namespace)
    assign_local_property(self, ctx)

def note_and_apply(self):
    """Notes what the end of a body can name, and which width a register without one gets there."""
    names = self.compiler.namespace
    if not hasattr(self.component, "known_enums"):
        self.component.known_enums = enums_in(names)
    names.enter_scope()
    self.component.register_width = names.get_default_properties(Reg).get("regwidth", (None, 32))[1]
    names.exit_scope()
    apply_local_properties(self)

ComponentVisitor.apply_local_properties = note_and_apply
ComponentVisitor.visitLocal_property_assignment = note_and_assign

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
    except Exception as error:
        return {"crash": repr(error)}

RIVALS = {
    FieldNode: (
        "onread onwrite counter intr sticky stickybit we wel swwe swwel incrsaturate incrthreshold "
        "incrvalue incrwidth decrvalue decrwidth hwenable hwmask enable mask haltenable haltmask"
    ).split(),
    SignalNode: ["sync", "async", "activehigh", "activelow"],
    AddrmapNode: ["bigendian", "littleendian", "msb0", "lsb0", "rsvdset", "rsvdsetX"],
}
# The reference derives a default for each of these.
EXPLICIT = {"incrvalue", "incrwidth", "decrvalue", "decrwidth"}

def text_of(value):
    if isinstance(value, Node):
        return path(value)
    if isinstance(value, PropertyReference):
        return f"{path(value.node)}->{value.name}"
    if isinstance(value, bool):
        return str(value).lower()
    return getattr(value, "name", None) or str(value)

def records_of(root):
    records = []
    for node in root.descendants(unroll=False):
        record = {"path": path(node)}
        if isinstance(node, AddressableNode):
            record["address"] = str(node.raw_absolute_address)
            record["size"] = str(node.size)
            record["explicitAddress"] = str(getattr(node.inst, "explicit_address", False)).lower()
            record["explicitStride"] = str(node.inst.explicit_stride).lower()
            if node.inst.addr_align is not None:
                record["alignment"] = str(node.inst.addr_align)
            if node.array_dimensions:
                record["dimensions"] = ",".join(map(str, node.array_dimensions))
                record["stride"] = str(node.array_stride)
        if isinstance(node, (AddrmapNode, MemNode, RegfileNode)):
            width = node.inst.original_def.register_width
            if isinstance(width, ASTNode):
                width = width.get_value(assignee_node=node)
            record["defaultRegWidth"] = str(int(width))
        if isinstance(node, RegNode):
            record["virtual"] = str(node.is_virtual).lower()
            if node.is_alias:
                record["aliasTarget"] = path(node.alias_primary)
        for prop in RIVALS.get(type(node), ()):
            if prop in EXPLICIT and prop not in node.list_properties():
                continue
            value = node.get_property(prop)
            if value is not None and value is not False:
                record[prop] = text_of(value)
        if isinstance(node, FieldNode):
            record["enums"] = node.inst.original_def.known_enums
            if node.get_property("intr"):
                record["intr"] = node.get_property("intr type").name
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

if __name__ == "__main__":
    with ProcessPoolExecutor() as pool:
        results = list(pool.map(compile_design, json.load(sys.stdin), chunksize=32))
    print(json.dumps(results))
