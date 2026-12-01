/* ==========================================================================
   DOOM-ONLY CROSS-GAME EVOLUTIONARY BOT BRAIN
   (Forensic Death Reflection, Open-Ended IF->DO Rule Discovery & Spatial Adaptation)
   ========================================================================== */
import { world, matchState, c4State, getDifficultyConfig, rnd } from '../state.js';
import { T_STRATEGIES, CT_STRATEGIES } from '../js-map-physics/dedust2map.js';
import { checkWallCollision, getMapLineOfSight, isInsideSmoke } from '../js-map-physics/map-physics.js';
import { WEAPONS } from '../combat-match/weapon-behavior.js';

const STORAGE_KEY = 'cs2d_doom_evolution_v2';
const MACRO_CAP = 15;         // 15 T + 15 CT = 30 macro playbooks
const SITUATIONAL_CAP = 12;   // 12 per situational phase
const MICRO_CAP = 10;         // 10 per engagement range
const EMERGENT_RULE_CAP = 16; // Open-ended IF [conditions] -> DO [action] rules
const SPATIAL_SPOT_CAP = 18;  // Map-wide discovered off-angles & hot positions
const PROBATION_TRIALS = 4;
const ELITE_COUNT = 2;

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];

const VALID_T_STRATS = () => Object.keys(T_STRATEGIES || {});
const VALID_CT_STRATS = () => Object.keys(CT_STRATEGIES || {});
const PEEK_STYLES = ['JIGGLE_INFO', 'SHOULDER_BAIT', 'SLICE_BURST', 'WIDE_SWING'];
const SMOKE_BAIT_MODES = ['HIDE_IN_SMOKE', 'DECOY_OUTSIDE', 'EVAC_ON_ALLY_DEATH'];

// Open-ended building blocks so DOOM bots can invent unscripted tactics
const CONDITION_VOCAB = [
    'LOW_HP', 'HIGH_HP', 'CLOSE_RANGE', 'MID_RANGE', 'LONG_RANGE',
    'SMG', 'RIFLE', 'PISTOL', 'LOW_AMMO', 'BOMB_PLANTED',
    'IN_SMOKE', 'NEAR_SMOKE', 'ALLY_DIED_RECENTLY', 'OUTNUMBERED',
    'MAN_ADVANTAGE', 'LATE_CLOCK', 'EARLY_CLOCK', 'BLIND_TAGGED', 'HEARD_CLOSE_SOUND'
];

const ACTION_VOCAB = [
    'WIDE_SWING', 'JIGGLE_BAIT', 'SILENT_HOLD', 'PUSH_SMOKE',
    'KITE_COVER', 'CROUCH_SPRAY', 'SHORT_BURST', 'FAST_PIVOT'
];
const CONDITION_GROUP = {
    LOW_HP: 'HP', HIGH_HP: 'HP',
    CLOSE_RANGE: 'RANGE', MID_RANGE: 'RANGE', LONG_RANGE: 'RANGE',
    SMG: 'WEP', RIFLE: 'WEP', PISTOL: 'WEP',
    IN_SMOKE: 'SMOKE', NEAR_SMOKE: 'SMOKE',
    OUTNUMBERED: 'NUM', MAN_ADVANTAGE: 'NUM',
    EARLY_CLOCK: 'CLK', LATE_CLOCK: 'CLK'
};

export function isEvolutionActive() {
    return world.gameMode !== 'PRACTICE' && Boolean(getDifficultyConfig().allowEvolution);
}

function getRangeBucket(dist) {
    if (dist < 200) return 'CLOSE';
    if (dist <= 450) return 'MID';
    return 'LONG';
}

function getBuyTier(team) {
    const squad = (team === 'CT' ? world.livingCT : world.livingT) || [];
    if (squad.length === 0) return 'FULL';
    let totalCost = 0;
    for (let i = 0; i < squad.length; i++) {
        const b = squad[i];
        const pWep = b.primaryKey ? WEAPONS[b.primaryKey] : null;
        totalCost += (pWep?.price || 0) + (b.armor > 0 ? 650 : 0);
    }
    const avg = totalCost / squad.length;
    if (avg < 1500) return 'ECO';
    if (avg < 2900) return 'FORCE';
    return 'FULL';
}

function makeDefaultBrain() {
    const tStrats = VALID_T_STRATS();
    const ctStrats = VALID_CT_STRATS();

    return {
        version: 2,
        nextId: 100,
        generation: 0,
        totalMutations: 0,
        roundsProcessed: 0,
        lastAdaptationNote: 'Observing playstyle...',
        macro: {
            T: [
                { id: 'T_1', side: 'T', buyTier: 'FULL', stratKey: tStrats[0] || 'DIRECT_A_LONG', utilityTimingShift: 0, stalematePivotSec: 5.0, splitAggression: 0.55, trials: 0, wins: 0, fitness: 0.50, lastUsedRound: -99, note: 'Default Execute' },
                { id: 'T_2', side: 'T', buyTier: 'FULL', stratKey: tStrats[1] || 'GARDEN_A_SHORT', utilityTimingShift: -1.0, stalematePivotSec: 4.2, splitAggression: 0.72, trials: 0, wins: 0, fitness: 0.50, lastUsedRound: -99, note: 'Fast Split' },
                { id: 'T_3', side: 'T', buyTier: 'ECO',  stratKey: tStrats[2] || 'MAZE_MID_LANE_RUSH', utilityTimingShift: -1.5, stalematePivotSec: 3.8, splitAggression: 0.85, trials: 0, wins: 0, fitness: 0.50, lastUsedRound: -99, note: 'Eco Hit' }
            ],
            CT: [
                { id: 'CT_1', side: 'CT', buyTier: 'FULL', stratKey: ctStrats[0] || 'PATROL_A', utilityTimingShift: 0, stalematePivotSec: 5.0, splitAggression: 0.45, trials: 0, wins: 0, fitness: 0.50, lastUsedRound: -99, note: 'Standard Anchor' },
                { id: 'CT_2', side: 'CT', buyTier: 'FULL', stratKey: ctStrats[1] || 'PATROL_B', utilityTimingShift: -1.2, stalematePivotSec: 5.0, splitAggression: 0.65, trials: 0, wins: 0, fitness: 0.50, lastUsedRound: -99, note: 'Early Choke Deny' },
                { id: 'CT_3', side: 'CT', buyTier: 'ECO',  stratKey: ctStrats[0] || 'PATROL_A', utilityTimingShift: 1.0, stalematePivotSec: 5.0, splitAggression: 0.78, trials: 0, wins: 0, fitness: 0.50, lastUsedRound: -99, note: 'Eco Off-Angle' }
            ]
        },
        situational: {
            POST_PLANT_T: [
                { id: 'PP_1', smokeBaitMode: 'DECOY_OUTSIDE', repositionSec: 7.5, trials: 0, fitness: 0.52, lastUsedRound: -99, note: 'Decoy Outside' },
                { id: 'PP_2', smokeBaitMode: 'EVAC_ON_ALLY_DEATH', repositionSec: 6.0, trials: 0, fitness: 0.52, lastUsedRound: -99, note: 'Dynamic Shift' }
            ],
            RETAKE_CT: [
                { id: 'RT_1', fakeDefuseCap: 1, smokeBeforeDefuse: true, trials: 0, fitness: 0.52, lastUsedRound: -99, note: '1-Fake + Smoke' },
                { id: 'RT_2', fakeDefuseCap: 2, smokeBeforeDefuse: true, trials: 0, fitness: 0.50, lastUsedRound: -99, note: 'Double-Fake Bait' }
            ],
            SMOKE_SURVIVAL: [
                { id: 'SM_1', evacOnBlindTag: true, evacOnEliminationRead: true, trials: 0, fitness: 0.55, lastUsedRound: -99, note: 'Smart Evac' },
                { id: 'SM_2', evacOnBlindTag: true, evacOnEliminationRead: false, trials: 0, fitness: 0.48, lastUsedRound: -99, note: 'Hold Until Tagged' }
            ]
        },
        micro: {
            CLOSE: [
                { id: 'MC_1', burstCap: 6, strafeWindow: 0.22, stopWindow: 0.18, crouchTapChance: 0.20, coverKiteBias: 0.45, peekStyle: 'WIDE_SWING', peekStepDist: 52, trials: 0, fitness: 0.50, note: 'Close Swing' },
                { id: 'MC_2', burstCap: 7, strafeWindow: 0.20, stopWindow: 0.16, crouchTapChance: 0.30, coverKiteBias: 0.65, peekStyle: 'SLICE_BURST', peekStepDist: 34, trials: 0, fitness: 0.50, note: 'Close Tight' }
            ],
            MID: [
                { id: 'MM_1', burstCap: 5, strafeWindow: 0.26, stopWindow: 0.20, crouchTapChance: 0.24, coverKiteBias: 0.70, peekStyle: 'SLICE_BURST', peekStepDist: 34, trials: 0, fitness: 0.50, note: 'Mid Burst' },
                { id: 'MM_2', burstCap: 4, strafeWindow: 0.22, stopWindow: 0.18, crouchTapChance: 0.15, coverKiteBias: 0.85, peekStyle: 'SHOULDER_BAIT', peekStepDist: 24, trials: 0, fitness: 0.50, note: 'Mid Bait & Kite' }
            ],
            LONG: [
                { id: 'ML_1', burstCap: 2, strafeWindow: 0.30, stopWindow: 0.24, crouchTapChance: 0.12, coverKiteBias: 0.88, peekStyle: 'JIGGLE_INFO', peekStepDist: 22, trials: 0, fitness: 0.50, note: 'Long 2-Tap' },
                { id: 'ML_2', burstCap: 3, strafeWindow: 0.24, stopWindow: 0.20, crouchTapChance: 0.22, coverKiteBias: 0.75, peekStyle: 'SHOULDER_BAIT', peekStepDist: 26, trials: 0, fitness: 0.50, note: 'Long Shoulder' }
            ]
        },
        emergentRules: [
            { id: 'ER_1', conditions: ['BLIND_TAGGED', 'IN_SMOKE'], action: 'PUSH_SMOKE', trials: 0, fitness: 0.55, note: 'Seed: Break Smoke on Tag' },
            { id: 'ER_2', conditions: ['LOW_HP', 'CLOSE_RANGE', 'SMG'], action: 'WIDE_SWING', trials: 0, fitness: 0.50, note: 'Seed: Low-HP SMG Swing' },
            { id: 'ER_3', conditions: ['ALLY_DIED_RECENTLY', 'BOMB_PLANTED', 'IN_SMOKE'], action: 'PUSH_SMOKE', trials: 0, fitness: 0.55, note: 'Seed: Evac Elimination Read' }
        ],
        discoveredSpots: [],
        playerTendencies: {
            blindSmokeKills: 0,
            preAimFastKills: 0,
            probeThenSprayKills: 0,
            eliminationReadKills: 0,
            hotAngles: []
        },
        recentReflections: []
    };
}

let brain = null;

function loadBrain() {
    if (brain) return brain;
    try {
        if (typeof localStorage !== 'undefined') {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && parsed.version === 2 && parsed.macro && parsed.emergentRules) {
                    brain = parsed;
                    return brain;
                }
            }
        }
    } catch (_) {}
    brain = makeDefaultBrain();
    return brain;
}

function saveBrain() {
    if (!brain || !isEvolutionActive()) return;
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(brain));
        }
    } catch (_) {}
}

export function getEvolutionUIStatus() {
    const b = loadBrain();
    const maxMutations = (MACRO_CAP * 2) + (SITUATIONAL_CAP * 3) + (MICRO_CAP * 3) + EMERGENT_RULE_CAP;
    const totalMutations = b.totalMutations || 0;
    return {
        generation: b.generation || 0,
        totalMutations,
        maxMutations,
        isMaxed: totalMutations >= maxMutations,
        roundsProcessed: b.roundsProcessed || 0,
        emergentRulesCount: (b.emergentRules || []).length,
        discoveredSpotsCount: (b.discoveredSpots || []).length,
        lastAdaptationNote: b.lastAdaptationNote || 'Observing playstyle...'
    };
}

export function resetDoomEvolution() {
    brain = makeDefaultBrain();
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(brain));
        }
    } catch (_) {}
}

const roundCtx = {
    roundKey: null,
    finalizedKey: null,
    activeMacro: { T: null, CT: null },
    activeSit: { POST_PLANT_T: null, RETAKE_CT: null, SMOKE_SURVIVAL: null },
    teamDamageDealt: { T: 0, CT: 0 },
    teamDamageTaken: { T: 0, CT: 0 },
    botStats: new Map(),
    failureTags: { T: [], CT: [] },
    lastAllyDeathTime: { T: -99, CT: -99 },
    lastAllyDeathPos: { T: null, CT: null }
};

function selectFromPool(pool, filterFn = null, currentRound = 0) {
    if (!pool || pool.length === 0) return null;
    const candidates = filterFn ? pool.filter(filterFn) : pool;
    const list = candidates.length > 0 ? candidates : pool;

    const probation = list.filter(s => (s.trials || 0) < PROBATION_TRIALS);
    if (probation.length > 0 && rnd() < 0.42) {
        probation.sort((a, b) => (a.trials || 0) - (b.trials || 0));
        return probation[0];
    }

    let totalWeight = 0;
    const weights = list.map(s => {
        const recentPenalty = (currentRound - (s.lastUsedRound ?? -99)) <= 1 ? 0.40 : 1.0;
        const w = Math.exp(clamp(s.fitness ?? 0.5, 0.05, 1.0) * 3.2) * recentPenalty;
        totalWeight += w;
        return w;
    });

    let r = rnd() * totalWeight;
    for (let i = 0; i < list.length; i++) {
        r -= weights[i];
        if (r <= 0) return list[i];
    }
    return list[0];
}

function getBotStat(bot) {
    if (!roundCtx.botStats.has(bot.id)) {
        roundCtx.botStats.set(bot.id, {
            dmgDealt: 0,
            dmgTaken: 0,
            kills: 0,
            microByRange: {},
            triggeredRules: new Set()
        });
    }
    return roundCtx.botStats.get(bot.id);
}

/* ==========================================================================
   OPEN-ENDED CONTEXT TAGGING & EMERGENT RULE MATCHER
   ========================================================================== */
export function buildBotContextTags(bot, distToTarget = 320) {
    const tags = new Set();
    const now = world.gameTime;
    const wep = bot.getWeapon ? bot.getWeapon() : null;
    const myTeam = bot.team === 'CT' ? world.livingCT : world.livingT;
    const enemyTeam = bot.team === 'CT' ? world.livingT : world.livingCT;

    if ((bot.health || 100) <= 45) tags.add('LOW_HP');
    else tags.add('HIGH_HP');

    if (distToTarget < 200) tags.add('CLOSE_RANGE');
    else if (distToTarget <= 450) tags.add('MID_RANGE');
    else tags.add('LONG_RANGE');

    if (wep) {
        if (wep.category === 'smg') tags.add('SMG');
        else if (wep.category === 'rifle') tags.add('RIFLE');
        else if (wep.category === 'pistol') tags.add('PISTOL');
        if ((bot.getCurrentClip?.() || 0) <= Math.max(4, Math.floor((wep.clip || 30) * 0.25))) {
            tags.add('LOW_AMMO');
        }
    }

    if (c4State.isPlanted) tags.add('BOMB_PLANTED');
    if (isInsideSmoke(bot.x, bot.y, 12)) tags.add('IN_SMOKE');
    else if (bot.activeBlockingSmoke) tags.add('NEAR_SMOKE');

    if ((now - (roundCtx.lastAllyDeathTime[bot.team] || -99)) < 4.5) tags.add('ALLY_DIED_RECENTLY');
    if (myTeam.length < enemyTeam.length) tags.add('OUTNUMBERED');
    else if (myTeam.length > enemyTeam.length) tags.add('MAN_ADVANTAGE');

    const elapsed = 115 - (matchState.roundTimer || 0);
    if (elapsed < 22) tags.add('EARLY_CLOCK');
    else if ((matchState.roundTimer || 0) < 35) tags.add('LATE_CLOCK');

    if (bot._evoBlindTagTime && (now - bot._evoBlindTagTime) < 2.2) tags.add('BLIND_TAGGED');
    if (bot.lastHeardSound && (now - bot.lastHeardSound.time) < 2.0 &&
        Math.hypot(bot.lastHeardSound.x - bot.x, bot.lastHeardSound.y - bot.y) < 340) {
        tags.add('HEARD_CLOSE_SOUND');
    }

    return tags;
}

export function evaluateEmergentAction(bot, distToTarget = 320) {
    if (!isEvolutionActive() || !bot || !bot.isBot) return null;
    loadBrain();
    const ctxTags = buildBotContextTags(bot, distToTarget);
    const rules = brain.emergentRules || [];

    let bestRule = null;
    let bestScore = -Infinity;
    for (let i = 0; i < rules.length; i++) {
        const rule = rules[i];
        if (!rule.conditions || rule.conditions.length === 0) continue;
        let matches = true;
        for (let c = 0; c < rule.conditions.length; c++) {
            if (!ctxTags.has(rule.conditions[c])) {
                matches = false;
                break;
            }
        }
        if (!matches) continue;

        const explorationBoost = (rule.trials || 0) < PROBATION_TRIALS ? 0.18 : 0;
        const score = (rule.fitness || 0.5) + explorationBoost + rule.conditions.length * 0.03;
        if (score > bestScore) {
            bestScore = score;
            bestRule = rule;
        }
    }

    if (bestRule) {
        const st = getBotStat(bot);
        st.triggeredRules.add(bestRule.id);
        bot._evoActiveRule = bestRule;
        return bestRule.action;
    }
    bot._evoActiveRule = null;
    return null;
}

/* ==========================================================================
   RUNTIME QUERIES (ZERO EFFECT OUTSIDE DOOM)
   ========================================================================== */
export function getActiveMacroPlaybook(team) {
    if (!isEvolutionActive()) return null;
    loadBrain();
    if (!roundCtx.activeMacro[team]) {
        const tier = getBuyTier(team);
        const chosen = selectFromPool(brain.macro[team], s => s.buyTier === tier, brain.roundsProcessed);
        roundCtx.activeMacro[team] = chosen;
        if (chosen) chosen.lastUsedRound = brain.roundsProcessed;
    }
    return roundCtx.activeMacro[team];
}

export function getActiveSituationalTactic(phaseKey) {
    if (!isEvolutionActive()) return null;
    loadBrain();
    if (!roundCtx.activeSit[phaseKey]) {
        const chosen = selectFromPool(brain.situational[phaseKey], null, brain.roundsProcessed);
        roundCtx.activeSit[phaseKey] = chosen;
        if (chosen) chosen.lastUsedRound = brain.roundsProcessed;
    }
    return roundCtx.activeSit[phaseKey];
}

export function getBotMicroGenes(bot, dist = 300) {
    if (!isEvolutionActive()) return null;
    const bucket = getRangeBucket(dist);
    loadBrain();
    if (!bot._evoMicro) bot._evoMicro = {};
    if (!bot._evoMicro[bucket]) {
        const gene = selectFromPool(brain.micro[bucket], null, brain.roundsProcessed);
        bot._evoMicro[bucket] = gene;
        if (gene) {
            const st = getBotStat(bot);
            st.microByRange[bucket] = gene;
        }
    }
    return bot._evoMicro[bucket];
}

export function getDiscoveredOffAngleForBot(bot, refX, refY, maxDist = 420) {
    if (!isEvolutionActive()) return null;
    loadBrain();
    const phase = c4State.isPlanted ? 'POST_PLANT' : 'PRE_PLANT';
    const pool = (brain.discoveredSpots || []).filter(sp =>
        sp.side === bot.team &&
        sp.phase === phase &&
        Math.hypot(sp.x - refX, sp.y - refY) <= maxDist &&
        !checkWallCollision(sp.x, sp.y, (bot.radius || 18) + 4)
    );
    if (pool.length === 0) return null;
    return selectFromPool(pool, null, brain.roundsProcessed);
}

/* ==========================================================================
   EXPOSURE, AUDIO LEAK & SMOKE EVACUATION TRACKING
   ========================================================================== */
export function trackBotExposureAndAudio(bot, priorityEnemy, closestEnemy, dt) {
    if (!isEvolutionActive() || !bot || !bot.isBot || bot.isDead) return;
    const now = world.gameTime;
    const speed = Math.hypot(bot.vx || 0, bot.vy || 0);

    if (speed > 45 && !bot.isSilentWalking) {
        bot._evoLastLoudTime = now;
    }

    const player = world.player;
    if (player && !player.isDead && player.team !== bot.team) {
        const playerSeesBot = !isInsideSmoke(bot.x, bot.y, 10) &&
            !isInsideSmoke(player.x, player.y, 10) &&
            getMapLineOfSight(player.x, player.y, bot.x, bot.y) &&
            Math.hypot(player.x - bot.x, player.y - bot.y) <= 780;

        if (playerSeesBot) {
            if (!bot._evoExposedSince) bot._evoExposedSince = now;
        } else {
            bot._evoExposedSince = 0;
        }
    } else {
        bot._evoExposedSince = 0;
    }
}

export function onEvoBotAction(char, actionType) {
    if (!isEvolutionActive() || !char || !char.isBot) return;
    const now = world.gameTime;
    if (actionType === 'RELOAD' || actionType === 'DRY_FIRE') {
        char._evoLastLoudTime = now;
    } else if (actionType === 'SHOT' || actionType === 'UTILITY') {
        char._evoLastLeakActionTime = now;
        char._evoLastLeakActionType = actionType;
    }
}

export function shouldEvacuateSmokeNow(bot, enclosingCluster) {
    if (!isEvolutionActive() || !bot || !enclosingCluster) return false;
    const emergent = evaluateEmergentAction(bot, 260);
    if (emergent === 'PUSH_SMOKE') return true;

    const smokeTactic = getActiveSituationalTactic('SMOKE_SURVIVAL');
    const postPlantTactic = (bot.team === 'T' && c4State.isPlanted)
        ? getActiveSituationalTactic('POST_PLANT_T')
        : null;
    const now = world.gameTime;

    if (smokeTactic?.evacOnBlindTag && bot._evoBlindTagTime && (now - bot._evoBlindTagTime) < 2.2) {
        return true;
    }

    const wantsElimEvac = Boolean(
        smokeTactic?.evacOnEliminationRead ||
        postPlantTactic?.smokeBaitMode === 'EVAC_ON_ALLY_DEATH'
    );
    if (wantsElimEvac && c4State.isPlanted) {
        const myTeam = bot.team === 'CT' ? world.livingCT : world.livingT;
        const recentAllyDeath = (now - (roundCtx.lastAllyDeathTime[bot.team] || -99)) < 4.0;
        const deathPos = roundCtx.lastAllyDeathPos[bot.team];
        const diedElsewhere = deathPos && Math.hypot(deathPos.x - bot.x, deathPos.y - bot.y) > 180;
        if (myTeam.length <= 2 && recentAllyDeath && diedElsewhere) {
            return true;
        }
    }
    return false;
}

/* ==========================================================================
   COMBAT HIT, SPATIAL DISCOVERY & DEATH FORENSIC REFLECTION
   ========================================================================== */
function recordDiscoveredSpot(x, y, angle, side, successBoost) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (checkWallCollision(x, y, 22)) return;
    const phase = c4State.isPlanted ? 'POST_PLANT' : 'PRE_PLANT';
    const spots = brain.discoveredSpots;
    const existing = spots.find(s => s.side === side && s.phase === phase && Math.hypot(s.x - x, s.y - y) < 110);
    if (existing) {
        existing.trials = (existing.trials || 0) + 1;
        existing.fitness = clamp(existing.fitness * 0.78 + successBoost * 0.22, 0.1, 0.98);
    } else {
        spots.push({
            id: `SP_${++brain.nextId}`,
            x: Math.round(x),
            y: Math.round(y),
            angle: Number((angle || 0).toFixed(2)),
            side,
            phase,
            trials: 1,
            fitness: clamp(successBoost, 0.45, 0.85),
            lastUsedRound: brain.roundsProcessed
        });
        if (spots.length > SPATIAL_SPOT_CAP) {
            spots.sort((a, b) => (b.fitness || 0) - (a.fitness || 0));
            spots.length = SPATIAL_SPOT_CAP;
        }
    }
}

export function onEvoCombatHit(attacker, victim, damage, killed, isHeadshot, weaponKey) {
    if (!isEvolutionActive() || !attacker || !victim || attacker.team === victim.team) return;
    loadBrain();

    const now = world.gameTime;
    if (attacker.isBot) {
        const st = getBotStat(attacker);
        st.dmgDealt += damage;
        if (killed) {
            st.kills++;
            recordDiscoveredSpot(attacker.x, attacker.y, attacker.angle, attacker.team, 0.78);
            // Reward any emergent rule currently active on this bot
            if (attacker._evoActiveRule) {
                const r = attacker._evoActiveRule;
                r.trials = (r.trials || 0) + 1;
                r.fitness = clamp(r.fitness * 0.75 + 0.90 * 0.25, 0.05, 0.98);
            }
        }
        roundCtx.teamDamageDealt[attacker.team] += damage;
    } else if (attacker === world.player && killed) {
        // Fair spatial discovery: remember spots where the player won a duel so DOOM bots can adopt or counter them
        recordDiscoveredSpot(attacker.x, attacker.y, attacker.angle, attacker.team, 0.82);
    }

    if (victim.isBot) {
        const st = getBotStat(victim);
        st.dmgTaken += damage;
        roundCtx.teamDamageTaken[victim.team] += damage;

        const blindHit = isInsideSmoke(victim.x, victim.y, 12) ||
            isInsideSmoke(attacker.x, attacker.y, 12) ||
            !getMapLineOfSight(attacker.x, attacker.y, victim.x, victim.y);
        if (blindHit && !killed) {
            victim._evoBlindTagTime = now;
        }

        if (killed) {
            roundCtx.lastAllyDeathTime[victim.team] = now;
            roundCtx.lastAllyDeathPos[victim.team] = { x: victim.x, y: victim.y };
            reflectOnBotDeath(victim, attacker, weaponKey);
        }
    }
}

function reflectOnBotDeath(bot, killer, weaponKey) {
    const now = world.gameTime;
    const dist = Math.hypot(killer.x - bot.x, killer.y - bot.y);
    const bucket = getRangeBucket(dist);
    const stat = getBotStat(bot);
    const isPlayerKill = killer === world.player;

    const inSmoke = isInsideSmoke(bot.x, bot.y, 14) || isInsideSmoke(killer.x, killer.y, 14);
    const noWallLOS = !getMapLineOfSight(killer.x, killer.y, bot.x, bot.y);
    const blindKill = inSmoke || noWallLOS;

    const exposureSec = bot._evoExposedSince ? (now - bot._evoExposedSince) : 0;
    const botReaction = bot.humanReactionDelay || 0.178;
    const preAimedFastKill = !blindKill && exposureSec > 0 && exposureSec < (botReaction * 0.90);

    const tags = [];
    const hadAudioLeak = (now - (bot._evoLastLoudTime || -99)) <= 2.5;
    const hadTracerOrUtilLeak = (now - (bot._evoLastLeakActionTime || -99)) <= 2.0;
    const hadBlindTagBefore = (now - (bot._evoBlindTagTime || -99)) >= 0.22 && (now - (bot._evoBlindTagTime || -99)) <= 1.8;

    if (blindKill) {
        if (hadBlindTagBefore) {
            tags.push('TAGGED_THEN_SPRAYED');
            if (isPlayerKill) brain.playerTendencies.probeThenSprayKills++;
        } else if (hadAudioLeak) {
            tags.push('AUDIO_LEAK');
        } else if (hadTracerOrUtilLeak) {
            tags.push('TRACER_OR_UTIL_LEAK');
        } else if (c4State.isPlanted && inSmoke && ((bot.team === 'CT' ? world.livingCT : world.livingT).length <= 2)) {
            tags.push('ELIMINATION_READ');
            if (isPlayerKill) brain.playerTendencies.eliminationReadKills++;
        } else {
            tags.push('PREDICTABILITY_READ');
            if (isPlayerKill) brain.playerTendencies.blindSmokeKills++;
        }
    } else if (preAimedFastKill) {
        tags.push('PREDICTABILITY_READ');
        if (isPlayerKill) brain.playerTendencies.preAimFastKills++;
    }

    const mates = (bot.team === 'CT' ? world.livingCT : world.livingT) || [];
    const allyNearby = mates.some(m => m && m !== bot && !m.isDead && Math.hypot(m.x - bot.x, m.y - bot.y) <= 360);
    if (!allyNearby && mates.length >= 1) tags.push('ISOLATED_DEATH');

    const wepCost = (bot.primaryKey ? WEAPONS[bot.primaryKey]?.price : 0) || 400;
    const valueRatio = clamp((stat.dmgDealt + stat.kills * 60) / Math.max(80, wepCost * 0.045), 0, 1.5);
    const timeAlive = Math.max(0, 115 - (matchState.roundTimer || 0));
    const stallScore = clamp(timeAlive / 45, 0, 1);

    const duelFitness = clamp(
        0.35 * clamp(stat.dmgDealt / 100, 0, 1) +
        0.30 * clamp(valueRatio / 1.2, 0, 1) +
        0.20 * stallScore +
        (stat.kills > 0 ? 0.25 : 0) -
        (tags.includes('PREDICTABILITY_READ') ? 0.15 : 0),
        0.05, 1.0
    );

    const usedMicro = stat.microByRange[bucket] || bot._evoMicro?.[bucket];
    if (usedMicro) {
        usedMicro.trials = (usedMicro.trials || 0) + 1;
        const alpha = usedMicro.trials <= 3 ? 0.35 : 0.18;
        usedMicro.fitness = usedMicro.fitness * (1 - alpha) + duelFitness * alpha;
    }

    // Score any emergent IF->DO rules triggered by this bot before dying
    stat.triggeredRules.forEach(ruleId => {
        const r = (brain.emergentRules || []).find(item => item.id === ruleId);
        if (r) {
            r.trials = (r.trials || 0) + 1;
            const alpha = r.trials <= 3 ? 0.35 : 0.20;
            r.fitness = clamp(r.fitness * (1 - alpha) + duelFitness * alpha, 0.05, 0.98);
        }
    });

    if (isPlayerKill) {
        const hot = brain.playerTendencies.hotAngles;
        const existing = hot.find(h => Math.hypot(h.x - killer.x, h.y - killer.y) < 120);
        if (existing) {
            existing.x = Math.round(existing.x * 0.6 + killer.x * 0.4);
            existing.y = Math.round(existing.y * 0.6 + killer.y * 0.4);
            existing.count = Math.min(20, existing.count + 1);
        } else {
            hot.push({ x: Math.round(killer.x), y: Math.round(killer.y), count: 1, side: killer.team });
            if (hot.length > 10) {
                hot.sort((a, b) => b.count - a.count);
                hot.length = 10;
            }
        }
    }

    if (tags.length > 0) {
        roundCtx.failureTags[bot.team].push(...tags);
    }

    brain.recentReflections.unshift({
        round: brain.roundsProcessed + 1,
        bot: bot.name,
        team: bot.team,
        range: bucket,
        dmg: Math.round(stat.dmgDealt),
        tags,
        byPlayer: isPlayerKill
    });
    if (brain.recentReflections.length > 12) brain.recentReflections.length = 12;
}

/* ==========================================================================
   ROUND-END EVALUATION, PRUNING & UNSCRIPTED MUTATION
   ========================================================================== */
function evolvePool(pool, maxCap, mutateFn, directedTags) {
    if (!pool || pool.length === 0) return null;

    // Auto-clean stale probation experiments that went 12+ rounds without getting tested
    for (let i = pool.length - 1; i >= 0; i--) {
        const s = pool[i];
        if ((s.trials || 0) < PROBATION_TRIALS &&
            s.createdRound !== undefined &&
            (brain.roundsProcessed - s.createdRound) >= 12 &&
            pool.length > 2) {
            pool.splice(i, 1);
        }
    }

    pool.sort((a, b) => (b.fitness || 0) - (a.fitness || 0));
    const elites = new Set(pool.filter(s => (s.trials || 0) >= PROBATION_TRIALS).slice(0, ELITE_COUNT));

    // Protect at least 1 strategy per buyTier in Macro pools so ECO/FORCE tiers never go extinct
    const tierCounts = {};
    for (let i = 0; i < pool.length; i++) {
        if (pool[i].buyTier) tierCounts[pool[i].buyTier] = (tierCounts[pool[i].buyTier] || 0) + 1;
    }

    const activeProbation = pool.filter(s => (s.trials || 0) < PROBATION_TRIALS).length;
    if (activeProbation >= 2) return null;

    if (pool.length >= maxCap) {
        let worstIdx = -1;
        let worstFit = Infinity;
        for (let i = 0; i < pool.length; i++) {
            const s = pool[i];
            if (elites.has(s) || (s.trials || 0) < PROBATION_TRIALS) continue;
            if (s.buyTier && tierCounts[s.buyTier] <= 1) continue;
            if (s.fitness < worstFit) {
                worstFit = s.fitness;
                worstIdx = i;
            }
        }
        if (worstIdx === -1) return null;
        pool.splice(worstIdx, 1);
    }

    const parentPool = pool.slice(0, Math.min(3, pool.length));
    const parent = pick(parentPool);
    const isDirected = directedTags.length > 0 && rnd() < 0.70;
    const child = mutateFn(parent, isDirected ? directedTags : [], ++brain.nextId);
    if (child) {
        child.createdRound = brain.roundsProcessed;
        pool.push(child);
        brain.totalMutations++;
        return child;
    }
    return null;
}

function mutateMacro(parent, tags, nextId) {
    const child = { ...parent, id: `${parent.side}_${nextId}`, trials: 0, wins: 0, fitness: 0.50, lastUsedRound: -99, parentId: parent.id };
    const stratPool = parent.side === 'T' ? VALID_T_STRATS() : VALID_CT_STRATS();

    if (tags.includes('PREDICTABILITY_READ') && stratPool.length > 1) {
        const alts = stratPool.filter(k => k !== parent.stratKey);
        child.stratKey = pick(alts);
        child.utilityTimingShift = clamp((parent.utilityTimingShift || 0) + (rnd() < 0.5 ? -1.5 : 1.5), -3.0, 3.0);
        child.note = `Anti-Read Pivot`;
    } else if (tags.includes('ISOLATED_DEATH')) {
        child.stalematePivotSec = clamp((parent.stalematePivotSec || 5.0) - 0.8, 3.5, 8.0);
        child.splitAggression = clamp((parent.splitAggression || 0.5) - 0.15, 0.2, 0.9);
        child.note = 'Tighter Squad Grouping';
    } else {
        if (rnd() < 0.5 && stratPool.length > 1) child.stratKey = pick(stratPool);
        child.stalematePivotSec = clamp((parent.stalematePivotSec || 5.0) + (rnd() - 0.5) * 2.0, 3.5, 8.0);
        child.utilityTimingShift = clamp((parent.utilityTimingShift || 0) + (rnd() - 0.5) * 2.0, -3.0, 3.0);
        child.note = `Macro Experiment #${nextId}`;
    }
    return child;
}

function mutateSituational(phaseKey) {
    return (parent, tags, nextId) => {
        const child = { ...parent, id: `${phaseKey.slice(0, 2)}_${nextId}`, trials: 0, fitness: 0.50, lastUsedRound: -99, parentId: parent.id };
        if (phaseKey === 'SMOKE_SURVIVAL') {
            if (tags.includes('TAGGED_THEN_SPRAYED')) child.evacOnBlindTag = true;
            else if (tags.includes('ELIMINATION_READ')) child.evacOnEliminationRead = true;
            else {
                child.evacOnBlindTag = rnd() < 0.7 ? true : !parent.evacOnBlindTag;
                child.evacOnEliminationRead = rnd() < 0.7 ? true : !parent.evacOnEliminationRead;
            }
            child.note = `Smoke Adapt`;
        } else if (phaseKey === 'POST_PLANT_T') {
            child.smokeBaitMode = tags.includes('ELIMINATION_READ') ? 'EVAC_ON_ALLY_DEATH' : pick(SMOKE_BAIT_MODES);
            child.repositionSec = clamp((parent.repositionSec || 7.5) + (rnd() - 0.5) * 3.0, 5.0, 12.0);
            child.note = `Post-Plant (${child.smokeBaitMode})`;
        } else {
            child.fakeDefuseCap = clamp((parent.fakeDefuseCap ?? 1) + (rnd() < 0.5 ? 1 : -1), 0, 2);
            child.smokeBeforeDefuse = rnd() < 0.75 ? true : !parent.smokeBeforeDefuse;
            child.note = `Retake (${child.fakeDefuseCap} Fakes)`;
        }
        return child;
    };
}

function mutateMicro(bucket) {
    return (parent, tags, nextId) => {
        const child = { ...parent, id: `M${bucket[0]}_${nextId}`, trials: 0, fitness: 0.50, parentId: parent.id };
        if (tags.includes('PREDICTABILITY_READ')) {
            child.peekStyle = rnd() < 0.6 ? 'WIDE_SWING' : 'SHOULDER_BAIT';
            child.peekStepDist = child.peekStyle === 'WIDE_SWING' ? clamp(parent.peekStepDist + 10, 44, 66) : 22;
            child.note = `Anti-PreAim (${child.peekStyle})`;
        } else if (tags.includes('TRACER_OR_UTIL_LEAK')) {
            child.burstCap = clamp((parent.burstCap || 5) - 1, 2, 8);
            child.coverKiteBias = clamp((parent.coverKiteBias || 0.6) + 0.15, 0.15, 0.95);
            child.note = 'Short Burst + Reposition';
        } else {
            child.burstCap = clamp(Math.round((parent.burstCap || 5) + (rnd() < 0.5 ? 1 : -1)), 2, 8);
            child.strafeWindow = Number(clamp((parent.strafeWindow || 0.24) + (rnd() - 0.5) * 0.08, 0.16, 0.42).toFixed(2));
            child.stopWindow = Number(clamp((parent.stopWindow || 0.20) + (rnd() - 0.5) * 0.06, 0.14, 0.34).toFixed(2));
            child.crouchTapChance = Number(clamp((parent.crouchTapChance || 0.22) + (rnd() - 0.5) * 0.14, 0.0, 0.45).toFixed(2));
            child.coverKiteBias = Number(clamp((parent.coverKiteBias || 0.65) + (rnd() - 0.5) * 0.20, 0.15, 0.95).toFixed(2));
            if (rnd() < 0.35) child.peekStyle = pick(PEEK_STYLES);
            child.note = `Micro Trial #${nextId}`;
        }
        return child;
    };
}

// Unscripted IF [2-3 conditions] -> DO [action] rule mutation
function mutateEmergentRule(parent, tags, nextId) {
    const conds = new Set(parent?.conditions || []);
    if (rnd() < 0.45 || conds.size === 0) {
        // Brand-new exploratory recombination
        conds.clear();
        const targetCount = rnd() < 0.65 ? 2 : 3;
        while (conds.size < targetCount) conds.add(pick(CONDITION_VOCAB));
    } else {
        // Mutate 1 condition from a proven rule
        const arr = [...conds];
        arr[Math.floor(rnd() * arr.length)] = pick(CONDITION_VOCAB);
        conds.clear();
        arr.forEach(c => conds.add(c));
    }
    const action = (rnd() < 0.65 || !parent?.action) ? pick(ACTION_VOCAB) : parent.action;
    const condArr = [...conds];
    return {
        id: `ER_${nextId}`,
        conditions: condArr,
        action,
        trials: 0,
        fitness: 0.50,
        note: `IF ${condArr.join('+')} -> ${action}`
    };
}

function finalizeRoundReflection() {
    if (!isEvolutionActive()) return;
    loadBrain();
    brain.roundsProcessed++;
    brain.generation++;

    const tAlive = (world.livingT || []).length;
    const ctWon = (c4State.isDefused) || (tAlive === 0 && !c4State.isPlanted) || (!c4State.isPlanted && (matchState.roundTimer || 0) <= 0.1);
    const tWon = !ctWon;
    const timeUsed = clamp((115 - (matchState.roundTimer || 0)) / 90, 0, 1);

    let newestNote = null;

    for (const side of ['T', 'CT']) {
        const won = side === 'T' ? tWon : ctWon;
        const objScore = side === 'T'
            ? (c4State.isPlanted ? 1.0 : (won ? 0.8 : 0.1))
            : (c4State.isDefused ? 1.0 : (!c4State.isPlanted && won ? 0.9 : 0.2));
        const dmgDealt = roundCtx.teamDamageDealt[side] || 0;
        const dmgTaken = Math.max(100, roundCtx.teamDamageTaken[side] || 100);
        const dmgRatio = clamp(dmgDealt / (dmgDealt + dmgTaken), 0, 1);

        const roundFitness = clamp(
            0.45 * (won ? 1.0 : 0.0) +
            0.25 * objScore +
            0.15 * timeUsed +
            0.15 * dmgRatio,
            0.05, 1.0
        );

        const activeMacro = roundCtx.activeMacro[side];
        if (activeMacro) {
            activeMacro.trials = (activeMacro.trials || 0) + 1;
            if (won) activeMacro.wins = (activeMacro.wins || 0) + 1;
            const alpha = activeMacro.trials <= 3 ? 0.35 : 0.18;
            activeMacro.fitness = activeMacro.fitness * (1 - alpha) + roundFitness * alpha;
        }

        const tags = roundCtx.failureTags[side] || [];
        const mutated = evolvePool(brain.macro[side], MACRO_CAP, mutateMacro, tags);
        if (mutated) newestNote = mutated.note;
    }

    const allTags = [...roundCtx.failureTags.T, ...roundCtx.failureTags.CT];
    if (c4State.isPlanted) {
        const pp = roundCtx.activeSit.POST_PLANT_T;
        if (pp) {
            pp.trials = (pp.trials || 0) + 1;
            pp.fitness = pp.fitness * 0.78 + (tWon ? 0.95 : 0.15) * 0.22;
            const m = evolvePool(brain.situational.POST_PLANT_T, SITUATIONAL_CAP, mutateSituational('POST_PLANT_T'), roundCtx.failureTags.T);
            if (m) newestNote = m.note;
        }
        const rt = roundCtx.activeSit.RETAKE_CT;
        if (rt) {
            rt.trials = (rt.trials || 0) + 1;
            rt.fitness = rt.fitness * 0.78 + (ctWon ? 0.95 : 0.15) * 0.22;
            const m = evolvePool(brain.situational.RETAKE_CT, SITUATIONAL_CAP, mutateSituational('RETAKE_CT'), roundCtx.failureTags.CT);
            if (m) newestNote = m.note;
        }
    }

    const sm = roundCtx.activeSit.SMOKE_SURVIVAL;
    if (sm) {
        const hadSmokeFail = allTags.includes('TAGGED_THEN_SPRAYED') || allTags.includes('ELIMINATION_READ');
        sm.trials = (sm.trials || 0) + 1;
        sm.fitness = sm.fitness * 0.80 + (hadSmokeFail ? 0.15 : 0.80) * 0.20;
        const m = evolvePool(brain.situational.SMOKE_SURVIVAL, SITUATIONAL_CAP, mutateSituational('SMOKE_SURVIVAL'), allTags);
        if (m) newestNote = m.note;
    }

    for (const bucket of ['CLOSE', 'MID', 'LONG']) {
        const m = evolvePool(brain.micro[bucket], MICRO_CAP, mutateMicro(bucket), allTags);
        if (m) newestNote = m.note;
    }

    const newRule = evolvePool(brain.emergentRules, EMERGENT_RULE_CAP, mutateEmergentRule, allTags);
    if (newRule) newestNote = newRule.note;

    if (newestNote) {
        brain.lastAdaptationNote = newestNote;
    } else if (allTags.length > 0) {
        brain.lastAdaptationNote = `Reflected: ${allTags[0]}`;
    }

    saveBrain();
}

export function syncEvolutionRoundState() {
    if (!isEvolutionActive()) return;
    loadBrain();

    const curKey = `${world.matchSeed || 0}_${matchState.roundNumber || 1}`;

    if (matchState.roundPhase === 'ROUND_END' && roundCtx.roundKey && roundCtx.finalizedKey !== roundCtx.roundKey) {
        roundCtx.finalizedKey = roundCtx.roundKey;
        finalizeRoundReflection();
        return;
    }

    if (roundCtx.roundKey !== curKey && matchState.roundPhase === 'COMBAT') {
        if (roundCtx.roundKey && roundCtx.finalizedKey !== roundCtx.roundKey) {
            roundCtx.finalizedKey = roundCtx.roundKey;
            finalizeRoundReflection();
        }
        roundCtx.roundKey = curKey;
        roundCtx.activeMacro = { T: null, CT: null };
        roundCtx.activeSit = { POST_PLANT_T: null, RETAKE_CT: null, SMOKE_SURVIVAL: null };
        roundCtx.teamDamageDealt = { T: 0, CT: 0 };
        roundCtx.teamDamageTaken = { T: 0, CT: 0 };
        roundCtx.botStats.clear();
        roundCtx.failureTags = { T: [], CT: [] };
        roundCtx.lastAllyDeathTime = { T: -99, CT: -99 };
        roundCtx.lastAllyDeathPos = { T: null, CT: null };

        getActiveMacroPlaybook('T');
        getActiveMacroPlaybook('CT');
        getActiveSituationalTactic('SMOKE_SURVIVAL');
        getActiveSituationalTactic('POST_PLANT_T');
        getActiveSituationalTactic('RETAKE_CT');
    }
}

if (typeof window !== 'undefined') {
    window.getBotEvolutionReport = () => {
        const b = loadBrain();
        console.log('=== DOOM BOT EVOLUTION REPORT ===', {
            generation: b.generation,
            totalMutations: b.totalMutations,
            lastAdaptationNote: b.lastAdaptationNote,
            playerTendencies: b.playerTendencies,
            emergentRules: b.emergentRules,
            discoveredSpots: b.discoveredSpots,
            topMacroT: b.macro.T.slice(0, 5),
            topMacroCT: b.macro.CT.slice(0, 5),
            recentReflections: b.recentReflections
        });
        return b;
    };
    window.resetBotEvolution = () => {
        resetDoomEvolution();
        console.log('DOOM bot evolution memory reset.');
    };
}
