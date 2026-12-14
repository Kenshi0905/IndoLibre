/**
 * What has been written, filmed or discussed about LibreCorsa, for the press page (src/app/press/page.tsx).
 * Add an entry here and it shows up on librecorsa.org/press. Only list pages that are live and actually mention
 * LibreCorsa; the developer's own posts don't count as coverage. Written pieces go in COVERAGE, videos in CREATORS.
 */

export type CoverageKind = "Article" | "Review" | "News" | "Newsletter" | "Blog" | "Podcast" | "Listing";

/** Editorial coverage by other people: articles, news, reviews, podcasts */
export interface CoverageItem {
  outlet: string;
  title: string;
  url: string;
  /** YYYY-MM-DD */
  date: string;
  kind: CoverageKind;
  /** Writer, host or channel, when shown */
  author?: string;
  /** Two-letter language code, when not English */
  lang?: string;
  /** e.g. "198K views", as the site showed it when added */
  engagement?: string;
}

/** Smaller mentions by other people: social posts, threads, projects built on it */
export interface DiscussionItem {
  /** Platform and who, e.g. "X · Jeremy Morgan", "Hacker News" */
  where: string;
  title: string;
  url: string;
  /** YYYY-MM-DD */
  date: string;
  /** e.g. "312 points · 140 comments", as the site showed it when added */
  engagement?: string;
}

export const COVERAGE: CoverageItem[] = [
  {
    outlet: "Sim Racing Nation",
    title: "LibreCorsa v0.3.0 Adds Offline Play and Mod Support",
    url: "https://www.simracingnation.com/articles/librecorsa-v030-adds-offline-play-and-mod-support-4392",
    date: "2026-11-29",
    kind: "News",
  },
  {
    outlet: "Sim Racing Nation",
    title: "LibreCorsa Adds Native Desktop and Android Apps",
    url: "https://www.simracingnation.com/articles/librecorsa-adds-native-desktop-and-android-apps-2322",
    date: "2026-11-26",
    kind: "News",
  },
  {
    outlet: "Sim Racing Nation",
    title: "LibreCorsa Plans WebGPU Upgrade for 24-Car Grids",
    url: "https://www.simracingnation.com/articles/librecorsa-plans-webgpu-upgrade-for-24-car-grids-9895",
    date: "2026-11-25",
    kind: "News",
  },
  {
    outlet: "simRacer.es",
    title: "LibreCorsa: el simulador gratis en navegador con físicas a 500 Hz, clima dinámico y Force Feedback",
    url: "https://simracer.es/librecorsa-el-simulador-gratis-en-navegador-con-fisicas-a-500-hz-clima-dinamico-y-force-feedback/",
    date: "2026-11-05",
    kind: "Article",
    lang: "es",
  },
  {
    outlet: "Punto Informatico",
    title: "LibreCorsa: la F1 open source nel browser, senza download",
    url: "https://www.punto-informatico.it/librecorsa-corse-f1-browser-senza-download/",
    date: "2026-11-02",
    kind: "Article",
    author: "Davide Tommasi",
    lang: "it",
  },
  {
    outlet: "Q-Gin",
    title: "LibreCorsa, il simulatore di guida gratis nel browser: F1, GT3 e fisica a 500 Hz senza installare nulla",
    url: "https://www.q-gin.info/librecorsa-simulatore-guida-gratis-browser-f1-gt3/",
    date: "2026-11-02",
    kind: "Article",
    author: "Flavio Lavoratori",
    lang: "it",
  },
  {
    outlet: "Automoto.it",
    title: "L'anno di Le Mans Ultimate, LibreCorsa un sim nel browser, nuovo Asetek DD10 e Gran Turismo 7",
    url: "https://www.automoto.it/news/l-anno-di-le-mans-ultimate-librecorsa-un-sim-nel-browser-nuovo-asetek-dd10-e-gran-turismo-7.html",
    date: "2026-11-02",
    kind: "News",
    author: "Daniele Pascucci",
    lang: "it",
  },
  {
    outlet: "Computer Flash",
    title: "LibreCorsa porta le corse di F1 nel browser, senza download",
    url: "https://www.computerflash.net/librecorsa-porta-le-corse-di-f1-nel-browser-senza-download/",
    date: "2026-11-02",
    kind: "News",
    lang: "it",
  },
  {
    outlet: "SIGNAL news",
    title: "LibreCorsa, il simulatore di guida gratis che gira nel browser",
    url: "https://signalnews.it/articoli/librecorsa-simulatore-guida-browser-2026-11-01",
    date: "2026-11-01",
    kind: "Article",
    lang: "it",
  },
  {
    outlet: "Sim Racing Nation",
    title: "LibreCorsa Brings 500 Hz Sim Physics to Browsers",
    url: "https://www.simracingnation.com/articles/librecorsa-brings-500-hz-sim-physics-to-browsers-3847",
    date: "2026-11-01",
    kind: "News",
  },
  {
    outlet: "TuttoXAndroid",
    title: "LibreCorsa: il simulatore di guida open source nel browser",
    url: "https://www.tuttoxandroid.com/2026/11/librecorsa-il-simulatore-di-guida-open.html",
    date: "2026-11-01",
    kind: "Article",
    lang: "it",
  },
  {
    outlet: "Hardware Upgrade",
    title: "Da zero al tracciato in secondi: LibreCorsa gira in qualsiasi browser",
    url: "https://gaming.hwupgrade.it/news/videogames/da-zero-al-tracciato-in-secondi-librecorsa-gira-in-qualsiasi-browser_161375.html",
    date: "2026-10-31",
    kind: "Review",
    lang: "it",
  },
  {
    outlet: "Computer Flash",
    title: "Da zero al tracciato in secondi: LibreCorsa gira in qualsiasi browser",
    url: "https://www.computerflash.net/da-zero-al-tracciato-in-secondi-librecorsa-gira-in-qualsiasi-browser/",
    date: "2026-10-31",
    kind: "News",
    lang: "it",
  },
  {
    outlet: "The Epoch Times Italia",
    title: "Simulatore di guida F1 creato con l'intelligenza artificiale",
    url: "https://www.epochtimes.it/simulatore-di-guida-f1-creato-con-lintelligenza-artificiale-256827.html",
    date: "2026-10-30",
    kind: "Review",
    author: "Lorenzo Tassi",
    lang: "it",
  },
  {
    outlet: "Automoto.it",
    title: "LibreCorsa: Simulatore gratis ed open source direttamente nel vostro browser",
    url: "https://www.automoto.it/news/librecorsa-simulatore-gratis-ed-open-source-direttamente-nel-vostro-browser.html",
    date: "2026-10-29",
    kind: "Review",
    author: "Daniele Pascucci",
    lang: "it",
  },
  {
    outlet: "Eventi e News",
    title: "LibreCorsa: Simulatore gratis ed open source direttamente nel vostro browser",
    url: "https://www.eventi.news/librecorsa-simulatore-gratis-ed-open-source-direttamente-nel-vostro-browser",
    date: "2026-10-29",
    kind: "News",
    lang: "it",
  },
  {
    outlet: "BoxThisLap",
    title: "LibreCorsa: Free Browser Racing Sim With 500 Hz Physics",
    url: "https://boxthislap.org/librecorsa-free-browser-racing-simulator/",
    date: "2026-10-29",
    kind: "Article",
    author: "Alberto C.",
  },
];

/** Where a creator posted a video */
export type CreatorPlatform = "YouTube" | "Instagram" | "TikTok";

/** One video about LibreCorsa */
export interface CreatorVideo {
  platform: CreatorPlatform;
  /** The video's own title or its caption's headline, as the creator wrote it; an English line when it has neither */
  title: string;
  url: string;
  /** YYYY-MM-DD */
  date: string;
  /** Views (plays, on Instagram) as the platform showed them when the video was added; absent when it shows none */
  views?: number;
  /** A live stream, kept on the channel */
  stream?: boolean;
}

/**
 * Someone who made videos about LibreCorsa, shown as one card on the press page with each of their videos (the same
 * video posted on several platforms included). Listed: public channels and accounts whose video passed about 1,000
 * views. Players' own lap clips belong on r/librecorsa instead.
 */
export interface Creator {
  /** The channel's name on YouTube; the account's handle on Instagram and TikTok, as its posts show it */
  name: string;
  /** The videos' language as a BCP 47 code ("pt", "zh-Hant"), when not English */
  lang?: string;
  videos: CreatorVideo[];
}

export const CREATORS: Creator[] = [
  {
    name: "setupsai",
    videos: [
      {
        platform: "Instagram",
        title: "Powerful websites you should know (part 1223): race F1 cars right in your browser",
        url: "https://www.instagram.com/p/DgUyhYQuxVQ/",
        date: "2026-11-29",
        views: 11_340_495,
      },
    ],
  },
  {
    name: "pispeo.ar",
    lang: "es",
    videos: [
      {
        platform: "Instagram",
        title: "GUARDÁ esto si te gustan los juegos de carrera",
        url: "https://www.instagram.com/p/DgbE2Iyga-l/",
        date: "2026-12-01",
        views: 5_492_162,
      },
    ],
  },
  {
    name: "raunaky_yt",
    videos: [
      {
        platform: "Instagram",
        title: "This free Racing Simulator works in your browser",
        url: "https://www.instagram.com/p/DgK9IIgxHgr/",
        date: "2026-11-25",
        views: 390_907,
      },
    ],
  },
  {
    name: "AppMunchies",
    videos: [
      {
        platform: "Instagram",
        title: "This free F1-style sim runs in a browser tab, force feedback and all",
        url: "https://www.instagram.com/reel/Dfs4we0jXsa/",
        date: "2026-11-14",
        views: 382_339,
      },
      {
        platform: "TikTok",
        title: "This free F1-style sim runs in a browser tab, force feedback and all",
        url: "https://www.tiktok.com/@appmunchies/video/7707408455664946463",
        date: "2026-11-13",
        views: 10_971,
      },
      {
        platform: "YouTube",
        title: "This free F1-style sim runs in a browser tab, force feedback and all",
        url: "https://www.youtube.com/watch?v=B5QJXawgARA",
        date: "2026-11-14",
        views: 5_149,
      },
    ],
  },
  {
    // blue_wjz on TikTok
    name: "bluee_wong",
    lang: "zh-Hant",
    videos: [
      {
        platform: "Instagram",
        title: "這個網站推薦給你",
        url: "https://www.instagram.com/p/DgX3RdIhslQ/",
        date: "2026-11-30",
        views: 353_930,
      },
      {
        platform: "TikTok",
        title: "這個網站推薦給你",
        url: "https://www.tiktok.com/@blue_wjz/video/7714006392604249396",
        date: "2026-11-30",
        views: 15_394,
      },
    ],
  },
  {
    name: "rtctutorials",
    videos: [
      {
        platform: "Instagram",
        title: "Cool Website that Cures Boredom - Pt.27 - Play F1 Racing on your Browser",
        url: "https://www.instagram.com/p/DgXS0iLTysy/",
        date: "2026-11-30",
        views: 344_005,
      },
      {
        platform: "TikTok",
        title: "Cool Website that Cures Boredom - Pt.27 - Play F1 Racing on your Browser",
        url: "https://www.tiktok.com/@rtctutorials/video/7713924207402421512",
        date: "2026-11-30",
        views: 15_177,
      },
    ],
  },
  {
    name: "cuzy",
    videos: [
      {
        platform: "YouTube",
        title: "This Sim Racing Game Runs in Your BROWSER (Wheel Support)",
        url: "https://www.youtube.com/watch?v=nitUETQX1zE",
        date: "2026-11-24",
        views: 301_706,
      },
    ],
  },
  {
    name: "chollometro",
    lang: "es",
    videos: [
      {
        platform: "Instagram",
        title: "Pon a prueba tu habilidad como piloto!",
        url: "https://www.instagram.com/p/DgaygqHhHtp/",
        date: "2026-12-01",
        views: 203_238,
      },
    ],
  },
  {
    name: "jornadatop",
    lang: "pt",
    videos: [
      {
        platform: "Instagram",
        title: "Dica de site poderoso excelente passatempo pra você jogar um jogo de Fórmula 1 direto no seu navegador de graça",
        url: "https://www.instagram.com/p/DgZtvXAh_pi/",
        date: "2026-12-01",
        views: 130_318,
      },
    ],
  },
  {
    name: "onespot.tech",
    videos: [
      {
        platform: "Instagram",
        title: "Send this game to F1 lovers",
        url: "https://www.instagram.com/p/DfxZtpDsI7Z/",
        date: "2026-11-15",
        views: 128_046,
      },
    ],
  },
  {
    name: "hemangbuilds",
    videos: [
      {
        platform: "Instagram",
        title: "racing sim in your browser??",
        url: "https://www.instagram.com/p/DgQEGmFsXLt/",
        date: "2026-11-27",
        views: 108_412,
      },
    ],
  },
  {
    name: "wang10s",
    lang: "zh-Hant",
    videos: [
      {
        platform: "Instagram",
        title: "這是F1賽車迷不能錯過的網站",
        url: "https://www.instagram.com/p/DgXr5F0vCjS/",
        date: "2026-11-30",
        views: 82_270,
      },
    ],
  },
  {
    name: "sefasarikayaofficial",
    lang: "tr",
    videos: [
      {
        platform: "Instagram",
        title: "Tek bir dosya indirmeden tarayıcınızda direksiyon seti destekli yarış simülasyonu oynayın!",
        url: "https://www.instagram.com/p/DgYR9BTK6M1/",
        date: "2026-11-30",
        views: 80_288,
      },
    ],
  },
  {
    name: "azumi.zen",
    lang: "id",
    videos: [
      {
        platform: "Instagram",
        title: "Buka website ini bisa main game balapan tanpa harus login",
        url: "https://www.instagram.com/p/DgcPKlgSR3r/",
        date: "2026-12-02",
        views: 74_055,
      },
    ],
  },
  {
    name: "marshallc.97",
    lang: "zh-Hant",
    videos: [
      {
        platform: "Instagram",
        // The caption has no headline
        title: "A GT3 race from the cockpit, then the replay",
        url: "https://www.instagram.com/p/DgZzazkhVJB/",
        date: "2026-12-01",
        views: 45_674,
      },
    ],
  },
  {
    name: "Scuderia Fantozzi",
    lang: "pt",
    videos: [
      {
        platform: "YouTube",
        title: "LibreCorsa: O SIMULADOR de CORRIDA que RODA no NAVEGADOR!",
        url: "https://www.youtube.com/watch?v=fVjHB4Owy1U",
        date: "2026-11-26",
        views: 31_351,
      },
    ],
  },
  {
    // cima89 on Instagram
    name: "Cima_89",
    lang: "it",
    videos: [
      {
        platform: "Instagram",
        title: "Avvicinarsi al sim racing senza spendere subito una fortuna?",
        url: "https://www.instagram.com/p/DgXI9JmgYpR/",
        date: "2026-11-30",
        views: 13_701,
      },
      {
        platform: "YouTube",
        title: "Un SIMULATORE GRATIS nel browser… funziona anche col VOLANTE!",
        url: "https://www.youtube.com/watch?v=PVMmrwsPRS8",
        date: "2026-11-27",
        views: 7_648,
      },
    ],
  },
  {
    name: "medotech_",
    lang: "sr",
    videos: [
      {
        platform: "Instagram",
        title: "Sajt za koji svi morate da znate Part 65",
        url: "https://www.instagram.com/p/DgX5X_ENMSL/",
        date: "2026-11-30",
        views: 11_752,
      },
    ],
  },
  {
    name: "CHAMPION JOE",
    lang: "de",
    videos: [
      {
        platform: "YouTube",
        title: "LibreCorsa: Die Sim Racing Revolution im Browser? (Direct Drive)",
        url: "https://www.youtube.com/watch?v=jEGIvq_EIkA",
        date: "2026-12-02",
        views: 10_773,
        stream: true,
      },
    ],
  },
  {
    name: "SimRacing Underground",
    lang: "it",
    videos: [
      {
        platform: "YouTube",
        title: "LibreCorsa: un SIMULATORE nel browser, fatto con l’IA!",
        url: "https://www.youtube.com/watch?v=jb6DIh6-2wg",
        date: "2026-10-31",
        views: 9_087,
      },
    ],
  },
  {
    name: "techbydavide",
    lang: "it",
    videos: [
      {
        platform: "Instagram",
        title: "Giornata pesante? Con LibreCorsa ti fai due giri in pista direttamente dal browser",
        url: "https://www.instagram.com/p/DgX_7j6x3MJ/",
        date: "2026-11-30",
        views: 5_490,
      },
    ],
  },
  {
    name: "Andrey Zhuravlev",
    videos: [
      {
        platform: "YouTube",
        title: "LibreCorsa - open-source racing simulator in your Browser",
        url: "https://www.youtube.com/watch?v=-_mMah4gYg4",
        date: "2026-11-12",
        views: 3_998,
      },
      {
        platform: "YouTube",
        title: "LibreCorsa - Okayama - GT3 - AI Race - Simracing in your Browser!",
        url: "https://www.youtube.com/watch?v=XZqgtjHzPaU",
        date: "2026-11-14",
        views: 1_900,
      },
    ],
  },
  {
    name: "xmagencypl",
    lang: "pl",
    videos: [
      {
        platform: "Instagram",
        title: "Wyścigi bolidów w przeglądarce, za darmo",
        url: "https://www.instagram.com/p/DgaqfudxabQ/",
        date: "2026-12-01",
        views: 1_552,
      },
    ],
  },
];

export const DISCUSSIONS: DiscussionItem[] = [
  {
    where: "X · CarManToday",
    title: "Racing simulation in your browser: a post introducing LibreCorsa",
    url: "https://x.com/CarManToday/status/2127186459010502873",
    date: "2026-11-29",
  },
  {
    where: "Open Web Arcade",
    title: "Listed in its directory of open-source browser games",
    url: "https://openwebarcade.com/games/librecorsa",
    date: "2026-11-23",
  },
  {
    where: "X · leviackermanft",
    title: "Video post: your browser can run a racing simulator now",
    url: "https://x.com/leviackermanft/status/2120737580337807412",
    date: "2026-11-12",
  },
  {
    where: "Three.js Resources",
    title: "Listed among the games built with Three.js",
    url: "https://threejsresources.com/tool/librecorsa",
    date: "2026-11-11",
  },
  {
    // A plain repost has no page of its own: this links the trailer post it shared
    where: "X · three.js",
    title: "The official three.js account reposted the LibreCorsa trailer",
    url: "https://x.com/alpyalay/status/2119537946831343645",
    date: "2026-11-08",
  },
  {
    where: "X · Rikype Racing",
    title: "Spanish post: a free browser sim with rain and force feedback, worth a try",
    url: "https://x.com/RikypeRacing/status/2119054303109525893",
    date: "2026-11-07",
  },
  {
    where: "X · Jeremy Morgan",
    title: "On the tyre model and wheel force feedback",
    url: "https://x.com/JeremyCMorgan/status/2117814413147160684",
    date: "2026-11-04",
  },
  {
    where: "GitHub · Game Night Access Adapter",
    title: "An accessibility hackathon project that lets players drive LibreCorsa by camera, voice or phone",
    url: "https://github.com/Isomkevin/game-night-access-adapter",
    date: "2026-11-03",
  },
];

/**
 * The press kit's screenshots, in the order the press page shows them: full size (2560 × 1440) in
 * public/press/screenshots/. After changing this list or a picture, `npm run press-kit` remakes the page's thumbnails
 * and the press kit ZIP.
 */
export const PRESS_SCREENSHOTS: { file: string; alt: string }[] = [
  { file: "monaco-hairpin.jpg", alt: "The field through the hairpin at Monaco" },
  { file: "rise-side-by-side.jpg", alt: "Side by side through a corner at RISE Motordrome, Rwanda" },
  { file: "rise-aerial.jpg", alt: "The field through the esses at RISE Motordrome, from above" },
  { file: "suzuka-ferris-wheel.jpg", alt: "Suzuka, with the Ferris wheel behind" },
  { file: "rise-onboard.jpg", alt: "Onboard in a race at RISE Motordrome, with the race HUD" },
  { file: "title-menu.jpg", alt: "The title menu" },
  { file: "silverstone-rain.jpg", alt: "Three cars through a wet corner at Silverstone" },
  { file: "suzuka-kerb.jpg", alt: "Riding the kerb at Suzuka" },
  { file: "monaco-harbour.jpg", alt: "The field along the harbour at Monaco, from above" },
  { file: "rise-grandstand.jpg", alt: "Three cars below the grandstand at RISE Motordrome" },
];

/** The press kit download: every screenshot plus the logos (made by `npm run press-kit`) */
export const PRESS_KIT_ZIP = "/press/librecorsa-press-kit.zip";

/**
 * RISE Motordrome's own kit: Cycles renders of the Blender model the game's circuit is built from, in public/press/rise/.
 * `npm run press-kit` makes their thumbnails and the ZIP too.
 */
export const RISE_RENDERS: { file: string; alt: string; size: string }[] = [
  { file: "rise-main-straight.jpg", alt: "The field down the main straight", size: "2560 × 1440" },
  { file: "rise-close-up.jpg", alt: "The 2026 prototype in Visit Rwanda colours on the grid", size: "2560 × 1440" },
  { file: "rise-gt3-bowl.jpg", alt: "Two GT3 cars through The Bowl", size: "2560 × 1440" },
  { file: "rise-esses.jpg", alt: "Open-wheelers through the Kidogo Esses", size: "2560 × 1440" },
  { file: "rise-layout.jpg", alt: "The whole circuit from above", size: "2560 × 1440" },
  { file: "rise-aerial.jpg", alt: "The circuit and Lake Kidogo from the air", size: "3072 × 2048" },
];

export const RISE_PRESS_KIT_ZIP = "/press/rise/rise-motordrome-press-kit.zip";

/** The official design render the aerial is set up to match, shown beside it on the press page (not in the ZIP) */
export const RISE_OFFICIAL_RENDER = "/press/rise/official-render.jpg";

/** One file of launcher art in public/press/launcher/ */
export interface LauncherArtFile {
  file: string;
  /** What it is, on the press page */
  label: string;
  /** Pixel size; an ICO lists its largest frame */
  width: number;
  height: number;
  /** Where launchers use it */
  use: string;
}

/**
 * Art for game launchers (Playnite, Steam shortcuts, Heroic, Lutris, SteamGridDB), made by
 * `npm run launcher-art` (scripts/site/build-launcher-art.ts) and put in the press kit by `npm run press-kit`.
 * The renders show the LC26 prototype in the LibreCorsa #26 livery on RISE Motordrome's Bowl.
 */
export const LAUNCHER_ART_DIR = "/press/launcher";
export const LAUNCHER_ART: LauncherArtFile[] = [
  { file: "librecorsa-cover-600x900.jpg", label: "Cover", width: 600, height: 900, use: "Playnite, Steam, Heroic, Lutris" },
  { file: "librecorsa-header-920x430.jpg", label: "Wide cover", width: 920, height: 430, use: "Steam header, SteamGridDB" },
  { file: "librecorsa-hero-3840x1240.jpg", label: "Background", width: 3840, height: 1240, use: "Steam hero, Playnite background" },
  { file: "librecorsa-logo-1280.png", label: "Logo", width: 1280, height: 190, use: "Steam logo, transparent" },
  { file: "librecorsa-logo.svg", label: "Logo", width: 1280, height: 190, use: "Any size" },
  { file: "librecorsa-icon-512.png", label: "Icon", width: 512, height: 512, use: "Playnite, Steam shortcut" },
  { file: "librecorsa-icon-256.png", label: "Icon", width: 256, height: 256, use: "Lutris, Steam shortcut" },
  { file: "librecorsa-icon.ico", label: "Icon", width: 256, height: 256, use: "Windows shortcuts" },
];

const newestFirst =<T extends { date: string }>(items: T[]) => [...items].sort((a, b) => b.date.localeCompare(a.date));

export const coverage = () => newestFirst(COVERAGE);

/** What a coverage filter groups by: podcasts apart from everything written */
export type CoverageGroup = "written" | "podcast";
export const coverageGroup = (kind: CoverageKind): CoverageGroup => (kind === "Podcast" ? "podcast" : "written");
export const discussions = () => newestFirst(DISCUSSIONS);

/** A creator's views on every platform together */
export const creatorViews = (c: Creator) => c.videos.reduce((n, v) => n + (v.views ?? 0), 0);

/** The creators, most watched first, each with their most watched video first */
export const creators = () =>
  [...CREATORS]
    .sort((a, b) => creatorViews(b) - creatorViews(a))
    .map((c) => ({ ...c, videos: [...c.videos].sort((a, b) => (b.views ?? 0) - (a.views ?? 0)) }));

/** One piece on the home page's Press & media card */
export interface PressPiece {
  /** The outlet, or "<creator> on <platform>" for a video, so the card makes one row of a video on several platforms */
  outlet: string;
  title: string;
  url: string;
  /** YYYY-MM-DD */
  date: string;
}

/** Every article and video the press page lists, newest first */
export const pressPieces = (): PressPiece[] =>
  newestFirst([
    ...COVERAGE.map(({ outlet, title, url, date }) => ({ outlet, title, url, date })),
    ...CREATORS.flatMap((c) => c.videos.map((v) => ({ outlet: `${c.name} on ${v.platform}`, title: v.title, url: v.url, date: v.date }))),
  ]);
