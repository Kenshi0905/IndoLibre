/**
 * Wheel gear by USB id: what each device is (a base, pedals, a shifter, a rim on its own USB…), what mode its id means
 * and, where its maker or open-source drivers document them, its buttons and pedal axes. Auto-setup uses it to bind
 * steering only on a base, to pick a base's drive defaults, to pre-bind paddles and the D-pad, and to bind pedals the
 * first time they are pressed (device-input.ts). Force feedback keeps its own tables (wheel-support.ts).
 *
 * docs/WHEEL-HARDWARE.md has the sources and how sure each fact is. A layout (buttons, pedals) is listed only where two
 * sources agree or the maker documents it; a device known from one report gets at most its kind, which only decides
 * whether it may steer.
 *
 * Numbers are the Gamepad API's, 0-based, as Chrome and Edge on Windows and macOS give them: a HID axis at index
 * (usage − 0x30), so X 0, Y 1, Z 2, Rx 3, Ry 4, Rz 5, Slider 6, the hat switch 9 (Chromium device/gamepad,
 * raw_input_gamepad_device_win.cc and gamepad_device_mac.mm), and DirectInput button n at n − 1, the first 32 only.
 */
import type { PadAction } from "./bindings";

/** Only a base steers. Pedals, shifters, handbrakes, a rim on its own USB and accessories never do; flight gear is no wheel gear */
export type DeviceKind = "base" | "pedals" | "handbrake" | "shifter" | "rim" | "accessory" | "flight";
/**
 * Which of its ids the device shows: "pc" its own; "compatible" one standing in for another device; "console" a
 * PlayStation or Xbox mode; "startup" the id it shows until its driver switches it. Layouts apply on "pc" ids only
 */
export type DeviceMode = "pc" | "compatible" | "console" | "startup";

/** Pedal axes (Gamepad API indices) and the end of its axis a released pedal rests at */
export interface PedalLayout {
  throttle: number;
  brake: number;
  /** null: no documented clutch axis */
  clutch: number | null;
  rest: -1 | 1;
}

export interface KnownDevice {
  vendorId: number;
  productId: number;
  name: string;
  kind: DeviceKind;
  mode: DeviceMode;
  /** A base's drive, for its dead zone and filter defaults; unset: told by its name, as for an unlisted wheel */
  drive?: "direct_drive" | "belt_gear";
  /** Buttons pre-bound on first setup, by action */
  buttons?: Partial<Record<PadAction, number>>;
  /** Its D-pad is a POV hat switch: the four directions pre-bind to the MFD (up / down the dial, left / right its value) */
  hatDpad?: boolean;
  /** Pedal axes, bound the first time each pedal is pressed */
  pedals?: PedalLayout;
}

type Row = Omit<KnownDevice, "vendorId">;
const brand = (vendorId: number, rows: readonly Row[]): KnownDevice[] => rows.map((r) => ({ vendorId, ...r }));

// ---- MOZA: MOZA's integration notes (Dec 2026) ----

export const MOZA_VENDOR_ID = 0x346e;

/**
 * The shift paddles on a MOZA base, whichever rim is on it: DirectInput 13 (left) and 14 (right) on every rim MOZA's
 * button maps cover (CS, GS, RS, FSR, ES, KS); #233 saw the R3's on 12 and 13
 */
export const MOZA_PADDLE_BUTTONS = { shiftDown: 12, shiftUp: 13 } as const;
/**
 * The left D-pad on the same rims: DirectInput 5 up, 6 right, 7 down, 8 left. `press` is button 1: the D-pad's own
 * push on the CS, GS, RS, FSR and KS, the A button on the ES
 */
export const MOZA_DPAD_BUTTONS = { up: 4, right: 5, down: 6, left: 7, press: 0 } as const;
/**
 * A base with pedals plugged into it: throttle Z, brake Rz, clutch Slider (Y, Rx and Ry carry the rim's clutch
 * paddles, Dial a handbrake). CRP and SR-P pedals on their own USB: throttle Rx, brake Ry, clutch Rz. All rest at the
 * axis minimum
 */
export const MOZA_BASE_PEDAL_AXES: PedalLayout = { throttle: 2, brake: 5, clutch: 6, rest: -1 };
export const MOZA_PEDAL_SET_AXES: PedalLayout = { throttle: 3, brake: 4, clutch: 5, rest: -1 };

const MOZA_RIM: KnownDevice["buttons"] = {
  shiftDown: MOZA_PADDLE_BUTTONS.shiftDown,
  shiftUp: MOZA_PADDLE_BUTTONS.shiftUp,
  mfdUp: MOZA_DPAD_BUTTONS.up,
  mfdNext: MOZA_DPAD_BUTTONS.right,
  mfdDown: MOZA_DPAD_BUTTONS.down,
  mfdPrev: MOZA_DPAD_BUTTONS.left,
  mfdPage: MOZA_DPAD_BUTTONS.press,
};
const mozaBase = (productId: number, name: string, mode: DeviceMode): Row => ({
  productId,
  name,
  kind: "base",
  mode,
  drive: "direct_drive",
  ...(mode === "pc" ? { buttons: MOZA_RIM, pedals: MOZA_BASE_PEDAL_AXES } : {}),
});

/**
 * A few MOZA ids are shared: the R16, R21, R21 Ultra and R25 Ultra all use 0x0000 and 0x0010 (the R21 and the Ultras
 * also 0x0019), and both pedal sets 0x0011 in compatibility mode
 */
export const MOZA_DEVICES: readonly KnownDevice[] = brand(MOZA_VENDOR_ID, [
  mozaBase(0x0000, "R16, R21, R21 Ultra or R25 Ultra", "pc"),
  mozaBase(0x0010, "R16, R21, R21 Ultra or R25 Ultra", "compatible"),
  mozaBase(0x0018, "R16", "console"),
  mozaBase(0x0019, "R21, R21 Ultra or R25 Ultra", "console"),
  mozaBase(0x0002, "R9", "pc"),
  mozaBase(0x0012, "R9", "compatible"),
  mozaBase(0x001a, "R9", "console"),
  mozaBase(0x0004, "R5", "pc"),
  mozaBase(0x0014, "R5", "compatible"),
  mozaBase(0x001b, "R5", "console"),
  mozaBase(0x0005, "R3", "pc"),
  mozaBase(0x0015, "R3", "compatible"),
  mozaBase(0x0017, "R3", "console"),
  mozaBase(0x0006, "R12", "pc"),
  mozaBase(0x0016, "R12", "compatible"),
  mozaBase(0x001c, "R12", "console"),
  { productId: 0x0001, name: "CRP Pedals", kind: "pedals", mode: "pc", pedals: MOZA_PEDAL_SET_AXES },
  { productId: 0x0003, name: "SR-P Pedals", kind: "pedals", mode: "pc", pedals: MOZA_PEDAL_SET_AXES },
  { productId: 0x0011, name: "CRP or SR-P Pedals", kind: "pedals", mode: "compatible" },
  // The notes give no axes for the mBooster
  { productId: 0x0008, name: "mBooster", kind: "pedals", mode: "pc" },
  { productId: 0x0013, name: "mBooster", kind: "pedals", mode: "compatible" },
  { productId: 0x001f, name: "Handbrake", kind: "handbrake", mode: "pc" },
  { productId: 0x001e, name: "H Shifter", kind: "shifter", mode: "pc" },
  { productId: 0x0023, name: "S Shifter", kind: "shifter", mode: "pc" },
  { productId: 0x0020, name: "Universal Hub", kind: "accessory", mode: "pc" },
  { productId: 0x0021, name: "E-Stop", kind: "accessory", mode: "pc" },
  { productId: 0x0024, name: "Switches", kind: "accessory", mode: "pc" },
  { productId: 0x0025, name: "CM2 Digital Dash", kind: "accessory", mode: "pc" },
  { productId: 0x1000, name: "AB9", kind: "flight", mode: "pc" },
  { productId: 0x1080, name: "AB9", kind: "flight", mode: "console" },
  { productId: 0x1002, name: "AB6", kind: "flight", mode: "pc" },
  { productId: 0x1082, name: "AB6", kind: "flight", mode: "console" },
]);

// ---- Logitech: Linux hid-ids.h / hid-lg4ff / hid-logitech-hidpp, new-lg4ff, hardware captures (RS50 / G PRO / G923
// driver, G920 Mac driver) and browser overlays reading the Gamepad API ----

const LOGITECH = 0x046d;
/** G29 and G923 for PlayStation: Cross, Square, Circle, Triangle, right / left paddle, Share, Options */
const LOGITECH_PS_RIM: KnownDevice["buttons"] = { boost: 0, aero: 1, mfdPage: 2, camera: 3, shiftUp: 4, shiftDown: 5, restart: 8, pause: 9 };
/** G920 and G923 for Xbox: A, B, X, Y, right / left paddle, Menu, View */
const LOGITECH_XBOX_RIM: KnownDevice["buttons"] = { boost: 0, mfdPage: 1, aero: 2, camera: 3, shiftUp: 4, shiftDown: 5, pause: 6, restart: 7 };
/** G PRO and RS50: A, X, B, Y, right / left paddle, View, Menu (X before B, unlike the G920) */
const LOGITECH_PRO_RIM: KnownDevice["buttons"] = { boost: 0, aero: 1, mfdPage: 2, camera: 3, shiftUp: 4, shiftDown: 5, restart: 8, pause: 9 };
/** The G25, G27 and Driving Force GT: their buttons past the paddles differ */
const LOGITECH_PADDLES: KnownDevice["buttons"] = { shiftUp: 4, shiftDown: 5 };
/** Raw HID, as the browser reads it: Logitech's Windows driver shows games another layout through DirectInput */
const G29_PEDALS: PedalLayout = { throttle: 2, brake: 5, clutch: 1, rest: 1 };
const G920_PEDALS: PedalLayout = { throttle: 1, brake: 2, clutch: 5, rest: 1 };
const G_PRO_PEDALS: PedalLayout = { throttle: 3, brake: 4, clutch: 5, rest: -1 };

export const LOGITECH_DEVICES: readonly KnownDevice[] = brand(LOGITECH, [
  { productId: 0xc24f, name: "G29", kind: "base", mode: "pc", drive: "belt_gear", buttons: LOGITECH_PS_RIM, hatDpad: true, pedals: G29_PEDALS },
  { productId: 0xc266, name: "G923 for PlayStation (PC mode)", kind: "base", mode: "pc", drive: "belt_gear", buttons: LOGITECH_PS_RIM, hatDpad: true, pedals: G29_PEDALS },
  { productId: 0xc260, name: "G29 (PS4 mode)", kind: "base", mode: "console", drive: "belt_gear" },
  { productId: 0xc267, name: "G923 for PlayStation (PlayStation mode)", kind: "base", mode: "console", drive: "belt_gear" },
  { productId: 0xc262, name: "G920", kind: "base", mode: "pc", drive: "belt_gear", buttons: LOGITECH_XBOX_RIM, hatDpad: true, pedals: G920_PEDALS },
  { productId: 0xc26e, name: "G923 for Xbox", kind: "base", mode: "pc", drive: "belt_gear", buttons: LOGITECH_XBOX_RIM, hatDpad: true, pedals: G920_PEDALS },
  { productId: 0xc268, name: "G PRO (PlayStation / PC)", kind: "base", mode: "pc", drive: "direct_drive", buttons: LOGITECH_PRO_RIM, hatDpad: true, pedals: G_PRO_PEDALS },
  { productId: 0xc272, name: "G PRO (Xbox / PC), or an RS50 in compatibility mode", kind: "base", mode: "pc", drive: "direct_drive", buttons: LOGITECH_PRO_RIM, hatDpad: true, pedals: G_PRO_PEDALS },
  { productId: 0xc276, name: "RS50", kind: "base", mode: "pc", drive: "direct_drive", buttons: LOGITECH_PRO_RIM, hatDpad: true, pedals: G_PRO_PEDALS },
  { productId: 0xc269, name: "G PRO (PlayStation mode)", kind: "base", mode: "console", drive: "direct_drive" },
  { productId: 0xc274, name: "RS50 (PlayStation mode)", kind: "base", mode: "console", drive: "direct_drive" },
  { productId: 0xc275, name: "RS50", kind: "base", mode: "startup", drive: "direct_drive" },
  { productId: 0xc299, name: "G25", kind: "base", mode: "pc", drive: "belt_gear", buttons: LOGITECH_PADDLES, hatDpad: true },
  { productId: 0xc29b, name: "G27", kind: "base", mode: "pc", drive: "belt_gear", buttons: LOGITECH_PADDLES, hatDpad: true },
  { productId: 0xc29a, name: "Driving Force GT", kind: "base", mode: "pc", drive: "belt_gear", buttons: LOGITECH_PADDLES, hatDpad: true },
  { productId: 0xc298, name: "Driving Force Pro", kind: "base", mode: "pc", drive: "belt_gear" },
  // Any classic wheel before G HUB or a driver switches it: paddles swapped, both pedals on one axis
  { productId: 0xc294, name: "Driving Force, or a wheel in compatibility mode", kind: "base", mode: "compatible", drive: "belt_gear" },
  { productId: 0xc295, name: "MOMO Force", kind: "base", mode: "pc", drive: "belt_gear" },
  { productId: 0xca03, name: "MOMO Racing", kind: "base", mode: "pc", drive: "belt_gear" },
  { productId: 0xca04, name: "Formula Vibration Feedback", kind: "base", mode: "pc", drive: "belt_gear" },
  { productId: 0xc293, name: "WingMan Formula Force GP", kind: "base", mode: "pc", drive: "belt_gear" },
  { productId: 0xc29c, name: "Speed Force Wireless", kind: "base", mode: "pc", drive: "belt_gear" },
  { productId: 0xc26a, name: "G PRO Racing Pedals", kind: "pedals", mode: "pc" },
  { productId: 0xc273, name: "G Racing Adapter", kind: "accessory", mode: "pc" },
  { productId: 0xc26b, name: "RS Shifter", kind: "shifter", mode: "pc" },
  { productId: 0xc278, name: "RS Shifter & Handbrake", kind: "shifter", mode: "pc" },
]);

// ---- Thrustmaster: Linux hid-thrustmaster, hid-tmff2, hid-tminit, tmdrv, t150_driver, oversteer, hardware captures ----

const THRUSTMASTER = 0x044f;
/** Every Thrustmaster base on its own id: left paddle 0, right paddle 1, whichever rim */
const TM_PADDLES: KnownDevice["buttons"] = { shiftDown: 0, shiftUp: 1 };
/** Pedals plugged into the base: brake Y, throttle Rz, clutch Slider, released at the axis maximum */
const TM_PEDALS: PedalLayout = { throttle: 5, brake: 1, clutch: 6, rest: 1 };
const tmBase = (productId: number, name: string, { pedals = true, belt = true } = {}): Row => ({
  productId,
  name,
  kind: "base",
  mode: "pc",
  ...(belt ? { drive: "belt_gear" as const } : {}),
  buttons: TM_PADDLES,
  hatDpad: true,
  ...(pedals ? { pedals: TM_PEDALS } : {}),
});

export const THRUSTMASTER_DEVICES: readonly KnownDevice[] = brand(THRUSTMASTER, [
  tmBase(0xb669, "TX"),
  tmBase(0xb677, "T150"),
  tmBase(0xb67f, "TMX"),
  tmBase(0xb66e, "T300RS or T-GT II"),
  tmBase(0xb66f, "T300RS (F1 / advanced mode)"),
  tmBase(0xb65e, "T500RS"),
  tmBase(0xb684, "T-GT or T-GT II"),
  tmBase(0xb689, "TS-PC Racer"),
  // Its brake and clutch axes are reported both ways round
  tmBase(0xb692, "TS-XW", { pedals: false }),
  // "Advanced Mode Racer": a T248 or T128 on PC, or any base in Advanced mode with an SF1000 or Hypercar rim (the
  // direct-drive T818 reportedly too), so the table leaves its drive to the force-feedback tables, as before
  tmBase(0xb696, "T248, T128, or a base in Advanced mode", { belt: false }),
  { productId: 0xb66d, name: "T300RS (PS4 mode)", kind: "base", mode: "console", drive: "belt_gear" },
  { productId: 0xb69d, name: "T248 (PlayStation mode)", kind: "base", mode: "console", drive: "belt_gear" },
  { productId: 0xb67e, name: "TMX (Xbox mode)", kind: "base", mode: "console", drive: "belt_gear" },
  { productId: 0xb65d, name: "Thrustmaster FFB Wheel", kind: "base", mode: "startup", drive: "belt_gear" },
  { productId: 0xb664, name: "TX", kind: "base", mode: "startup", drive: "belt_gear" },
  { productId: 0xb691, name: "TS-XW", kind: "base", mode: "startup", drive: "belt_gear" },
  { productId: 0xb688, name: "TS-PC Racer", kind: "base", mode: "startup", drive: "belt_gear" },
  { productId: 0xb69c, name: "Thrustmaster wheel (likely a T128)", kind: "base", mode: "startup", drive: "belt_gear" },
  { productId: 0xb6a1, name: "T598", kind: "base", mode: "pc", drive: "direct_drive" },
  { productId: 0xb662, name: "T500RS with F1 wheel", kind: "base", mode: "pc", drive: "belt_gear" },
  { productId: 0xb668, name: "T80", kind: "base", mode: "pc", drive: "belt_gear" },
  { productId: 0xb66a, name: "T80H", kind: "base", mode: "pc", drive: "belt_gear" },
  { productId: 0xb660, name: "TH8A or TH8S shifter", kind: "shifter", mode: "pc" },
  { productId: 0xb695, name: "TSS Handbrake", kind: "handbrake", mode: "pc" },
  { productId: 0xb371, name: "T-LCM Pedals", kind: "pedals", mode: "pc" },
  { productId: 0xb370, name: "T-LCM Pro Pedals", kind: "pedals", mode: "pc" },
  { productId: 0xb678, name: "Thrustmaster USB pedals", kind: "pedals", mode: "pc" },
]);

// ---- Fanatec: Linux hid-fanatecff, SDL, Fanatec's manuals ----

/** Fanatec bases in PC mode: R1, the right paddle, is button 5 and L1, the left, 6, whichever rim; the D-pad is a hat */
const FANATEC_PADDLES: KnownDevice["buttons"] = { shiftUp: 4, shiftDown: 5 };
const fanatecBase = (productId: number, name: string, drive?: KnownDevice["drive"]): Row => ({
  productId,
  name,
  kind: "base",
  mode: "pc",
  ...(drive ? { drive } : {}),
  buttons: FANATEC_PADDLES,
  hatDpad: true,
});

export const FANATEC_DEVICES: readonly KnownDevice[] = brand(0x0eb7, [
  fanatecBase(0x0020, "CSL DD, GT DD Pro or ClubSport DD", "direct_drive"),
  // A real ClubSport V2.5 (belt), or a DD base in its compatibility mode: the name does not tell them apart
  fanatecBase(0x0004, "ClubSport Wheel Base V2.5, or a DD base in compatibility mode"),
  fanatecBase(0x0001, "ClubSport Wheel Base V2", "belt_gear"),
  fanatecBase(0x0005, "CSL Elite Wheel Base+", "belt_gear"),
  fanatecBase(0x0e03, "CSL Elite Wheel Base", "belt_gear"),
  fanatecBase(0x0006, "Podium Wheel Base DD1", "direct_drive"),
  fanatecBase(0x0007, "Podium Wheel Base DD2", "direct_drive"),
  fanatecBase(0x0011, "CSR Elite", "belt_gear"),
  fanatecBase(0x0197, "Porsche 911 wheel", "belt_gear"),
  { productId: 0x038e, name: "ClubSport Wheel Base V1", kind: "base", mode: "pc", drive: "belt_gear" },
  { productId: 0x0e07, name: "GT DD Pro (PlayStation mode)", kind: "base", mode: "console", drive: "direct_drive" },
  { productId: 0x0e04, name: "GT DD Pro (PS4 compatibility mode)", kind: "base", mode: "console", drive: "direct_drive" },
  // On their own USB: throttle X, brake Y; which end they rest at is not settled, so no layout
  { productId: 0x183b, name: "ClubSport Pedals V3", kind: "pedals", mode: "pc" },
  { productId: 0x6204, name: "CSL Elite Pedals", kind: "pedals", mode: "pc" },
  { productId: 0x6205, name: "CSL Pedals Load Cell", kind: "pedals", mode: "pc" },
  { productId: 0x6206, name: "CSL Pedals LC V2", kind: "pedals", mode: "pc" },
]);

// ---- The rest: kinds only (Linux hid-ids.h / hid-universal-pidff, SDL, maker docs, open-source tools). Several share
// a vendor id with unrelated devices (0x0483 STMicroelectronics, 0x16d0 MCS, 0x045b, 0x1209 pid.codes, 0x1fc9 NXP,
// 0x11ff Lite Star, 0x10c4 Silicon Labs, 0x16c0 V-USB), so a row always matches vendor and product together ----

const dd = (productId: number, name: string): Row => ({ productId, name, kind: "base", mode: "pc", drive: "direct_drive" });
const base = (productId: number, name: string): Row => ({ productId, name, kind: "base", mode: "pc" });
const of = (kind: DeviceKind, productId: number, name: string): Row => ({ productId, name, kind, mode: "pc" });

export const OTHER_DEVICES: readonly KnownDevice[] = [
  // Simagic: Alpha, Alpha Mini, Alpha U and M10 share 0522; rims on their own USB send their buttons there
  ...brand(0x0483, [
    dd(0x0522, "Simagic Alpha, Alpha Mini, Alpha U or M10"),
    of("pedals", 0x0525, "Simagic P1000 Pedals"),
    of("rim", 0x0529, "Simagic FX Pro"),
    dd(0xa355, "VRS DirectForce Pro"),
    dd(0xcb52, "VRS DirectForce Pro"),
  ]),
  ...brand(0x3670, [
    dd(0x0500, "Simagic Alpha EVO Sport"),
    dd(0x0501, "Simagic Alpha EVO"),
    dd(0x0502, "Simagic Alpha EVO Pro"),
    of("rim", 0x0805, "Simagic GT Neo"),
    of("pedals", 0x0902, "Simagic P2000 Pedals"),
    of("pedals", 0x0903, "Simagic P500 Pedals"),
    of("pedals", 0x0905, "Simagic P700 Pedals"),
  ]),
  // Simucube: a wireless rim's buttons come through the Link Hub, never fixed numbers (Simucube Tuner maps them)
  ...brand(0x16d0, [
    dd(0x0d5a, "Simucube 1"),
    dd(0x0d61, "Simucube 2 Sport"),
    dd(0x0d60, "Simucube 2 Pro"),
    dd(0x0d5f, "Simucube 2 Ultimate"),
    of("accessory", 0x0d66, "Simucube Link Hub"),
  ]),
  // Asetek: the rim is a USB device of its own
  ...brand(0x2433, [
    dd(0xf300, "Asetek Invicta"),
    dd(0xf301, "Asetek Forte"),
    dd(0xf303, "Asetek La Prima"),
    dd(0xf306, "Asetek Tony Kanaan Edition"),
    of("rim", 0xf203, "Asetek La Prima wheel"),
  ]),
  ...brand(0x3416, [dd(0x0301, "Cammus C5"), dd(0x0302, "Cammus C12"), of("rim", 0x1021, "Cammus C5 wheel"), of("rim", 0x1023, "Cammus C12 wheel"), of("pedals", 0x1018, "Cammus CP5 Pedals")]),
  ...brand(0x3514, [
    dd(0x0301, "Conspit Ares"),
    of("accessory", 0x0300, "Conspit base controller"),
    of("pedals", 0x0005, "Conspit CPP.LITE Pedals"),
    of("rim", 0x0007, "Conspit H.AO wheel"),
  ]),
  ...brand(0x045b, [dd(0x59d7, "FFBeast Wheel"), of("flight", 0x58f9, "FFBeast Joystick"), of("flight", 0x5968, "FFBeast Rudder")]),
  ...brand(0x1209, [dd(0xffb0, "OpenFFBoard")]),
  ...brand(0x1fc9, [dd(0x804c, "AccuForce Pro")]),
  // PXN: the drive is left to the name, as before
  ...brand(0x11ff, [
    base(0x3245, "PXN V10 or V99"),
    base(0x1212, "PXN V12"),
    base(0x1112, "PXN V12 Lite"),
    base(0x1211, "PXN V12 Lite 2"),
    base(0x2141, "Lite Star GT987"),
    base(0x3501, "Imola FFB wheel"),
    base(0xf045, "Ardor Silverstone V2"),
  ]),
  ...brand(0x36e6, [base(0x400f, "PXN VD6"), base(0x400b, "PXN V10 Pro"), base(0x400d, "PXN VD4")]),
  ...brand(0x10f5, [base(0x7077, "Turtle Beach VelocityOne Race"), of("shifter", 0x7096, "Turtle Beach VelocityOne Multi-Shift")]),
  ...brand(0x10c4, [of("pedals", 0x8b02, "Heusinkveld Pedals")]),
  ...brand(0x16c0, [of("handbrake", 0x05b7, "BU0836-LC load-cell interface")]),
];

export const KNOWN_DEVICES: readonly KnownDevice[] = [
  ...MOZA_DEVICES,
  ...LOGITECH_DEVICES,
  ...THRUSTMASTER_DEVICES,
  ...FANATEC_DEVICES,
  ...OTHER_DEVICES,
];

const byIds = new Map(KNOWN_DEVICES.map((d) => [(d.vendorId << 16) | d.productId, d]));

export function knownDevice(vendorId: number, productId: number): KnownDevice | null {
  return byIds.get((vendorId << 16) | productId) ?? null;
}
