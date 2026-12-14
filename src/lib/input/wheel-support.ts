/**
 * Which wheels are known to work, and how. Steering, pedals and buttons come through the browser's Gamepad API for
 * every wheel; force feedback has two paths: WebHID in Chrome/Edge (bases that speak USB HID PID, the classic and
 * HID++ Logitech wheels and the Thrustmaster belt bases listed below; see webhid-ffb.ts) and the local bridge on
 * Windows (`npm run ffb`, any DirectInput force-feedback wheel).
 *
 * A row is marked tested once force feedback is confirmed on the wheel: driven by the maintainer, or a player's report,
 * which its note says. Reports from other wheels move rows up (docs/CONTROLS.md: "Supported wheels", issue template
 * "Wheel report").
 */
import { text as t } from "@/lib/text";

export const LOGITECH_VENDOR_ID = 0x046d;

export interface LogitechClassicModel {
  productId: number;
  name: string;
  /** Five rev LEDs on the rim, set with lg4ff_set_leds (hid-lg4ff registers them for the G27 and G29; new-lg4ff also for the G923) */
  revLeds?: boolean;
}

/**
 * Logitech wheels driven over WebHID with the classic Logitech commands, as Linux drivers/hid/hid-lg4ff.c drives them
 * (its lg4ff_devices table). All of them take lg4ff_set_range_g25, from 40 to 900°.
 *
 * The G923 for PlayStation is not in mainline hid-lg4ff: its PC-mode id (c266) is listed exactly as the G29 in the
 * out-of-tree new-lg4ff (github.com/berarma/new-lg4ff, hid-lg4ff.c lg4ff_devices: same effects, 40 to 900°,
 * lg4ff_set_range_g25, and it registers its rev LEDs, hid-lg4ff.c line 2401), and its spring, constant force, stop and
 * rev LED commands were checked by hand on a c266 wheel in Chrome on macOS. Its PlayStation-mode id (c267) is left out:
 * new-lg4ff first switches it to c266 with a report 0x30 command, after which it comes back as another USB device that
 * the page would have to be granted again.
 *
 * Also left out, so they stay on the bridge: the Driving Force Pro (c298), whose firmware keeps reporting the steering
 * axis over its full range after a range change (hid-lg4ff rescales it in the driver, lg4ff_adjust_dfp_x_axis, which
 * the Gamepad API cannot); a wheel in a compatibility mode (c294 "Driving Force EX", which a G29 can enumerate as); the
 * G PRO, which hid-lg4ff does not list (see {@link LOGITECH_HIDPP_WHEELS} for why it is not driven either). The G920
 * and the G923 for Xbox speak HID++ and have their own list below.
 */
export const LOGITECH_CLASSIC_WHEELS: readonly LogitechClassicModel[] = [
  { productId: 0xc299, name: "G25" },
  { productId: 0xc29b, name: "G27", revLeds: true },
  { productId: 0xc29a, name: "Driving Force GT" },
  { productId: 0xc24f, name: "G29", revLeds: true },
  { productId: 0xc266, name: "G923 for PlayStation (PC mode)", revLeds: true },
];
export const LG4FF_MIN_RANGE_DEG = 40;
export const LG4FF_MAX_RANGE_DEG = 900;

export function logitechClassicModel(vendorId: number, productId: number): LogitechClassicModel | null {
  if (vendorId !== LOGITECH_VENDOR_ID) return null;
  return LOGITECH_CLASSIC_WHEELS.find((m) => m.productId === productId) ?? null;
}

export interface LogitechHidppModel {
  productId: number;
  name: string;
}

/**
 * Logitech wheels driven over WebHID with HID++ 2.0 force feedback (feature 0x8123), as Linux
 * drivers/hid/hid-logitech-hidpp.c drives them (its HIDPP_QUIRK_CLASS_G920 entries); see webhid-logitech-hidpp.ts.
 * These are their PC-mode ids: in Xbox mode, how they start until Logitech G HUB switches them, they are not HID
 * devices and the browser cannot see them.
 *
 * The G923 for PlayStation is not one of them: it has no feature 0x8123 and takes the classic commands (see
 * {@link LOGITECH_CLASSIC_WHEELS}).
 *
 * Left out, so they stay on the bridge:
 * - the G PRO (c268 / c272): no mainline driver lists it. The out-of-tree hid-logitech-dd (mescon) drives it through
 *   the RS50's own force-feedback path, not feature 0x8123, says it is expected to work rather than tested, and c272
 *   is also the RS50's id in compatibility mode;
 * - c26d, which new-lg4ff's README names next to the G923 for Xbox: most likely its Xbox-mode id, as c261 is the
 *   G920's (not a HID device); hid-logitech-hidpp's table does not list it.
 */
export const LOGITECH_HIDPP_WHEELS: readonly LogitechHidppModel[] = [
  { productId: 0xc262, name: "G920" },
  { productId: 0xc26e, name: "G923 for Xbox" },
];
/** The rotation hidpp_ff_range_store accepts (it clamps to these) */
export const HIDPP_MIN_RANGE_DEG = 180;
export const HIDPP_MAX_RANGE_DEG = 900;

export function logitechHidppModel(vendorId: number, productId: number): LogitechHidppModel | null {
  if (vendorId !== LOGITECH_VENDOR_ID) return null;
  return LOGITECH_HIDPP_WHEELS.find((m) => m.productId === productId) ?? null;
}

const nameList = (names: readonly string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");

/** "G25, G27, Driving Force GT, G29 and G923 for PlayStation (PC mode)": the listed wheels, for copy */
export const LOGITECH_CLASSIC_NAMES = nameList(LOGITECH_CLASSIC_WHEELS.map((m) => m.name));
/** "G920 and G923 for Xbox" */
export const LOGITECH_HIDPP_NAMES = nameList(LOGITECH_HIDPP_WHEELS.map((m) => m.name));
/** Every Logitech wheel the browser drives, classic and HID++, for copy */
export const LOGITECH_WEBHID_NAMES = nameList([...LOGITECH_CLASSIC_WHEELS, ...LOGITECH_HIDPP_WHEELS].map((m) => m.name));

export const THRUSTMASTER_VENDOR_ID = 0x044f;

/**
 * Start-up ids: a Thrustmaster wheel first shows itself as a generic "Thrustmaster FFB Wheel" without force feedback,
 * until a driver sends it a USB control request that switches it to its own id (Thrustmaster's driver on Windows; on
 * Linux hid-tminit, github.com/Kimplul/hid-tminit, whose HID id table has the first three, or the tmdrv tool, which
 * switches the TS-XW from 0xb691; a macOS switching tool takes the TS-PC from 0xb688).
 * WebHID cannot send that request, so a wheel still on one of these stays on the bridge.
 */
export const THRUSTMASTER_STARTUP_PRODUCT_IDS: readonly number[] = [0xb65d, 0xb664, 0xb69c, 0xb691, 0xb688];

/**
 * Thrustmaster wheels WebHID does not drive even when the browser sees a HID PID collection for them (#189): the
 * T500RS is not in hid-tmff2. It stays on the native DirectInput bridge.
 */
export const THRUSTMASTER_BRIDGE_ONLY_PRODUCT_IDS: readonly number[] = [0xb65e];

/**
 * The T150 and TMX: not in hid-tmff2 (their Linux driver is scarburato's t150_driver), but Chrome on Windows shows them
 * with HID PID reports, so the generic HID PID driver takes them (#144). #189 had put them on the bridge after a
 * setup that reported ok with no force, which was the driver missing the T150's effect block 0. Where the browser
 * shows no HID PID collection for them they are refused and stay on the bridge.
 */
export const THRUSTMASTER_PID_PRODUCT_IDS: readonly number[] = [0xb677, 0xb67f];

export interface ThrustmasterModel {
  productId: number;
  name: string;
  /** Rotation lock to lock (deg) the base takes, as hid-tmff2 clamps it (t300rs_set_range, t248_set_range, …) */
  minRangeDeg: number;
  maxRangeDeg: number;
  /**
   * Which hid-tmff2 backend drives it. "t300rs" (hid-tmt300rs.c): open is one command, close one. "t248"
   * (hid-tmt248.c, hid-tmtx.c, hid-tmtsxw.c, hid-tmtspc.c): a burst of setup packets at init, open and close are two
   * commands each. Both use the same effect commands (t300rs_upload_effect and the rest)
   */
  backend: "t300rs" | "t248";
  /** Data bytes of the command report: 63, or 31 for the T300RS in PS4 mode (T300RS_PS4_BUFFER_LENGTH) */
  reportBytes: 63 | 31;
}

/**
 * Thrustmaster belt bases driven over WebHID with the commands of the out-of-tree Linux driver hid-tmff2
 * (github.com/Kimplul/hid-tmff2), by the product ids in its tmff2_devices table. The T-GT II reuses the T300RS id
 * and the T128 the T248's, so they get the same driver.
 *
 * Left out: the T150 and TMX (0xb677, 0xb67f), which take a different command set (the Linux driver for them is
 * scarburato's t150_driver: no 0x60 command report, an effect loaded in three packets, an 8-bit force) and go to the
 * HID PID driver where the browser shows one ({@link THRUSTMASTER_PID_PRODUCT_IDS}); the T500RS and any Thrustmaster
 * id hid-tmff2 does not list; a wheel still on a start-up id ({@link THRUSTMASTER_STARTUP_PRODUCT_IDS}).
 */
export const THRUSTMASTER_WHEELS: readonly ThrustmasterModel[] = [
  { productId: 0xb66e, name: "T300RS or T-GT II", minRangeDeg: 40, maxRangeDeg: 1080, backend: "t300rs", reportBytes: 63 },
  { productId: 0xb66f, name: "T300RS (F1 mode)", minRangeDeg: 40, maxRangeDeg: 1080, backend: "t300rs", reportBytes: 63 },
  { productId: 0xb66d, name: "T300RS (PS4 mode)", minRangeDeg: 40, maxRangeDeg: 1080, backend: "t300rs", reportBytes: 31 },
  // "Advanced Mode Racer": also any base in Advanced mode with an SF1000 or Hypercar rim, which hid-tmff2 does not cover
  { productId: 0xb696, name: "T248, T128, or a base in Advanced mode", minRangeDeg: 140, maxRangeDeg: 900, backend: "t248", reportBytes: 63 },
  { productId: 0xb669, name: "TX", minRangeDeg: 140, maxRangeDeg: 900, backend: "t248", reportBytes: 63 },
  { productId: 0xb692, name: "TS-XW", minRangeDeg: 140, maxRangeDeg: 1080, backend: "t248", reportBytes: 63 },
  { productId: 0xb689, name: "TS-PC Racer", minRangeDeg: 140, maxRangeDeg: 1080, backend: "t248", reportBytes: 63 },
];

export function thrustmasterModel(vendorId: number, productId: number): ThrustmasterModel | null {
  if (vendorId !== THRUSTMASTER_VENDOR_ID) return null;
  return THRUSTMASTER_WHEELS.find((m) => m.productId === productId) ?? null;
}

/** True for a Thrustmaster wheel WebHID must refuse and leave to the native bridge (T500RS, start-up ids) */
export function isThrustmasterBridgeOnly(vendorId: number, productId: number): boolean {
  if (vendorId !== THRUSTMASTER_VENDOR_ID) return false;
  return THRUSTMASTER_BRIDGE_ONLY_PRODUCT_IDS.includes(productId) || THRUSTMASTER_STARTUP_PRODUCT_IDS.includes(productId);
}

/** True for the T150 or TMX, which WebHID drives through the HID PID driver when the browser shows it a PID collection */
export function isThrustmasterPidWheel(vendorId: number, productId: number): boolean {
  return vendorId === THRUSTMASTER_VENDOR_ID && THRUSTMASTER_PID_PRODUCT_IDS.includes(productId);
}

/** True for any known Thrustmaster belt/gear wheel id (hid-tmff2, HID PID or bridge-only) */
export function isThrustmasterWheel(vendorId: number, productId: number): boolean {
  return (
    thrustmasterModel(vendorId, productId) !== null ||
    isThrustmasterPidWheel(vendorId, productId) ||
    isThrustmasterBridgeOnly(vendorId, productId)
  );
}

/** "T300RS, T-GT II, T248, TX, TS-XW and TS-PC": the wheels the Thrustmaster driver is written for, for copy */
export const THRUSTMASTER_NAMES = "T300RS, T-GT II, T248, TX, TS-XW and TS-PC";

/**
 * tested: confirmed working (driven by the maintainer, or a player's report the row's note names); expected: the code
 * path fits, untested; unknown: may not work; no: refused
 */
export type SupportLevel = "tested" | "expected" | "unknown" | "no";

export interface WheelSupportRow {
  wheel: string;
  /** Force feedback in the browser over WebHID (Chrome / Edge) */
  webHid: SupportLevel;
  /** Force feedback through the local bridge (Windows, `npm run ffb`) */
  bridge: SupportLevel;
  /** One line on what has been checked or why it may not work */
  note: string;
}

export const WHEEL_SUPPORT: readonly WheelSupportRow[] = [
  {
    wheel: "MOZA R9 V2 + KS",
    webHid: "tested",
    bridge: "expected",
    get note() { return t("game.wheelSupport.moza"); },
  },
  {
    wheel: "Other MOZA, Simucube 2, VRS, OpenFFBoard and other HID PID bases",
    webHid: "expected",
    bridge: "expected",
    get note() { return t("game.wheelSupport.hidPid"); },
  },
  {
    wheel: "Simagic, Cammus, Asetek, Fanatec DD (PC mode), Thrustmaster DD",
    webHid: "unknown",
    bridge: "expected",
    get note() { return t("game.wheelSupport.directDrive"); },
  },
  {
    wheel: "PXN V99",
    webHid: "tested",
    bridge: "expected",
    get note() { return t("game.wheelSupport.pxn"); },
  },
  {
    wheel: `Logitech ${LOGITECH_CLASSIC_NAMES}`,
    webHid: "expected",
    bridge: "expected",
    get note() { return t("game.wheelSupport.logitechClassic"); },
  },
  {
    wheel: `Logitech ${LOGITECH_HIDPP_NAMES}`,
    webHid: "expected",
    bridge: "expected",
    get note() { return t("game.wheelSupport.logitechHidpp"); },
  },
  {
    wheel: "Logitech G PRO, Driving Force Pro",
    webHid: "no",
    bridge: "expected",
    get note() { return t("game.wheelSupport.logitechBridgeOnly"); },
  },
  {
    wheel: `Thrustmaster ${THRUSTMASTER_NAMES}`,
    webHid: "unknown",
    bridge: "expected",
    get note() { return t("game.wheelSupport.thrustmaster"); },
  },
  {
    wheel: "Thrustmaster T150, TMX",
    webHid: "unknown",
    bridge: "expected",
    get note() { return t("game.wheelSupport.thrustmasterPid"); },
  },
  {
    wheel: "Thrustmaster T500RS",
    webHid: "no",
    bridge: "expected",
    get note() { return t("game.wheelSupport.thrustmasterBridgeOnly"); },
  },
  {
    wheel: "Fanatec CSL Elite",
    webHid: "unknown",
    bridge: "expected",
    get note() { return t("game.wheelSupport.fanatecCslElite"); },
  },
];

/** The line the wheel setup shows above the list, built from the table so it follows the rows as they change */
export const WHEEL_SUPPORT_SUMMARY = (() => {
  const tested = WHEEL_SUPPORT.filter((r) => r.webHid === "tested" || r.bridge === "tested");
  if (tested.length === 0) return "No wheel has been tested yet.";
  return `Tested: ${tested.map((r) => `${r.wheel} (${r.note.charAt(0).toLowerCase()}${r.note.slice(1)})`).join("; ")}. Other wheels are untested.`;
})();

export const SUPPORT_LABEL: Record<SupportLevel, string> = {
  get tested() { return t("game.wheelSupport.tested"); },
  get expected() { return t("game.wheelSupport.expected"); },
  get unknown() { return t("game.wheelSupport.unknown"); },
  get no() { return t("game.wheelSupport.no"); },
};
