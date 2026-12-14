/**
 * The modders' own pages for support (Patreon, PayPal, Ko-fi…), by their name as the credits write it. Each Source
 * panel of their work puts it first, before the work itself: the people whose circuits and cars the game is built
 * on get the first word.
 *
 * Add one only from the modder's own page or their word, never a guess from a name that looks alike.
 */
import { text as t } from "@/lib/text";

export interface SupportLink {
  url: string;
  /** Where the link goes: "Patreon", "PayPal", "Ko-fi" */
  via: string;
}

export const MODDER_SUPPORT: Readonly<Record<string, SupportLink>> = {
  "Mitja Bonca": { url: "https://www.paypal.com/paypalme/mbonca", via: "PayPal" },
  gunnar333: { url: "https://www.paypal.me/GunnarFrei", via: "PayPal" },
  LilSki: { url: "https://www.paypal.com/donate/?cmd=_s-xclick&hosted_button_id=4CU3LGABY58L8", via: "PayPal" },
  "Ddiaz Design": { url: "https://paypal.me/sergiodd", via: "PayPal" },
  gregsediting: { url: "https://www.patreon.com/cw/gregsediting", via: "Patreon" },
  // From their own post on OverTake
  munyuturbo: { url: "https://www.patreon.com/cw/MTRacing651", via: "Patreon" },
  // The tip page his own car descriptions ask for ("feel free to buy me a beer")
  Pfalzdriver: { url: "https://streamlabs.com/pfalzdriver", via: "Streamlabs" },
  "Purple Sector": { url: "https://www.patreon.com/cw/PurpleSector", via: "Patreon" },
  Nukedrop: { url: "https://www.patreon.com/cw/nukedrop/", via: "Patreon" },
  dazzyb2k3: { url: "https://www.paypal.com/cgi-bin/webscr?cmd=_s-xclick&hosted_button_id=XT8V5ELVZTGGQ", via: "PayPal" },
  // The Chaparral 2D team's donations go to Pasta, their finances (NPanic's word)
  NPanic: { url: "https://www.paypal.com/paypalme/williampasta", via: "PayPal" },
  sagatron918: { url: "https://www.paypal.me/SagarNaikB", via: "PayPal" },
  // The link vityaz asked the credit to carry
  vityaz: { url: "https://boosty.to/9nepe/donate", via: "Boosty" },
  // The link in the credit their LC-LMDH engine sound asks for
  bimbalanch: { url: "https://ko-fi.com/bimbalanch", via: "Ko-fi" },
  // From their DM granting permission for the Red Bull Ford F1 26 engine sound (Ko-fi Shop & Patreon)
  gallagheri: { url: "https://ko-fi.com/gallagheri", via: "Ko-fi" },
  // From MadBrain's Sebring 2021 page on OverTake
  MadBrain: { url: "https://www.paypal.com/donate?hosted_button_id=8GVWVWLED9UUL", via: "PayPal" },
  // The link he gave with his permission for his MX-5 GT4, Copa Montana, Ligier JS P4 and CAT04
  iballobar13: { url: "https://www.paypal.com/paypalme/iballobar13", via: "PayPal" },
  // His Patreon, which his cars link and where he gave his permission for all of them (issue #436): the Oreca 07,
  // Vanwall Vandervell 680, Aston Martin V8 Vantage GTE, Porsche 911 RSR, Ferrari 488 GTE Evo and Nissan GT-R NISMO GT1
  Yezhrod: { url: "https://www.patreon.com/cw/yezhrod", via: "Patreon" },
};

/** The support button's words: a donation on PayPal, support on a membership site */
export const supportLabel = (s: SupportLink): string =>
  s.via === "PayPal" ? t("game.support.donatePayPal") : t("game.support.supportOn", { site: s.via });

/** A modder's support page, if they have one on file */
export const supportOf = (author: string | undefined): SupportLink | undefined => (author ? MODDER_SUPPORT[author] : undefined);
