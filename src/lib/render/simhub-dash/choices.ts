/** The pages an F1 wheel (LC26, LC25) can show: the game's own, or a baked dash (lazy-screen.ts `F1WheelScreen`) */
export const F1_WHEEL_SCREENS = ["standard", "blue"] as const;
export type F1WheelScreenChoice = (typeof F1_WHEEL_SCREENS)[number];

/**
 * The baked dash of each choice but the game's own page (hosted content). "blue" is the F1-25 Blue dash's full page
 * (its page 3: the bake keeps one, scripts/dash/bake-simhub-dash.ts)
 */
export const F1_WHEEL_DASH_URLS: Readonly<Record<Exclude<F1WheelScreenChoice, "standard">, string>> = {
  blue: "/cars/shared/dashes/formula-blue/dash.json",
};

/** The cars whose wheel has this screen (the LC26 body's `INT_DISPLAY`) */
export const F1_WHEEL_CARS: readonly string[] = ["lc26", "lc25"];
