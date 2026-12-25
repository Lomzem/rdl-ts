import { Properties, type PropertyValue } from "../map/index.js";
import type { SourceRange } from "../source/index.js";

export const unset: PropertyValue = Object.freeze({ state: "unset" });
/**
 * The initial properties of a field, in the order of the rules. Most components of a large map are
 * fields, and V8 makes an object with a fixed shape much faster than it can copy one and remove the
 * prototype of the copy.
 */
export class FieldProperties extends Properties {
  constructor(
    v: Readonly<Record<string, PropertyValue>>,
    name: PropertyValue,
    source: SourceRange,
    definition: SourceRange,
  ) {
    super(source, definition);
    this.name = name;
    this.desc = v.desc ?? unset;
    this.ispresent = v.ispresent ?? unset;
    this.donttest = v.donttest ?? unset;
    this.dontcompare = v.dontcompare ?? unset;
    this.hdl_path_slice = v.hdl_path_slice ?? unset;
    this.hdl_path_gate_slice = v.hdl_path_gate_slice ?? unset;
    this.sw = v.sw ?? unset;
    this.hw = v.hw ?? unset;
    this.fieldwidth = v.fieldwidth ?? unset;
    this.reset = v.reset ?? unset;
    this.next = v.next ?? unset;
    this.resetsignal = v.resetsignal ?? unset;
    this.hwenable = v.hwenable ?? unset;
    this.hwmask = v.hwmask ?? unset;
    this.enable = v.enable ?? unset;
    this.mask = v.mask ?? unset;
    this.haltenable = v.haltenable ?? unset;
    this.haltmask = v.haltmask ?? unset;
    this.incr = v.incr ?? unset;
    this.decr = v.decr ?? unset;
    this.we = v.we ?? unset;
    this.wel = v.wel ?? unset;
    this.hwset = v.hwset ?? unset;
    this.hwclr = v.hwclr ?? unset;
    this.swwe = v.swwe ?? unset;
    this.swwel = v.swwel ?? unset;
    this.incrvalue = v.incrvalue ?? unset;
    this.decrvalue = v.decrvalue ?? unset;
    this.incrwidth = v.incrwidth ?? unset;
    this.decrwidth = v.decrwidth ?? unset;
    this.incrsaturate = v.incrsaturate ?? unset;
    this.decrsaturate = v.decrsaturate ?? unset;
    this.saturate = v.saturate ?? unset;
    this.incrthreshold = v.incrthreshold ?? unset;
    this.decrthreshold = v.decrthreshold ?? unset;
    this.threshold = v.threshold ?? unset;
    this.swacc = v.swacc ?? unset;
    this.swmod = v.swmod ?? unset;
    this.singlepulse = v.singlepulse ?? unset;
    this.woclr = v.woclr ?? unset;
    this.woset = v.woset ?? unset;
    this.rclr = v.rclr ?? unset;
    this.rset = v.rset ?? unset;
    this.anded = v.anded ?? unset;
    this.ored = v.ored ?? unset;
    this.xored = v.xored ?? unset;
    this.counter = v.counter ?? unset;
    this.overflow = v.overflow ?? unset;
    this.underflow = v.underflow ?? unset;
    this.intr = v.intr ?? unset;
    this.sticky = v.sticky ?? unset;
    this.stickybit = v.stickybit ?? unset;
    this.paritycheck = v.paritycheck ?? unset;
    this.onread = v.onread ?? unset;
    this.onwrite = v.onwrite ?? unset;
    this.precedence = v.precedence ?? unset;
    this.encode = v.encode ?? unset;
  }
}
Object.setPrototypeOf(FieldProperties.prototype, null);
Reflect.deleteProperty(FieldProperties.prototype, "constructor");
Object.freeze(FieldProperties.prototype);
