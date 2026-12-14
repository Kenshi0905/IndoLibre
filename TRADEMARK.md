# Trademark policy

LibreCorsa's code is free to use, change and share under its licence (AGPL-3.0-or-later; code released before 15 November 2026 under MIT). The name and the logos are not covered by that licence. They tell players which game is the official one, so this page sets out how others may use them.

*Last updated 7 December 2026.*

## What this covers

- The name **LibreCorsa**, and any name close enough to be mistaken for it, such as *Libre Corsa*, *LibreCorsa Pro*, *LibreCorsa 2* or *LibreKorsa*.
- The LibreCorsa logo, emblem and app icon: the files in [`public/branding/`](public/branding/) and in the [press kit](https://librecorsa.org/press).
- The official app names and IDs: the desktop app `LibreCorsa.exe` and the Android app `org.librecorsa.app`.

These are trademarks of Alp Yalay. Neither the code's licence nor the assets' licences give any right to use them: as an additional term under section 7(e) of the AGPL, the licence grants no rights to them under trademark law. This policy is the only permission there is.

## Fine without asking

- **Talking about the game.** Articles, reviews, videos, streams, tutorials, wikis, research and links to librecorsa.org can use the name and the logos to mean LibreCorsa. Don't suggest that I made, approved or sponsor them. The logos are in the [press kit](https://librecorsa.org/press). Use them as they are: don't change their colours or shapes, and don't mix them into your own logo.
- **Things made for the game.** Mods, cars, circuits, liveries, setups, leagues, servers, tools and fan communities can say what they are for, such as "a car for LibreCorsa" or "Sunday Cup, a LibreCorsa league". Put your own name first, say in your description that you're unofficial, and don't use the LibreCorsa logo or icon as your own.
- **Sharing the official game unchanged.** You can share official releases, unchanged, under the name, free of charge. Official releases are the ones from [GitHub Releases](https://github.com/librecorsa/librecorsa/releases) or [librecorsa.org](https://librecorsa.org).
- **Working on the code.** A fork made to change the code, test it or send pull requests can keep the name, as long as it isn't offered to players as a game.
- **Saying where your project comes from.** A renamed fork can say in plain text that it is "based on LibreCorsa" or "a fork of LibreCorsa".
- **Showing "Powered by LibreCorsa".** Every copy keeps this notice in its About or Credits screen ([additional terms](ADDITIONAL-TERMS.md)), as the plain text or as the badge in [`public/branding/`](public/branding/) (`powered-by-librecorsa*.svg`). Use the badge unchanged and next to your own name, not in its place. You can also put it in your site's footer.

## Needs my written permission

- Publishing, hosting or listing a changed version of the game under the name or the logos, anywhere players can get it: a website, Steam, itch.io, an app store, or anywhere else.
- Selling anything under the name or the logos: the game, paid builds or merchandise.
- Domain names, app names, and social media accounts or usernames that could be taken for the official project, such as `librecorsa.io` or `@LibreCorsaOfficial`.
- Saying or suggesting that I made, approved or sponsor something I didn't.

**Never allowed:** cryptocurrencies, tokens or NFTs using the name or the logos. LibreCorsa has none, and none will be approved.

## If you fork the game

Before you publish or host your version for players:

1. **Rename it.** Pick a name that can't be mistaken for LibreCorsa.
2. **Replace the name and logos.** Replace the logos and icons in [`public/branding/`](public/branding/), and the name in [`src/lib/site.ts`](src/lib/site.ts) (`SITE_NAME`), the web manifest, the desktop app and the Android app ([`android/app/build.gradle`](android/app/build.gradle): `applicationId` and the app names). Leave the "Powered by LibreCorsa" badge and the notice that shows it ([`src/components/ui/PoweredByLibreCorsa.tsx`](src/components/ui/PoweredByLibreCorsa.tsx)) as they are.
3. **Keep the notices.** Keep the copyright notices, licences, credits and the "Powered by LibreCorsa" notice. The AGPL, its [additional terms](ADDITIONAL-TERMS.md) and the asset licences require them, and renaming doesn't remove them.

The cars, circuits and sounds served only from librecorsa.org, RISE Motordrome and the LC26 Prototype among them, are not in the repository and are not covered by its licence; see [CREDITS.md](CREDITS.md). A copy of the repository has no circuit of its own: bring your own, under your own name.

## Asking and reporting

To ask for permission, or to report a copy that misuses the name or the logos, write to [contact@alpyalay.org](mailto:contact@alpyalay.org) with links to what you mean.

## Changes

I may update this policy. The version on the repository's `main` branch applies. Permission I gave in writing stays valid as written.
