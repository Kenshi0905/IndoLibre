/**
 * Keeps the browser's own "Translate this page?" offer off a page the game already shows in the player's language
 * (the home page and the game, src/i18n): the static HTML says `lang="en"` until the saved language is applied, so a
 * German browser offered to translate it, and a translation run over the game's own text garbles it (#20). React
 * places the tag in the page's head. The English-only pages (/cars, /circuits, /press…) leave the offer on.
 */
export const NoBrowserTranslate: React.FC = () => <meta name="google" content="notranslate" />;
