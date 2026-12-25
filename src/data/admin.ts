/**
 * The admin vehicle is behind a password, asked for every time the game loads. The game runs entirely
 * in the player's browser, so this keeps it out of the way rather than secure: anyone who reads
 * the code can find it. Never reuse this password for anything that matters.
 */
const ADMIN_PASSWORD = 'Claudeontop';

export const isAdminPassword = (typed: string): boolean => typed.trim() === ADMIN_PASSWORD;

/** The B-52's nuclear bomb has a password of its own, asked for the same way (see the Hangar's B-52 page). */
const NUKE_PASSWORD = 'Qwennotsobad';

export const isNukePassword = (typed: string): boolean => typed.trim() === NUKE_PASSWORD;
