/* ==========================================================================
   DOOM-ONLY SILENT SELF-REFLECTION ENGINE (SYSTEM 2)
   Fast In-Match Hypothesis Formation, Blame Attribution & Counter Overrides
   ========================================================================== */
import { world, matchState, c4State, getDifficultyConfig } from '../state.js';
import { MAP, isInsideExpandedSite } from '../js-map-physics/dedust2map.js';

const REFLECTION_STORAGE_KEY = 'cs2d_doom_reflection_v1';

function isDoomReflectionActive() {
    return world.gameMode !== 'PRACTICE' && Boolean(getDifficultyConfig().allowEvolution);
}

let persistentStats = null;

function loadReflectionStats() {
    if (persistentStats) return persistentStats;
    try {
        if (typeof localStorage !== 'undefined') {
            const raw = localStorage.getItem(REFLECTION_STORAGE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed.reflectionsMade === 'number') {
                    persistentStats = parsed;
                    return persistentStats;
                }
            }
        }
    } catch (_) {}
    persistentStats = { reflectionsMade: 0 };
    return persistentStats;
}

function saveReflectionStats() {
    if (!persistentStats || !isDoomReflectionActive()) return;
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(REFLECTION_STORAGE_KEY, JSON.stringify(persistentStats));
        }
    } catch (_) {}
}

export function getReflectionCount() {
    return loadReflectionStats().reflectionsMade || 0;
}

export function resetReflectionStats() {
    persistentStats = { reflectionsMade: 0 };
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(REFLECTION_STORAGE_KEY, JSON.stringify(persistentStats));
        }
    } catch (_) {}
}

// Match-scoped working memory (resets automatically every new match)
const matchRef = {
    seed: null,
    roundDeaths: { T: [], CT: [] },
    playerSiteKills: { A: 0, B: 0, MID: 0 },
    playerEarlyKills: 0,
    playerLateKills: 0,
    playerSmokeKills: 0,
    playerPreAimKills: 0,
    playerFlankKills: 0,
    smokeDefusePunished: 0,
    fakeDefuseIgnored: 0,
    hypotheses: {
        avoidSite: null,
        ctTempoShift: 0,
        forceSmokeDecoyOutside: false,
        repositionSecOverride: null,
        fakeDefuseCapOverride: null,
        forceSmokeBeforeDefuse: null,
        antiFlankWatch: null
    },
    directiveStreak: {
        avoidSite: 0,
        smokeDecoy: 0,
        reposition: 0,
        tempo: 0
    },
    lastRoundDirectives: null
};

function ensureMatchScope() {
    const curSeed = world.matchSeed || 0;
    if (matchRef.seed !== curSeed) {
        matchRef.seed = curSeed;
        matchRef.roundDeaths = { T: [], CT: [] };
        matchRef.playerSiteKills = { A: 0, B: 0, MID: 0 };
        matchRef.playerEarlyKills = 0;
        matchRef.playerLateKills = 0;
        matchRef.playerSmokeKills = 0;
        matchRef.playerPreAimKills = 0;
        matchRef.playerFlankKills = 0;
        matchRef.smokeDefusePunished = 0;
        matchRef.fakeDefuseIgnored = 0;
        matchRef.hypotheses = {
            avoidSite: null,
            ctTempoShift: 0,
            forceSmokeDecoyOutside: false,
            repositionSecOverride: null,
            fakeDefuseCapOverride: null,
            forceSmokeBeforeDefuse: null,
            antiFlankWatch: null
        };
        matchRef.directiveStreak = { avoidSite: 0, smokeDecoy: 0, reposition: 0, tempo: 0 };
        matchRef.lastRoundDirectives = null;
    }
}

function classifySector(x, y) {
    if (x >= 1350 && y <= 660) return 'A';
    if (x >= 1550 && y >= 1320) return 'B';
    return 'MID';
}

export function onReflectionNewRound() {
    if (!isDoomReflectionActive()) return;
    ensureMatchScope();
    matchRef.roundDeaths = { T: [], CT: [] };
}

/* ==========================================================================
   DEATH AUDIT (100% PLAYER-FOCUSED HYPOTHESIS EVIDENCE)
   ========================================================================== */
export function recordReflectionDeath(bot, killer, tags, isPlayerKill) {
    if (!isDoomReflectionActive() || !bot) return;
    ensureMatchScope();
    loadReflectionStats();

    const elapsed = Math.max(0, 115 - (matchState.roundTimer || 0));
    const inSite = isInsideExpandedSite(bot.x, bot.y, MAP.siteA) ||
        isInsideExpandedSite(bot.x, bot.y, MAP.siteB);
    const sector = classifySector(killer ? killer.x : bot.x, killer ? killer.y : bot.y);

    matchRef.roundDeaths[bot.team].push({
        elapsed,
        inSite,
        sector,
        isPlayerKill,
        wasDefusing: Boolean(bot.isDefusing),
        tags: tags || []
    });

    // Only build fast System 2 hypotheses from human player actions (avoids bot-vs-bot echo chamber)
    if (!isPlayerKill || !killer) return;

    persistentStats.reflectionsMade++;
    saveReflectionStats();

    if (sector === 'A' || sector === 'B' || sector === 'MID') {
        matchRef.playerSiteKills[sector] = (matchRef.playerSiteKills[sector] || 0) + 1;
    }

    if (elapsed <= 18.0) matchRef.playerEarlyKills++;
    else if (elapsed >= 45.0) matchRef.playerLateKills++;

    if (tags.includes('TAGGED_THEN_SPRAYED') || tags.includes('ELIMINATION_READ')) {
        matchRef.playerSmokeKills++;
    }
    if (tags.includes('PREDICTABILITY_READ')) {
        matchRef.playerPreAimKills++;
    }

    // Detect early flank/rear ambush by the human player
    const toKillerAng = Math.atan2(killer.y - bot.y, killer.x - bot.x);
    let angDiff = Math.abs(toKillerAng - (bot.angle || 0));
    while (angDiff > Math.PI) angDiff = Math.abs(angDiff - Math.PI * 2);
    if (elapsed <= 26.0 && (angDiff > 1.75 || sector === 'MID')) {
        matchRef.playerFlankKills++;
    }

    if (bot.team === 'CT' && bot.isDefusing && tags.includes('TAGGED_THEN_SPRAYED')) {
        matchRef.smokeDefusePunished++;
    }
}

/* ==========================================================================
   ROUND-END SELF-REFLECTION, BLAME ATTRIBUTION & PROMOTION HANDOFF
   ========================================================================== */
export function runRoundSelfReflection(tWon, ctWon) {
    if (!isDoomReflectionActive()) {
        return { blame: { T: 'BALANCED', CT: 'BALANCED' }, promotedRules: [] };
    }
    ensureMatchScope();
    loadReflectionStats();

    persistentStats.reflectionsMade++;

    const blame = { T: 'BALANCED', CT: 'BALANCED' };
    const promotedRules = [];

    // 1. Blame Attribution: separate Macro failures (wiped before site) from Micro failures (lost site/post-plant duels)
    const tDeaths = matchRef.roundDeaths.T;
    const ctDeaths = matchRef.roundDeaths.CT;
    if (!tWon) {
        const preSiteDeaths = tDeaths.filter(d => !d.inSite && !c4State.isPlanted).length;
        blame.T = (!c4State.isPlanted && preSiteDeaths >= 3) ? 'MACRO_FAIL' : 'MICRO_FAIL';
    }
    if (!ctWon) {
        const earlyCtDeaths = ctDeaths.filter(d => d.elapsed <= 20.0).length;
        blame.CT = earlyCtDeaths >= 2 ? 'MACRO_FAIL' : 'MICRO_FAIL';
    }

    // 2. Meta-Reflection: grade directives that ran this round (did our counter actually work?)
    const prev = matchRef.lastRoundDirectives;
    const playerTeam = world.playerTeam || 'CT';
    const botsBeatPlayer = (playerTeam === 'CT') ? tWon : ctWon;

    if (prev) {
        if (prev.forceSmokeDecoyOutside) {
            const smokeDiedThisRound = [...tDeaths, ...ctDeaths].some(d =>
                d.isPlayerKill && (d.tags.includes('TAGGED_THEN_SPRAYED') || d.tags.includes('ELIMINATION_READ'))
            );
            if (!smokeDiedThisRound && botsBeatPlayer) {
                matchRef.directiveStreak.smokeDecoy++;
                if (matchRef.directiveStreak.smokeDecoy >= 2) {
                    promotedRules.push({
                        conditions: ['BOMB_PLANTED', 'IN_SMOKE'],
                        action: 'PUSH_SMOKE',
                        note: 'Reflected: Counter Smoke Spam'
                    });
                    matchRef.directiveStreak.smokeDecoy = 0;
                }
            } else {
                matchRef.directiveStreak.smokeDecoy = 0;
            }
        }

        if (prev.repositionSecOverride !== null) {
            const preAimDiedThisRound = [...tDeaths, ...ctDeaths].some(d =>
                d.isPlayerKill && d.tags.includes('PREDICTABILITY_READ')
            );
            if (!preAimDiedThisRound && botsBeatPlayer) {
                matchRef.directiveStreak.reposition++;
                if (matchRef.directiveStreak.reposition >= 2) {
                    promotedRules.push({
                        conditions: ['HIGH_HP', 'MID_RANGE'],
                        action: 'WIDE_SWING',
                        note: 'Reflected: Break Pre-Aim'
                    });
                    matchRef.directiveStreak.reposition = 0;
                }
            } else {
                matchRef.directiveStreak.reposition = 0;
            }
        }
    }

    // 3. Gently decay old match-level counters so mid-match player style switches drop stale hypotheses fast
    matchRef.playerSiteKills.A *= 0.72;
    matchRef.playerSiteKills.B *= 0.72;
    matchRef.playerSiteKills.MID *= 0.72;
    matchRef.playerEarlyKills *= 0.75;
    matchRef.playerLateKills *= 0.75;
    matchRef.playerSmokeKills *= 0.78;
    matchRef.playerPreAimKills *= 0.78;
    matchRef.playerFlankKills *= 0.75;

    // 4. Synthesize Next-Round Directives (applied ONLY to the opposing bot team against the player)
    const h = matchRef.hypotheses;

    // Avoid a site the player has hard-anchored with 2+ recent kills
    if (playerTeam === 'CT') {
        if (matchRef.playerSiteKills.A >= 1.75 && matchRef.playerSiteKills.A > matchRef.playerSiteKills.B + 0.6) {
            h.avoidSite = 'A';
        } else if (matchRef.playerSiteKills.B >= 1.75 && matchRef.playerSiteKills.B > matchRef.playerSiteKills.A + 0.6) {
            h.avoidSite = 'B';
        } else {
            h.avoidSite = null;
        }
    } else {
        h.avoidSite = null;
    }

    // Tempo calibration for CT choke utility
    if (matchRef.playerEarlyKills >= 1.4) {
        h.ctTempoShift = -1.4;
    } else if (matchRef.playerLateKills >= 1.4) {
        h.ctTempoShift = 1.2;
    } else {
        h.ctTempoShift = 0;
    }

    // Mind-game overrides: smoke baiting & off-angle reposition speed
    h.forceSmokeDecoyOutside = matchRef.playerSmokeKills >= 1.0;
    h.repositionSecOverride = matchRef.playerPreAimKills >= 1.4 ? 5.0 : null;

    // Retake smoke / fake-defuse calibration
    if (matchRef.smokeDefusePunished >= 1) {
        h.forceSmokeBeforeDefuse = false; // Player spams defuse smokes -> fight/fake instead of blind-sticking smoke
        h.fakeDefuseCapOverride = 2;
    } else {
        h.forceSmokeBeforeDefuse = null;
        h.fakeDefuseCapOverride = null;
    }

    // Anti-flank watch directive if the human player keeps flanking early
    if (matchRef.playerFlankKills >= 1.35) {
        const botSide = playerTeam === 'CT' ? 'T' : 'CT';
        h.antiFlankWatch = botSide === 'T'
            ? { side: 'T', pos: { x: 1120, y: 1080 }, watchPos: { x: 1320, y: 1080 }, untilElapsed: 11.5 }
            : { side: 'CT', pos: { x: 1490, y: 1145 }, watchPos: { x: 1290, y: 1080 }, untilElapsed: 11.5 };
    } else {
        h.antiFlankWatch = null;
    }

    matchRef.lastRoundDirectives = { ...h };
    saveReflectionStats();

    return { blame, promotedRules };
}

/* ==========================================================================
   RUNTIME DIRECTIVE GETTERS (ZERO EFFECT OUTSIDE DOOM)
   ========================================================================== */
export function getReflectionDirectives() {
    if (!isDoomReflectionActive()) return null;
    ensureMatchScope();
    return matchRef.hypotheses;
}

if (typeof window !== 'undefined') {
    window.getBotReflectionReport = () => {
        const stats = loadReflectionStats();
        const report = {
            reflectionsMade: stats.reflectionsMade,
            activeDirectives: matchRef.hypotheses,
            matchCounters: {
                playerSiteKills: matchRef.playerSiteKills,
                playerEarlyKills: Number(matchRef.playerEarlyKills.toFixed(2)),
                playerLateKills: Number(matchRef.playerLateKills.toFixed(2)),
                playerSmokeKills: Number(matchRef.playerSmokeKills.toFixed(2)),
                playerPreAimKills: Number(matchRef.playerPreAimKills.toFixed(2)),
                playerFlankKills: Number(matchRef.playerFlankKills.toFixed(2))
            }
        };
        console.log('=== DOOM SYSTEM-2 REFLECTION REPORT ===', report);
        return report;
    };
}