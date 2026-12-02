/* ==========================================================================
   DOOM-ONLY CROSS-GAME EVOLUTIONARY BOT BRAIN (SYSTEM 1)
   3-Layer Symmetric Architecture (Supplements Base Third-System AI):
   1. Team Calling (Macro): T Execute Calls + CT Defensive Calls + Enemy Counter-Learning
   2. Specialists & Situations: 4 Shared Role Pools (Both Sides, Side-Aware Fitness)
      + CT Defuse Category + Post-Plant / Retake / Smoke Survival
   3. Individual Play: Range Micro + Emergent Rules + Reload Timing + Spatial Spots
   Paired with Silent Self-Reflection (System 2)
   ========================================================================== */
import { world, matchState, c4State, getDifficultyConfig, rnd } from '../state.js';
import { T_STRATEGIES, CT_STRATEGIES } from '../js-map-physics/dedust2map.js';
import { checkWallCollision, getMapLineOfSight, isInsideSmoke } from '../js-map-physics/map-physics.js';
import { WEAPONS } from '../combat-match/weapon-behavior.js';
import {
    getReflectionCount,
    onReflectionNewRound,
    recordReflectionDeath,
    runRoundSelfReflection,
    getReflectionDirectives
} from './bot-reflection.js';

const STORAGE_KEY = 'cs2d_doom_evolution_v2';
const MACRO_CAP = 10;         // 10 T + 10 CT = 20 total (12 evolved + 8 seeds)
const SITUATIONAL_CAP = 12;   // 12 per situational phase = 36 total (30 evolved + 6 seeds)
const MICRO_CAP = 12;         // 12 per engagement range = 36 total (30 evolved + 6 seeds)
const EMERGENT_RULE_CAP = 19; // 19 total (16 evolved + 3 seeds)
const CT_DEFUSE_CAP = 12;     // 12 CT-only defuse genomes (10 evolved + 2 seeds)
const ROLE_CAP = 6;           // 6 per role (ENTRY, SUPPORT, ANCHOR, AWPER) = 24 total (16 evolved + 8 seeds)
const SEED_BASELINE = 33;
const MAX_ACTIVE_MUTATIONS = (
    (MACRO_CAP * 2) +
    (SITUATIONAL_CAP * 3) +
    (MICRO_CAP * 3) +
    EMERGENT_RULE_CAP +
    CT_DEFUSE_CAP +
    (ROLE_CAP * 4)
) - SEED_BASELINE; // 114
const SPATIAL_SPOT_CAP = 18;
const PROBATION_TRIALS = 2;
const MICRO_PROBATION_TRIALS = 4;
const ELITE_COUNT = 2;

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];

const VALID_T_STRATS = () => Object.keys(T_STRATEGIES || {});
const VALID_CT_STRATS = () => Object.keys(CT_STRATEGIES || {});
const PEEK_STYLES = ['JIGGLE_INFO', 'SHOULDER_BAIT', 'SLICE_BURST', 'WIDE_SWING'];
const SMOKE_BAIT_MODES = ['HIDE_IN_SMOKE', 'DECOY_OUTSIDE', 'EVAC_ON_ALLY_DEATH'];

const T_CALL_STYLES = ['FLASH_FLOOD', 'SYNC_PINCER', 'FAKE_AND_HIT', 'LURK_SPLIT'];
const CT_FORMATIONS = ['BALANCED', 'STACK_A', 'STACK_B', 'MID_CRUNCH'];
const CT_ROTATE_MODES = ['FAST_ROTATE', 'STANDARD', 'ANCHOR_LOCK'];
const CT_POSTURES = ['PASSIVE_HOLD', 'EARLY_UTILITY', 'INFO_PUSH'];
const CT_RETAKE_TEMPOS = ['FAST_FLOOD', 'SYNC_PINCER'];
const ROLE_KEYS = ['ENTRY', 'SUPPORT', 'ANCHOR', 'AWPER'];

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

// Mutually exclusive groups prevent impossible emergent rules like LOW_HP + HIGH_HP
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

export { getReflectionDirectives };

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

function makeDefaultRoles() {
    return {
        ENTRY: [
            { id: 'R_ENT_1', role: 'ENTRY', commitBias: 0.78, swingBonus: 10, burstDelta: 1, smokePushBias: 0.72, utilLeadBias: 0.35, trials: 0, fitness: 0.52, lastUsedRound: -99, note: 'Seed: Space-Maker Entry' },
            { id: 'R_ENT_2', role: 'ENTRY', commitBias: 0.55, swingBonus: 4, burstDelta: 0, smokePushBias: 0.48, utilLeadBias: 0.55, trials: 0, fitness: 0.50, lastUsedRound: -99, note: 'Seed: Measured Trade Entry' }
        ],
        SUPPORT: [
            { id: 'R_SUP_1', role: 'SUPPORT', commitBias: 0.45, utilTimingShift: -0.9, utilLeadBias: 0.85, tradeDiscipline: 0.82, lurkBias: 0.25, trials: 0, fitness: 0.52, lastUsedRound: -99, note: 'Seed: Flash & Refrag Support' },
            { id: 'R_SUP_2', role: 'SUPPORT', commitBias: 0.38, utilTimingShift: 0.4, utilLeadBias: 0.72, tradeDiscipline: 0.70, lurkBias: 0.55, trials: 0, fitness: 0.50, lastUsedRound: -99, note: 'Seed: Late-Utility Lurk Support' }
        ],
        ANCHOR: [
            { id: 'R_ANC_1', role: 'ANCHOR', commitBias: 0.30, stallBias: 0.80, repositionDelta: 1.5, suppressVsKite: 0.45, lurkBias: 0.40, trials: 0, fitness: 0.52, lastUsedRound: -99, note: 'Seed: Patient Stall Anchor' },
            { id: 'R_ANC_2', role: 'ANCHOR', commitBias: 0.42, stallBias: 0.60, repositionDelta: -1.2, suppressVsKite: 0.72, lurkBias: 0.25, trials: 0, fitness: 0.50, lastUsedRound: -99, note: 'Seed: Active Crossfire Anchor' }
        ],
        AWPER: [
            { id: 'R_AWP_1', role: 'AWPER', holdPatience: 0.78, postKillShiftBias: 0.75, standoffAggro: 0.45, commitBias: 0.30, trials: 0, fitness: 0.52, lastUsedRound: -99, note: 'Seed: Pick & Reposition AWP' },
            { id: 'R_AWP_2', role: 'AWPER', holdPatience: 0.55, postKillShiftBias: 0.45, standoffAggro: 0.72, commitBias: 0.48, trials: 0, fitness: 0.50, lastUsedRound: -99, note: 'Seed: Aggressive Mid-Angle AWP' }
        ]
    };
}

function makeDefaultEnemyMacroProfile() {
    return {
        // What CT has observed T doing (and what T has observed CT doing)
        T: { siteABias: 0.50, siteBBias: 0.50, rushRate: 0.35, splitRate: 0.35, fakeRate: 0.15, samples: 0 },
        CT: { siteABias: 0.50, siteBBias: 0.50, stackRate: 0.25, fastRotateRate: 0.40, infoPushRate: 0.25, samples: 0 }
    };
}

function makeDefaultCTDefuse() {
    return [
        {
            id: 'CTD_1',
            farEnemyMarginSec: 0.55,
            minCoverAllies: 1,
            coveredStickEnemyDist: 175,
            fakeBaitRange: 340,
            fakeCountCap: 1,
            stickProgressThreshold: 0.65,
            stickMinHp: 55,
            trials: 0,
            fitness: 0.52,
            lastUsedRound: -99,
            note: 'Seed: Balanced Cover-Stick / 1-Fake'
        },
        {
            id: 'CTD_2',
            farEnemyMarginSec: 0.25,
            minCoverAllies: 1,
            coveredStickEnemyDist: 145,
            fakeBaitRange: 280,
            fakeCountCap: 0,
            stickProgressThreshold: 0.55,
            stickMinHp: 45,
            trials: 0,
            fitness: 0.50,
            lastUsedRound: -99,
            note: 'Seed: Bold Stick on Cover/Far'
        }
    ];
}

function makeDefaultMacroT() {
    const tStrats = VALID_T_STRATS();
    return [
        { id: 'T_1', side: 'T', buyTier: 'FULL', callStyle: 'SYNC_PINCER', stratKey: tStrats.includes('SPLIT_A_LONG_GAP_SHORT') ? 'SPLIT_A_LONG_GAP_SHORT' : (tStrats[0] || 'DIRECT_A_LONG'), syncStageSec: 2.0, utilityTimingShift: -0.6, stalematePivotSec: 5.0, splitAggression: 0.62, trials: 0, wins: 0, fitness: 0.52, lastUsedRound: -99, note: 'Call: Sync A Split' },
        { id: 'T_2', side: 'T', buyTier: 'FULL', callStyle: 'FLASH_FLOOD', stratKey: tStrats.includes('MAZE_MID_LANE_RUSH') ? 'MAZE_MID_LANE_RUSH' : (tStrats[1] || 'GARDEN_A_SHORT'), syncStageSec: 0.6, utilityTimingShift: -1.4, stalematePivotSec: 4.5, splitAggression: 0.85, trials: 0, wins: 0, fitness: 0.52, lastUsedRound: -99, note: 'Call: Flash Flood B' },
        { id: 'T_3', side: 'T', buyTier: 'FULL', callStyle: 'FAKE_AND_HIT', stratKey: tStrats.includes('GARDEN_A_SHORT') ? 'GARDEN_A_SHORT' : (tStrats[0] || 'DIRECT_A_LONG'), syncStageSec: 1.4, utilityTimingShift: -1.0, stalematePivotSec: 4.8, splitAggression: 0.68, trials: 0, wins: 0, fitness: 0.51, lastUsedRound: -99, note: 'Call: Fake Opp -> Hit Site' },
        { id: 'T_4', side: 'T', buyTier: 'ECO',  callStyle: 'FLASH_FLOOD', stratKey: tStrats.includes('MAZE_TOP_BOTTOM_PINCER') ? 'MAZE_TOP_BOTTOM_PINCER' : (tStrats[2] || 'MAZE_MID_LANE_RUSH'), syncStageSec: 0.7, utilityTimingShift: -1.5, stalematePivotSec: 4.0, splitAggression: 0.90, trials: 0, wins: 0, fitness: 0.50, lastUsedRound: -99, note: 'Call: Eco Fast Hit' }
    ];
}

function makeDefaultMacroCT() {
    const ctStrats = VALID_CT_STRATS();
    return [
        { id: 'CT_1', side: 'CT', buyTier: 'FULL', formation: 'BALANCED',   rotateDiscipline: 'STANDARD',    posture: 'PASSIVE_HOLD',  retakeTempo: 'SYNC_PINCER', stratKey: ctStrats[0] || 'PATROL_A', utilityTimingShift: 0.0,  stalematePivotSec: 5.0, splitAggression: 0.45, trials: 0, wins: 0, fitness: 0.52, lastUsedRound: -99, note: 'Call: 2-1-2 Standard Hold' },
        { id: 'CT_2', side: 'CT', buyTier: 'FULL', formation: 'BALANCED',   rotateDiscipline: 'ANCHOR_LOCK', posture: 'EARLY_UTILITY', retakeTempo: 'SYNC_PINCER', stratKey: ctStrats[1] || 'PATROL_B', utilityTimingShift: -1.2, stalematePivotSec: 5.0, splitAggression: 0.60, trials: 0, wins: 0, fitness: 0.52, lastUsedRound: -99, note: 'Call: Anti-Fake + Early Util' },
        { id: 'CT_3', side: 'CT', buyTier: 'FULL', formation: 'MID_CRUNCH', rotateDiscipline: 'FAST_ROTATE', posture: 'INFO_PUSH',     retakeTempo: 'FAST_FLOOD',  stratKey: ctStrats[0] || 'PATROL_A', utilityTimingShift: -0.6, stalematePivotSec: 5.0, splitAggression: 0.75, trials: 0, wins: 0, fitness: 0.51, lastUsedRound: -99, note: 'Call: Info Push + Fast Retake' },
        { id: 'CT_4', side: 'CT', buyTier: 'ECO',  formation: 'STACK_A',    rotateDiscipline: 'FAST_ROTATE', posture: 'PASSIVE_HOLD',  retakeTempo: 'FAST_FLOOD',  stratKey: ctStrats[0] || 'PATROL_A', utilityTimingShift: 0.8,  stalematePivotSec: 5.0, splitAggression: 0.78, trials: 0, wins: 0, fitness: 0.50, lastUsedRound: -99, note: 'Call: Eco 3-Stack Gamble' }
    ];
}

function makeDefaultBrain() {
    return {
        version: 2,
        nextId: 120,
        generation: 0,
        totalMutations: 0,
        roundsProcessed: 0,
        hasReachedMaxMutations: false,
        lastAdaptationNote: 'Observing playstyle...',
        macro: {
            T: makeDefaultMacroT(),
            CT: makeDefaultMacroCT()
        },
        roles: makeDefaultRoles(),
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
        ctDefuse: makeDefaultCTDefuse(),
        reloadDiscipline: {
            safeDist: 380,
            lullTopOffRatio: 0.55,
            cautiousClipRatio: 0.30,
            preferCover: true,
            caughtReloading: 0,
            caughtDry: 0
        },
        enemyMacroProfile: makeDefaultEnemyMacroProfile(),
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

function isContradictoryRule(conditions) {
    if (!Array.isArray(conditions) || conditions.length === 0) return true;
    const seenGroups = new Set();
    for (let i = 0; i < conditions.length; i++) {
        const g = CONDITION_GROUP[conditions[i]];
        if (g) {
            if (seenGroups.has(g)) return true;
            seenGroups.add(g);
        }
    }
    return false;
}

function hydrateBrainUpgrade(parsed) {
    parsed.emergentRules = (parsed.emergentRules || []).filter(r => !isContradictoryRule(r.conditions));

    // Upgrade legacy macro.T entries with Team Calling fields & trim to compact MACRO_CAP
    if (Array.isArray(parsed.macro?.T)) {
        parsed.macro.T.forEach((m, idx) => {
            if (!m.callStyle) m.callStyle = T_CALL_STYLES[idx % T_CALL_STYLES.length];
            if (!Number.isFinite(m.syncStageSec)) m.syncStageSec = m.callStyle === 'SYNC_PINCER' ? 2.0 : (m.callStyle === 'FLASH_FLOOD' ? 0.6 : 1.3);
        });
        if (parsed.macro.T.length > MACRO_CAP) {
            parsed.macro.T.sort((a, b) => (b.fitness || 0) - (a.fitness || 0));
            parsed.macro.T.length = MACRO_CAP;
        }
    } else {
        parsed.macro.T = makeDefaultMacroT();
    }

    // Upgrade legacy macro.CT entries with CT Defensive Calling fields & trim to compact MACRO_CAP
    if (Array.isArray(parsed.macro?.CT)) {
        parsed.macro.CT.forEach((m, idx) => {
            if (!m.formation) m.formation = CT_FORMATIONS[idx % CT_FORMATIONS.length];
            if (!m.rotateDiscipline) m.rotateDiscipline = CT_ROTATE_MODES[idx % CT_ROTATE_MODES.length];
            if (!m.posture) m.posture = CT_POSTURES[idx % CT_POSTURES.length];
            if (!m.retakeTempo) m.retakeTempo = CT_RETAKE_TEMPOS[idx % CT_RETAKE_TEMPOS.length];
        });
        if (parsed.macro.CT.length > MACRO_CAP) {
            parsed.macro.CT.sort((a, b) => (b.fitness || 0) - (a.fitness || 0));
            parsed.macro.CT.length = MACRO_CAP;
        }
    } else {
        parsed.macro.CT = makeDefaultMacroCT();
    }

    if (!parsed.roles || typeof parsed.roles !== 'object') {
        parsed.roles = makeDefaultRoles();
        parsed.hasReachedMaxMutations = false;
    } else {
        const defRoles = makeDefaultRoles();
        for (const rk of ROLE_KEYS) {
            if (!Array.isArray(parsed.roles[rk]) || parsed.roles[rk].length === 0) {
                parsed.roles[rk] = defRoles[rk];
                parsed.hasReachedMaxMutations = false;
            }
        }
    }

    if (!Array.isArray(parsed.ctDefuse) || parsed.ctDefuse.length === 0) {
        parsed.ctDefuse = makeDefaultCTDefuse();
        parsed.hasReachedMaxMutations = false;
    }

    if (!parsed.reloadDiscipline) {
        parsed.reloadDiscipline = {
            safeDist: 380,
            lullTopOffRatio: 0.55,
            cautiousClipRatio: 0.30,
            preferCover: true,
            caughtReloading: 0,
            caughtDry: 0
        };
    }

    if (!parsed.enemyMacroProfile || !parsed.enemyMacroProfile.T || !parsed.enemyMacroProfile.CT) {
        parsed.enemyMacroProfile = makeDefaultEnemyMacroProfile();
    }

    return parsed;
}

function loadBrain() {
    if (brain) return brain;
    try {
        if (typeof localStorage !== 'undefined') {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && parsed.version === 2 && parsed.macro && parsed.emergentRules) {
                    brain = hydrateBrainUpgrade(parsed);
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

function countActiveMutations(b) {
    let roleCount = 0;
    if (b.roles) {
        for (const rk of ROLE_KEYS) roleCount += (b.roles[rk]?.length || 0);
    }
    return (b.macro?.T?.length || 0) +
        (b.macro?.CT?.length || 0) +
        (b.situational?.POST_PLANT_T?.length || 0) +
        (b.situational?.RETAKE_CT?.length || 0) +
        (b.situational?.SMOKE_SURVIVAL?.length || 0) +
        (b.micro?.CLOSE?.length || 0) +
        (b.micro?.MID?.length || 0) +
        (b.micro?.LONG?.length || 0) +
        (b.emergentRules?.length || 0) +
        (b.ctDefuse?.length || 0) +
        roleCount;
}

export function getEvolutionUIStatus() {
    const b = loadBrain();
    const rawActive = Math.max(0, Math.min(MAX_ACTIVE_MUTATIONS, countActiveMutations(b) - SEED_BASELINE));
    if (rawActive >= MAX_ACTIVE_MUTATIONS) b.hasReachedMaxMutations = true;
    const activeMutations = b.hasReachedMaxMutations ? MAX_ACTIVE_MUTATIONS : rawActive;
    return {
        generation: b.generation || 0,
        activeMutations,
        maxMutations: MAX_ACTIVE_MUTATIONS,
        isMaxed: activeMutations >= MAX_ACTIVE_MUTATIONS,
        totalMutations: b.totalMutations || 0,
        reflectionsMade: getReflectionCount(),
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

function makeFreshRoundCTDefuse() {
    return {
        attempted: false,
        stuckDecisions: 0,
        fakeDecisions: 0,
        lastFakeTime: -99,
        baitKillAfterFake: false,
        failureTags: []
    };
}

function makeFreshEnemyObs() {
    return {
        // Observations made by CT about T offense
        T: { siteAContacts: 0, siteBContacts: 0, firstContactSec: null, sawSplit: false, sawFake: false },
        // Observations made by T about CT defense
        CT: { siteAContacts: 0, siteBContacts: 0, fastRotates: 0, earlyInfoPush: false }
    };
}

const roundCtx = {
    roundKey: null,
    finalizedKey: null,
    startCtScore: 0,
    startTScore: 0,
    activeMacro: { T: null, CT: null },
    activeSit: { POST_PLANT_T: null, RETAKE_CT: null, SMOKE_SURVIVAL: null },
    activeCTDefuse: null,
    ctDefuse: makeFreshRoundCTDefuse(),
    enemyObs: makeFreshEnemyObs(),
    teamDamageDealt: { T: 0, CT: 0 },
    teamDamageTaken: { T: 0, CT: 0 },
    botStats: new Map(),
    failureTags: { T: [], CT: [] },
    lastAllyDeathTime: { T: -99, CT: -99 },
    lastAllyDeathPos: { T: null, CT: null }
};

function selectFromPool(pool, filterFn = null, currentRound = 0, probationLimit = PROBATION_TRIALS, bonusFn = null) {
    if (!pool || pool.length === 0) return null;
    const candidates = filterFn ? pool.filter(filterFn) : pool;
    const list = candidates.length > 0 ? candidates : pool;

    const probation = list.filter(s => (s.trials || 0) < probationLimit);
    if (probation.length > 0 && rnd() < 0.42) {
        probation.sort((a, b) => (a.trials || 0) - (b.trials || 0));
        return probation[0];
    }

    let totalWeight = 0;
    const weights = list.map(s => {
        const recentPenalty = (currentRound - (s.lastUsedRound ?? -99)) <= 1 ? 0.42 : 1.0;
        const counterBonus = bonusFn ? clamp(bonusFn(s), -0.25, 0.35) : 0;
        const effFit = clamp((s.fitness ?? 0.5) + counterBonus, 0.05, 1.15);
        const w = Math.exp(effFit * 3.2) * recentPenalty;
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
            bot,
            team: bot.team,
            archetype: bot.archetype || 'ANCHOR',
            dmgDealt: 0,
            dmgTaken: 0,
            kills: 0,
            utilUsed: 0,
            diedWithTradeAlly: false,
            diedIsolated: false,
            died: false,
            deathElapsed: 0,
            roleGene: null,
            microByRange: {},
            triggeredRules: new Set()
        });
    }
    return roundCtx.botStats.get(bot.id);
}

function ensureRoundContextStarted() {
    if (!isEvolutionActive()) return;
    loadBrain();
    const curKey = `${world.matchSeed || 0}_${matchState.roundNumber || 1}`;
    if (roundCtx.roundKey === curKey) return;

    if (roundCtx.roundKey && roundCtx.finalizedKey !== roundCtx.roundKey) {
        roundCtx.finalizedKey = roundCtx.roundKey;
        finalizeRoundReflection();
    }

    roundCtx.roundKey = curKey;
    roundCtx.startCtScore = matchState.ctScore || 0;
    roundCtx.startTScore = matchState.tScore || 0;
    roundCtx.activeMacro = { T: null, CT: null };
    roundCtx.activeSit = { POST_PLANT_T: null, RETAKE_CT: null, SMOKE_SURVIVAL: null };
    roundCtx.activeCTDefuse = null;
    roundCtx.ctDefuse = makeFreshRoundCTDefuse();
    roundCtx.enemyObs = makeFreshEnemyObs();
    roundCtx.teamDamageDealt = { T: 0, CT: 0 };
    roundCtx.teamDamageTaken = { T: 0, CT: 0 };
    roundCtx.botStats.clear();
    roundCtx.failureTags = { T: [], CT: [] };
    roundCtx.lastAllyDeathTime = { T: -99, CT: -99 };
    roundCtx.lastAllyDeathPos = { T: null, CT: null };

    onReflectionNewRound();
}

/* ==========================================================================
   ENEMY MACRO COUNTER-LEARNING PROFILE
   ========================================================================== */
export function getEnemyMacroProfile(myTeam) {
    if (!isEvolutionActive()) return null;
    const b = loadBrain();
    const enemyTeam = myTeam === 'CT' ? 'T' : 'CT';
    return b.enemyMacroProfile?.[enemyTeam] || null;
}

export function recordEnemyMacroObservation(observerTeam, eventType, siteKey = null) {
    if (!isEvolutionActive()) return;
    ensureRoundContextStarted();
    const enemyTeam = observerTeam === 'CT' ? 'T' : 'CT';
    const obs = roundCtx.enemyObs[enemyTeam];
    if (!obs) return;

    const elapsed = Math.max(0, 115 - (matchState.roundTimer || 0));

    if (enemyTeam === 'T') {
        if (siteKey === 'A') obs.siteAContacts++;
        else if (siteKey === 'B') obs.siteBContacts++;
        if (eventType === 'CONTACT' && obs.firstContactSec === null) {
            obs.firstContactSec = elapsed;
        }
        if (obs.siteAContacts >= 1 && obs.siteBContacts >= 1) {
            if (eventType === 'PLANT') obs.sawFake = true;
            else obs.sawSplit = true;
        }
    } else {
        if (siteKey === 'A') obs.siteAContacts++;
        else if (siteKey === 'B') obs.siteBContacts++;
        if (eventType === 'FAST_ROTATE') obs.fastRotates++;
        if (eventType === 'INFO_PUSH' && elapsed <= 18.0) obs.earlyInfoPush = true;
    }
}

function scoreMacroCounterFit(team, candidate) {
    const enemyProfile = getEnemyMacroProfile(team);
    if (!enemyProfile || (enemyProfile.samples || 0) < 2) return 0;
    let bonus = 0;

    if (team === 'CT') {
        // Counter T site bias, rushes, fakes & splits
        if (enemyProfile.siteABias >= 0.62 && candidate.formation === 'STACK_A') bonus += 0.22;
        if (enemyProfile.siteBBias >= 0.62 && candidate.formation === 'STACK_B') bonus += 0.22;
        if (enemyProfile.rushRate >= 0.55) {
            if (candidate.rotateDiscipline === 'FAST_ROTATE') bonus += 0.14;
            if (candidate.posture === 'EARLY_UTILITY') bonus += 0.14;
        }
        if (enemyProfile.fakeRate >= 0.35 && candidate.rotateDiscipline === 'ANCHOR_LOCK') {
            bonus += 0.22;
        }
        if (enemyProfile.splitRate >= 0.45 && candidate.formation === 'MID_CRUNCH') {
            bonus += 0.16;
        }
    } else {
        // Counter CT stacks, fast rotates & aggressive info pushes
        const candSite = T_STRATEGIES[candidate.stratKey]?.targetSite || 'A';
        if (enemyProfile.siteABias >= 0.62 && candSite === 'B') bonus += 0.20;
        if (enemyProfile.siteBBias >= 0.62 && candSite === 'A') bonus += 0.20;
        if (enemyProfile.fastRotateRate >= 0.50 && candidate.callStyle === 'FAKE_AND_HIT') bonus += 0.22;
        if (enemyProfile.stackRate >= 0.40 && (candidate.callStyle === 'SYNC_PINCER' || candidate.callStyle === 'LURK_SPLIT')) bonus += 0.16;
        if (enemyProfile.infoPushRate >= 0.40 && candidate.callStyle === 'FLASH_FLOOD') bonus += 0.12;
    }

    return bonus;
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

    // During a coordinated T FLASH_FLOOD / SYNC_PINCER main breach, suppress solo-disruptive passive rules for breachers
    const tCall = (bot.team === 'T' && !c4State.isPlanted) ? world.tActiveTeamCall : null;
    const isBreachSquadMember = Boolean(
        tCall &&
        (tCall.callStyle === 'FLASH_FLOOD' || tCall.callStyle === 'SYNC_PINCER') &&
        bot.id !== tCall.lurkerBotId &&
        bot.id !== tCall.fakeBotId
    );

    let bestRule = null;
    let bestScore = -Infinity;
    for (let i = 0; i < rules.length; i++) {
        const rule = rules[i];
        if (!rule.conditions || rule.conditions.length === 0) continue;
        if (isBreachSquadMember && bot.archetype === 'ENTRY' &&
            (rule.action === 'SILENT_HOLD' || rule.action === 'KITE_COVER')) {
            continue;
        }
        let matches = true;
        for (let c = 0; c < rule.conditions.length; c++) {
            if (!ctxTags.has(rule.conditions[c])) {
                matches = false;
                break;
            }
        }
        if (!matches) continue;

        const explorationBoost = (rule.trials || 0) < MICRO_PROBATION_TRIALS ? 0.18 : 0;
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
    ensureRoundContextStarted();
    loadBrain();
    if (!roundCtx.activeMacro[team]) {
        const tier = getBuyTier(team);
        const chosen = selectFromPool(
            brain.macro[team],
            s => s.buyTier === tier,
            brain.roundsProcessed,
            PROBATION_TRIALS,
            s => scoreMacroCounterFit(team, s)
        );
        roundCtx.activeMacro[team] = chosen;
        if (chosen) chosen.lastUsedRound = brain.roundsProcessed;
    }
    return roundCtx.activeMacro[team];
}

export function getActiveTCall() {
    return getActiveMacroPlaybook('T');
}

export function getActiveCTCall() {
    return getActiveMacroPlaybook('CT');
}

export function getBotRoleGenes(bot) {
    if (!isEvolutionActive() || !bot || !bot.isBot) return null;
    ensureRoundContextStarted();
    loadBrain();
    const roleKey = ROLE_KEYS.includes(bot.archetype) ? bot.archetype : 'ANCHOR';
    const st = getBotStat(bot);
    st.archetype = roleKey;
    if (!st.roleGene) {
        const pool = brain.roles?.[roleKey];
        const chosen = selectFromPool(pool, null, brain.roundsProcessed, PROBATION_TRIALS);
        st.roleGene = chosen;
        bot._evoRoleGene = chosen;
        if (chosen) chosen.lastUsedRound = brain.roundsProcessed;
    }
    return st.roleGene;
}

export function getActiveSituationalTactic(phaseKey) {
    if (!isEvolutionActive()) return null;
    ensureRoundContextStarted();
    loadBrain();
    if (!roundCtx.activeSit[phaseKey]) {
        const chosen = selectFromPool(brain.situational[phaseKey], null, brain.roundsProcessed, PROBATION_TRIALS);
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
        const gene = selectFromPool(brain.micro[bucket], null, brain.roundsProcessed, MICRO_PROBATION_TRIALS);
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
    // Keep pre-plant T breachers on the team call instead of peeling off to solo player lurk spots
    if (bot.team === 'T' && !c4State.isPlanted && world.livingT.length >= 2) {
        const tCall = world.tActiveTeamCall;
        const isAllowedLurker = Boolean(tCall && (bot.id === tCall.lurkerBotId || bot.id === tCall.fakeBotId));
        if (!isAllowedLurker) return null;
    }
    loadBrain();
    const phase = c4State.isPlanted ? 'POST_PLANT' : 'PRE_PLANT';
    const pool = (brain.discoveredSpots || []).filter(sp =>
        sp.side === bot.team &&
        sp.phase === phase &&
        Math.hypot(sp.x - refX, sp.y - refY) <= maxDist &&
        !checkWallCollision(sp.x, sp.y, (bot.radius || 18) + 4)
    );
    if (pool.length === 0) return null;
    return selectFromPool(pool, null, brain.roundsProcessed, PROBATION_TRIALS);
}

// Exposes discovered spots as ready-to-use pocket objects for updateAreaControlZone()
export function getDiscoveredZonePockets(bot, refX, refY, maxDist = 520, limit = 2) {
    if (!isEvolutionActive() || !bot) return [];
    loadBrain();
    const phase = c4State.isPlanted ? 'POST_PLANT' : 'PRE_PLANT';
    const matches = (brain.discoveredSpots || [])
        .filter(sp =>
            sp.side === bot.team &&
            sp.phase === phase &&
            Math.hypot(sp.x - refX, sp.y - refY) <= maxDist &&
            !checkWallCollision(sp.x, sp.y, (bot.radius || 18) + 4)
        )
        .sort((a, b) => (b.fitness || 0) - (a.fitness || 0))
        .slice(0, limit);

    return matches.map(sp => {
        const watchX = Math.max(80, Math.min(2480, Math.round(sp.x + Math.cos(sp.angle || 0) * 260)));
        const watchY = Math.max(80, Math.min(1920, Math.round(sp.y + Math.sin(sp.angle || 0) * 260)));
        return {
            id: sp.id,
            x: sp.x,
            y: sp.y,
            peekX: sp.x,
            peekY: sp.y,
            watchX,
            watchY,
            laneGroup: 'EVO_DISCOVERED',
            weight: 30 + Math.round((sp.fitness || 0.5) * 14)
        };
    });
}

// Combines System 1 (evolved POST_PLANT_T) + System 2 (Reflection overrides)
export function getEffectivePostPlantConfig() {
    if (!isEvolutionActive()) return null;
    const base = getActiveSituationalTactic('POST_PLANT_T');
    const dir = getReflectionDirectives();
    if (!base && !dir) return null;
    return {
        smokeBaitMode: dir?.forceSmokeDecoyOutside ? 'DECOY_OUTSIDE' : (base?.smokeBaitMode || 'DECOY_OUTSIDE'),
        repositionSec: dir?.repositionSecOverride ?? (base?.repositionSec || 7.5)
    };
}

// Combines System 1 (evolved RETAKE_CT) + System 2 (Reflection overrides)
export function getEffectiveRetakeConfig() {
    if (!isEvolutionActive()) return null;
    const base = getActiveSituationalTactic('RETAKE_CT');
    const dir = getReflectionDirectives();
    if (!base && !dir) return null;
    return {
        fakeDefuseCap: dir?.fakeDefuseCapOverride ?? (base?.fakeDefuseCap ?? 1),
        smokeBeforeDefuse: dir?.forceSmokeBeforeDefuse ?? (base?.smokeBeforeDefuse ?? true)
    };
}

// CT-specific defuse decision genome (Fake vs. Insist-Stick on Teammate Cover or Far Enemy)
export function getActiveCTDefuseTactic() {
    if (!isEvolutionActive()) return null;
    ensureRoundContextStarted();
    loadBrain();
    if (!roundCtx.activeCTDefuse) {
        const chosen = selectFromPool(brain.ctDefuse, null, brain.roundsProcessed, PROBATION_TRIALS);
        roundCtx.activeCTDefuse = chosen;
        if (chosen) chosen.lastUsedRound = brain.roundsProcessed;
    }
    return roundCtx.activeCTDefuse;
}

export function onEvoCTDefuseDecision(bot, tactic, reason = '') {
    if (!isEvolutionActive() || !bot || bot.team !== 'CT') return;
    getActiveCTDefuseTactic();
    roundCtx.ctDefuse.attempted = true;

    if (tactic === 'STICK_DEFUSE') {
        roundCtx.ctDefuse.stuckDecisions += 1;
        bot._evoLastStickTime = world.gameTime;
        bot._evoLastStickReason = reason || 'PRESSURE';
    } else if (tactic === 'FAKE_DEFUSE') {
        roundCtx.ctDefuse.fakeDecisions += 1;
        roundCtx.ctDefuse.lastFakeTime = world.gameTime;
    }
}

// Combines System 1 (macro.CT.utilityTimingShift + posture) + System 2 (ctTempoShift)
export function getEffectiveCTUtilityShift() {
    if (!isEvolutionActive()) return 0;
    const macroCT = getActiveMacroPlaybook('CT');
    const dir = getReflectionDirectives();
    const postureShift = macroCT?.posture === 'EARLY_UTILITY'
        ? -1.0
        : (macroCT?.posture === 'PASSIVE_HOLD' ? 0.8 : 0);
    const raw = (macroCT?.utilityTimingShift || 0) + postureShift + (dir?.ctTempoShift || 0);
    return clamp(raw, -2.5, 2.5);
}

// Returns reload timing thresholds (smart tactical defaults outside DOOM; learned in DOOM)
export function getEffectiveReloadConfig() {
    if (!isEvolutionActive()) {
        return {
            safeDist: 380,
            lullTopOffRatio: 0.55,
            cautiousClipRatio: 0.30,
            preferCover: true
        };
    }
    const b = loadBrain();
    const rd = b.reloadDiscipline || {};
    return {
        safeDist: clamp(rd.safeDist ?? 380, 260, 540),
        lullTopOffRatio: clamp(rd.lullTopOffRatio ?? 0.55, 0.38, 0.72),
        cautiousClipRatio: clamp(rd.cautiousClipRatio ?? 0.30, 0.14, 0.44),
        preferCover: rd.preferCover !== false
    };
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
        if (actionType === 'UTILITY') {
            const st = getBotStat(char);
            st.utilUsed += 1;
        }
    }
}

export function shouldEvacuateSmokeNow(bot, enclosingCluster) {
    if (!isEvolutionActive() || !bot || !enclosingCluster) return false;
    const emergent = evaluateEmergentAction(bot, 260);
    if (emergent === 'PUSH_SMOKE') {
        bot.smokePushCommitted = true;
        bot.smokePushCommitUntil = Math.max(bot.smokePushCommitUntil || 0, world.gameTime + 1.8);
        return true;
    }

    const roleGene = getBotRoleGenes(bot);
    if (bot.team === 'T' && !c4State.isPlanted && bot.archetype === 'ENTRY' &&
        world.tActiveTeamCall?.callStyle === 'FLASH_FLOOD' &&
        (roleGene?.smokePushBias ?? 0.5) >= 0.60) {
        bot.smokePushCommitted = true;
        bot.smokePushCommitUntil = Math.max(bot.smokePushCommitUntil || 0, world.gameTime + 1.6);
        return true;
    }

    const dir = getReflectionDirectives();
    if (dir?.forceSmokeDecoyOutside && bot.team === 'T' && c4State.isPlanted && isInsideSmoke(bot.x, bot.y, 10)) {
        return true;
    }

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
    const involvesPlayer = attacker === world.player || victim === world.player;
    const duelWeight = involvesPlayer ? 1.0 : 0.35;

    // Record enemy site contact for Enemy Macro Counter-Learning
    const contactSite = attacker.y <= 680 ? 'A' : (attacker.y >= 1320 ? 'B' : null);
    if (contactSite) {
        recordEnemyMacroObservation(victim.team, 'CONTACT', contactSite);
    }

    if (attacker.isBot) {
        const st = getBotStat(attacker);
        st.dmgDealt += damage;
        if (killed) {
            st.kills++;
            if (attacker.team === 'CT' && c4State.isPlanted && (now - (roundCtx.ctDefuse.lastFakeTime || -99)) <= 3.5) {
                roundCtx.ctDefuse.baitKillAfterFake = true;
            }
            recordDiscoveredSpot(attacker.x, attacker.y, attacker.angle, attacker.team, involvesPlayer ? 0.80 : 0.65);
            if (attacker._evoActiveRule) {
                const r = attacker._evoActiveRule;
                r.trials = (r.trials || 0) + duelWeight;
                const lr = 0.25 * duelWeight;
                r.fitness = clamp(r.fitness * (1 - lr) + 0.90 * lr, 0.05, 0.98);
            }
        }
        roundCtx.teamDamageDealt[attacker.team] += damage;
    } else if (attacker === world.player && killed) {
        // Only copy player off-angles on CT defense or post-plant (avoid turning pre-plant T attackers into solo lurkers)
        if (attacker.team === 'CT' || c4State.isPlanted) {
            recordDiscoveredSpot(attacker.x, attacker.y, attacker.angle, attacker.team, 0.78);
        }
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
            reflectOnBotDeath(victim, attacker, weaponKey, duelWeight);
        }
    }
}

function reflectOnBotDeath(bot, killer, weaponKey, duelWeight = 1.0) {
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
    stat.died = true;
    stat.deathElapsed = Math.max(0, 115 - (matchState.roundTimer || 0));
    stat.diedWithTradeAlly = allyNearby;
    stat.diedIsolated = !allyNearby && mates.length >= 1;
    if (stat.diedIsolated) tags.push('ISOLATED_DEATH');

    // Learn reload timing from reload deaths vs. running dry mid-fight
    const rd = brain.reloadDiscipline;
    if (rd) {
        const diedReloading = Boolean(bot.isReloading || (bot._reloadStartedAt && (now - bot._reloadStartedAt) <= 1.2));
        const curClip = bot.getCurrentClip ? bot.getCurrentClip() : 1;
        if (diedReloading) {
            tags.push('RELOAD_CAUGHT');
            rd.caughtReloading = (rd.caughtReloading || 0) + 1;
            const step = isPlayerKill ? 1.0 : 0.35;
            if ((bot._reloadStartClip || 0) > 0) {
                rd.safeDist = Math.round(clamp(rd.safeDist + 26 * step, 260, 540));
                rd.cautiousClipRatio = Number(clamp(rd.cautiousClipRatio - 0.03 * step, 0.14, 0.44).toFixed(2));
                rd.preferCover = true;
            }
        } else if (curClip <= 0) {
            tags.push('DRY_FIRE_CAUGHT');
            rd.caughtDry = (rd.caughtDry || 0) + 1;
            const step = isPlayerKill ? 1.0 : 0.35;
            rd.lullTopOffRatio = Number(clamp(rd.lullTopOffRatio + 0.04 * step, 0.38, 0.72).toFixed(2));
            rd.cautiousClipRatio = Number(clamp(rd.cautiousClipRatio + 0.02 * step, 0.14, 0.44).toFixed(2));
        }
    }

    // CT Defuse Forensics: attribute why a sticking defuser was killed so brain.ctDefuse adapts
    if (bot.team === 'CT' && c4State.isPlanted &&
        (bot.isDefusing || (now - (bot._evoLastStickTime || -99)) <= 0.85)) {
        const stickReason = bot._evoLastStickReason || '';
        if (stickReason === 'ENEMY_FAR') {
            tags.push('MISJUDGED_FAR_STICK');
            roundCtx.ctDefuse.failureTags.push('MISJUDGED_FAR_STICK');
        } else if (stickReason === 'TEAMMATE_COVER' || allyNearby) {
            tags.push('COVER_FAILED_STICK');
            roundCtx.ctDefuse.failureTags.push('COVER_FAILED_STICK');
        } else {
            tags.push('UNCOVERED_STICK_DEATH');
            roundCtx.ctDefuse.failureTags.push('UNCOVERED_STICK_DEATH');
        }
    }

    // Feed System 2 (Reflection)
    recordReflectionDeath(bot, killer, tags, isPlayerKill);

    const wepCost = (bot.primaryKey ? WEAPONS[bot.primaryKey]?.price : 0) || 400;
    const valueRatio = clamp((stat.dmgDealt + stat.kills * 60) / Math.max(80, wepCost * 0.045), 0, 1.5);
    const stallScore = clamp(stat.deathElapsed / 45, 0, 1);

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
        usedMicro.trials = (usedMicro.trials || 0) + duelWeight;
        const alpha = (usedMicro.trials <= 3 ? 0.35 : 0.18) * duelWeight;
        usedMicro.fitness = usedMicro.fitness * (1 - alpha) + duelFitness * alpha;
    }

    stat.triggeredRules.forEach(ruleId => {
        const r = (brain.emergentRules || []).find(item => item.id === ruleId);
        if (r) {
            r.trials = (r.trials || 0) + duelWeight;
            const alpha = (r.trials <= 3 ? 0.35 : 0.20) * duelWeight;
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

    if (tags.length > 0 && (isPlayerKill || rnd() < 0.35)) {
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
function evolvePool(pool, maxCap, mutateFn, directedTags, probationLimit = PROBATION_TRIALS) {
    if (!pool || pool.length === 0) return null;

    // Auto-clean stale probation experiments that went 12+ rounds without getting tested
    for (let i = pool.length - 1; i >= 0; i--) {
        const s = pool[i];
        if ((s.trials || 0) < probationLimit &&
            s.createdRound !== undefined &&
            (brain.roundsProcessed - s.createdRound) >= 12 &&
            pool.length > 2) {
            pool.splice(i, 1);
        }
    }

    pool.sort((a, b) => (b.fitness || 0) - (a.fitness || 0));
    const elites = new Set(pool.filter(s => (s.trials || 0) >= probationLimit).slice(0, ELITE_COUNT));

    // Protect at least 1 strategy per buyTier in Macro pools so ECO/FORCE tiers never go extinct
    const tierCounts = {};
    for (let i = 0; i < pool.length; i++) {
        if (pool[i].buyTier) tierCounts[pool[i].buyTier] = (tierCounts[pool[i].buyTier] || 0) + 1;
    }

    const activeProbation = pool.filter(s => (s.trials || 0) < probationLimit).length;
    if (activeProbation >= 2) return null;

    if (pool.length >= maxCap) {
        let worstIdx = -1;
        let worstFit = Infinity;
        for (let i = 0; i < pool.length; i++) {
            const s = pool[i];
            if (elites.has(s) || (s.trials || 0) < probationLimit) continue;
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
    const child = {
        ...parent,
        id: `${parent.side}_${nextId}`,
        trials: 0,
        wins: 0,
        fitness: 0.50,
        lastUsedRound: -99,
        parentId: parent.id
    };

    if (parent.side === 'T') {
        const stratPool = VALID_T_STRATS();
        if (tags.includes('PREDICTABILITY_READ') && stratPool.length > 1) {
            const alts = stratPool.filter(k => k !== parent.stratKey);
            child.stratKey = pick(alts);
            child.callStyle = rnd() < 0.55 ? 'FAKE_AND_HIT' : 'SYNC_PINCER';
            child.utilityTimingShift = Number(clamp((parent.utilityTimingShift || 0) + (rnd() < 0.5 ? -1.2 : 1.2), -2.5, 2.5).toFixed(2));
            child.note = `T Call: Anti-Read ${child.callStyle}`;
        } else if (tags.includes('ISOLATED_DEATH')) {
            child.callStyle = rnd() < 0.65 ? 'FLASH_FLOOD' : 'SYNC_PINCER';
            child.syncStageSec = Number(clamp((parent.syncStageSec ?? 1.5) + 0.5, 0.5, 3.2).toFixed(2));
            child.stalematePivotSec = Number(clamp((parent.stalematePivotSec || 5.0) - 0.6, 3.5, 8.0).toFixed(2));
            child.splitAggression = Number(clamp((parent.splitAggression || 0.6) + 0.15, 0.25, 0.95).toFixed(2));
            child.note = `T Call: Tighter ${child.callStyle}`;
        } else {
            if (rnd() < 0.55 && stratPool.length > 1) child.stratKey = pick(stratPool);
            if (rnd() < 0.55) child.callStyle = pick(T_CALL_STYLES);
            child.syncStageSec = Number(clamp((parent.syncStageSec ?? 1.4) + (rnd() - 0.5) * 1.0, 0.5, 3.2).toFixed(2));
            child.stalematePivotSec = Number(clamp((parent.stalematePivotSec || 5.0) + (rnd() - 0.5) * 1.8, 3.5, 8.0).toFixed(2));
            child.utilityTimingShift = Number(clamp((parent.utilityTimingShift || 0) + (rnd() - 0.5) * 1.8, -2.5, 2.5).toFixed(2));
            child.splitAggression = Number(clamp((parent.splitAggression || 0.6) + (rnd() - 0.5) * 0.25, 0.25, 0.95).toFixed(2));
            child.note = `T Call: ${child.callStyle}`;
        }
        return child;
    }

    // CT Defensive Team Calling Mutation
    const ctObs = brain.enemyMacroProfile?.T;
    if (tags.includes('PREDICTABILITY_READ')) {
        child.formation = pick(CT_FORMATIONS);
        child.posture = rnd() < 0.5 ? 'INFO_PUSH' : 'EARLY_UTILITY';
        child.utilityTimingShift = Number(clamp((parent.utilityTimingShift || 0) + (rnd() < 0.5 ? -1.2 : 1.2), -2.5, 2.5).toFixed(2));
        child.note = `CT Call: ${child.formation} / ${child.posture}`;
    } else if (tags.includes('ISOLATED_DEATH')) {
        child.formation = (ctObs && ctObs.siteABias > 0.58) ? 'STACK_A' : ((ctObs && ctObs.siteBBias > 0.58) ? 'STACK_B' : 'BALANCED');
        child.rotateDiscipline = 'FAST_ROTATE';
        child.retakeTempo = 'SYNC_PINCER';
        child.note = `CT Call: ${child.formation} Fast-Help`;
    } else {
        if (rnd() < 0.5) child.formation = pick(CT_FORMATIONS);
        if (rnd() < 0.45) child.rotateDiscipline = pick(CT_ROTATE_MODES);
        if (rnd() < 0.45) child.posture = pick(CT_POSTURES);
        if (rnd() < 0.45) child.retakeTempo = pick(CT_RETAKE_TEMPOS);
        child.utilityTimingShift = Number(clamp((parent.utilityTimingShift || 0) + (rnd() - 0.5) * 1.8, -2.5, 2.5).toFixed(2));
        child.note = `CT Call: ${child.formation} (${child.rotateDiscipline})`;
    }
    return child;
}

function mutateRole(roleKey) {
    return (parent, tags, nextId) => {
        const child = { ...parent, id: `R_${roleKey.slice(0, 3)}_${nextId}`, trials: 0, fitness: 0.50, lastUsedRound: -99, parentId: parent.id };
        if (roleKey === 'ENTRY') {
            child.commitBias = Number(clamp((parent.commitBias ?? 0.65) + (rnd() - 0.5) * 0.24, 0.25, 0.95).toFixed(2));
            child.swingBonus = Math.round(clamp((parent.swingBonus ?? 6) + (rnd() - 0.5) * 8, 0, 16));
            child.burstDelta = clamp((parent.burstDelta ?? 0) + (rnd() < 0.45 ? (rnd() < 0.5 ? 1 : -1) : 0), -1, 2);
            child.smokePushBias = Number(clamp((parent.smokePushBias ?? 0.6) + (rnd() - 0.5) * 0.26, 0.20, 0.95).toFixed(2));
            child.note = `Role Entry (Commit ${Math.round(child.commitBias * 100)}%)`;
        } else if (roleKey === 'SUPPORT') {
            child.utilTimingShift = Number(clamp((parent.utilTimingShift ?? -0.4) + (rnd() - 0.5) * 1.2, -2.0, 1.5).toFixed(2));
            child.utilLeadBias = Number(clamp((parent.utilLeadBias ?? 0.78) + (rnd() - 0.5) * 0.22, 0.35, 0.98).toFixed(2));
            child.tradeDiscipline = Number(clamp((parent.tradeDiscipline ?? 0.75) + (rnd() - 0.5) * 0.22, 0.35, 0.98).toFixed(2));
            child.lurkBias = Number(clamp((parent.lurkBias ?? 0.35) + (rnd() - 0.5) * 0.24, 0.10, 0.80).toFixed(2));
            child.note = `Role Support (Util ${child.utilTimingShift}s)`;
        } else if (roleKey === 'ANCHOR') {
            child.stallBias = Number(clamp((parent.stallBias ?? 0.70) + (rnd() - 0.5) * 0.24, 0.25, 0.95).toFixed(2));
            child.repositionDelta = Number(clamp((parent.repositionDelta ?? 0) + (rnd() - 0.5) * 2.0, -2.5, 3.0).toFixed(1));
            child.suppressVsKite = Number(clamp((parent.suppressVsKite ?? 0.55) + (rnd() - 0.5) * 0.26, 0.15, 0.90).toFixed(2));
            child.commitBias = Number(clamp((parent.commitBias ?? 0.35) + (rnd() - 0.5) * 0.18, 0.15, 0.65).toFixed(2));
            child.note = `Role Anchor (Stall ${Math.round(child.stallBias * 100)}%)`;
        } else {
            child.holdPatience = Number(clamp((parent.holdPatience ?? 0.65) + (rnd() - 0.5) * 0.24, 0.25, 0.95).toFixed(2));
            child.postKillShiftBias = Number(clamp((parent.postKillShiftBias ?? 0.60) + (rnd() - 0.5) * 0.26, 0.20, 0.95).toFixed(2));
            child.standoffAggro = Number(clamp((parent.standoffAggro ?? 0.55) + (rnd() - 0.5) * 0.24, 0.20, 0.90).toFixed(2));
            child.note = `Role AWPer (Patience ${Math.round(child.holdPatience * 100)}%)`;
        }
        return child;
    };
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
            child.repositionSec = Number(clamp((parent.repositionSec || 7.5) + (rnd() - 0.5) * 3.0, 5.0, 12.0).toFixed(1));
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
            child.coverKiteBias = Number(clamp((parent.coverKiteBias || 0.6) + 0.15, 0.15, 0.95).toFixed(2));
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

function mutateCTDefuse(parent, tags, nextId) {
    const child = {
        ...parent,
        id: `CTD_${nextId}`,
        trials: 0,
        fitness: 0.50,
        lastUsedRound: -99,
        parentId: parent.id
    };

    if (tags.includes('MISJUDGED_FAR_STICK')) {
        child.farEnemyMarginSec = Number(clamp((parent.farEnemyMarginSec ?? 0.5) + 0.35, -0.2, 1.6).toFixed(2));
        child.fakeCountCap = clamp((parent.fakeCountCap ?? 1) + (rnd() < 0.6 ? 1 : 0), 0, 2);
        child.note = 'CT Defuse: Safer Far-Stick Margin';
    } else if (tags.includes('COVER_FAILED_STICK')) {
        child.coveredStickEnemyDist = Math.round(clamp((parent.coveredStickEnemyDist ?? 175) + 35, 115, 260));
        child.minCoverAllies = rnd() < 0.65 ? 2 : 1;
        child.stickMinHp = Math.round(clamp((parent.stickMinHp ?? 55) + 10, 35, 80));
        child.note = 'CT Defuse: Stricter Cover Trust';
    } else if (tags.includes('UNCOVERED_STICK_DEATH')) {
        child.fakeCountCap = clamp((parent.fakeCountCap ?? 1) + 1, 1, 2);
        child.fakeBaitRange = Math.round(clamp((parent.fakeBaitRange ?? 340) + 45, 220, 480));
        child.stickProgressThreshold = Number(clamp((parent.stickProgressThreshold ?? 0.65) + 0.08, 0.45, 0.85).toFixed(2));
        child.note = 'CT Defuse: Fake-Bait Nearby Enemy';
    } else if (tags.includes('OVERFAKED_TIMEOUT')) {
        child.fakeCountCap = clamp((parent.fakeCountCap ?? 1) - 1, 0, 2);
        child.farEnemyMarginSec = Number(clamp((parent.farEnemyMarginSec ?? 0.5) - 0.30, -0.2, 1.6).toFixed(2));
        child.coveredStickEnemyDist = Math.round(clamp((parent.coveredStickEnemyDist ?? 175) - 25, 115, 260));
        child.note = 'CT Defuse: Commit Faster (Less Fake)';
    } else {
        child.farEnemyMarginSec = Number(clamp((parent.farEnemyMarginSec ?? 0.5) + (rnd() - 0.5) * 0.5, -0.2, 1.6).toFixed(2));
        child.minCoverAllies = rnd() < 0.35 ? (parent.minCoverAllies === 1 ? 2 : 1) : (parent.minCoverAllies || 1);
        child.coveredStickEnemyDist = Math.round(clamp((parent.coveredStickEnemyDist ?? 175) + (rnd() - 0.5) * 50, 115, 260));
        child.fakeBaitRange = Math.round(clamp((parent.fakeBaitRange ?? 340) + (rnd() - 0.5) * 80, 220, 480));
        child.fakeCountCap = clamp((parent.fakeCountCap ?? 1) + (rnd() < 0.4 ? (rnd() < 0.5 ? 1 : -1) : 0), 0, 2);
        child.stickProgressThreshold = Number(clamp((parent.stickProgressThreshold ?? 0.65) + (rnd() - 0.5) * 0.14, 0.45, 0.85).toFixed(2));
        child.stickMinHp = Math.round(clamp((parent.stickMinHp ?? 55) + (rnd() - 0.5) * 18, 35, 80));
        child.note = `CT Defuse Trial #${nextId}`;
    }
    return child;
}

function mutateEmergentRule(parent, tags, nextId) {
    const pickCompatibleConds = (seedList) => {
        const chosen = [];
        const usedGroups = new Set();
        const tryAdd = (c) => {
            if (!c || chosen.includes(c)) return false;
            const grp = CONDITION_GROUP[c];
            if (grp && usedGroups.has(grp)) return false;
            chosen.push(c);
            if (grp) usedGroups.add(grp);
            return true;
        };

        for (let i = 0; i < seedList.length; i++) tryAdd(seedList[i]);
        const targetCount = rnd() < 0.65 ? 2 : 3;
        let guard = 0;
        while (chosen.length < targetCount && guard++ < 25) {
            tryAdd(pick(CONDITION_VOCAB));
        }
        return chosen;
    };

    const seed = (rnd() < 0.45 || !parent?.conditions?.length)
        ? []
        : parent.conditions.slice(0, Math.max(1, parent.conditions.length - 1));
    const condArr = pickCompatibleConds(seed);
    const action = (rnd() < 0.65 || !parent?.action) ? pick(ACTION_VOCAB) : parent.action;

    const sig = `${condArr.slice().sort().join('+')}=>${action}`;
    const exists = (brain.emergentRules || []).some(r =>
        `${(r.conditions || []).slice().sort().join('+')}=>${r.action}` === sig
    );
    if (exists) return null;

    return {
        id: `ER_${nextId}`,
        conditions: condArr,
        action,
        trials: 0,
        fitness: 0.50,
        note: `IF ${condArr.join('+')} -> ${action}`
    };
}

function promoteReflectedRule(ruleSpec) {
    if (!ruleSpec || !Array.isArray(ruleSpec.conditions) || !ruleSpec.action) return;
    const pool = brain.emergentRules;
    const sig = `${ruleSpec.conditions.slice().sort().join('+')}=>${ruleSpec.action}`;
    const existing = pool.find(r => `${(r.conditions || []).slice().sort().join('+')}=>${r.action}` === sig);
    if (existing) {
        existing.fitness = clamp((existing.fitness || 0.5) + 0.10, 0.1, 0.98);
        return;
    }
    if (pool.length >= EMERGENT_RULE_CAP) {
        pool.sort((a, b) => (b.fitness || 0) - (a.fitness || 0));
        pool.pop();
    }
    pool.push({
        id: `ER_${++brain.nextId}`,
        conditions: ruleSpec.conditions.slice(),
        action: ruleSpec.action,
        trials: 1,
        fitness: 0.66,
        createdRound: brain.roundsProcessed,
        note: ruleSpec.note || 'System-2 Promoted Rule'
    });
    brain.totalMutations++;
}

function updateEnemyMacroProfileAtRoundEnd() {
    const prof = brain.enemyMacroProfile;
    if (!prof) return;
    const lr = 0.22;

    // Update observed T tendencies (used by CT to counter-call)
    const tObs = roundCtx.enemyObs.T;
    const tSiteTotal = tObs.siteAContacts + tObs.siteBContacts;
    const plantedSite = c4State.plantSite;
    if (tSiteTotal > 0 || plantedSite) {
        const hitA = plantedSite === 'A' ? 1 : (plantedSite === 'B' ? 0 : (tObs.siteAContacts / Math.max(1, tSiteTotal)));
        const hitB = 1 - hitA;
        prof.T.siteABias = Number((prof.T.siteABias * (1 - lr) + hitA * lr).toFixed(3));
        prof.T.siteBBias = Number((prof.T.siteBBias * (1 - lr) + hitB * lr).toFixed(3));
        const wasRush = tObs.firstContactSec !== null && tObs.firstContactSec <= 13.0 ? 1 : 0;
        prof.T.rushRate = Number((prof.T.rushRate * (1 - lr) + wasRush * lr).toFixed(3));
        prof.T.splitRate = Number((prof.T.splitRate * (1 - lr) + (tObs.sawSplit ? 1 : 0) * lr).toFixed(3));
        prof.T.fakeRate = Number((prof.T.fakeRate * (1 - lr) + (tObs.sawFake ? 1 : 0) * lr).toFixed(3));
        prof.T.samples = (prof.T.samples || 0) + 1;
    }

    // Update observed CT tendencies (used by T to counter-call)
    const ctObs = roundCtx.enemyObs.CT;
    const ctTotal = ctObs.siteAContacts + ctObs.siteBContacts;
    if (ctTotal > 0 || ctObs.fastRotates > 0 || ctObs.earlyInfoPush) {
        if (ctTotal > 0) {
            const ctA = ctObs.siteAContacts / ctTotal;
            const ctB = ctObs.siteBContacts / ctTotal;
            prof.CT.siteABias = Number((prof.CT.siteABias * (1 - lr) + ctA * lr).toFixed(3));
            prof.CT.siteBBias = Number((prof.CT.siteBBias * (1 - lr) + ctB * lr).toFixed(3));
            const stacked = Math.abs(ctObs.siteAContacts - ctObs.siteBContacts) >= 2 ? 1 : 0;
            prof.CT.stackRate = Number((prof.CT.stackRate * (1 - lr) + stacked * lr).toFixed(3));
        }
        prof.CT.fastRotateRate = Number((prof.CT.fastRotateRate * (1 - lr) + (ctObs.fastRotates > 0 ? 1 : 0) * lr).toFixed(3));
        prof.CT.infoPushRate = Number((prof.CT.infoPushRate * (1 - lr) + (ctObs.earlyInfoPush ? 1 : 0) * lr).toFixed(3));
        prof.CT.samples = (prof.CT.samples || 0) + 1;
    }
}

// Side-aware fitness scoring for the 4 shared Role Adaptation pools
function scoreAndEvolveRoles(tWon, ctWon, allTags) {
    let newestNote = null;
    const roundElapsed = Math.max(1, 115 - (matchState.roundTimer || 0));

    roundCtx.botStats.forEach(st => {
        if (!st || !st.roleGene) return;
        const won = st.team === 'T' ? tWon : ctWon;
        const survived = !st.died;
        const aliveTime = survived ? roundElapsed : st.deathElapsed;
        const dmgNorm = clamp(st.dmgDealt / 110, 0, 1);
        const killScore = clamp(st.kills / 2, 0, 1);
        let roleFit = 0.5;

        if (st.archetype === 'ENTRY') {
            // Entry: opening impact + dying in trade range (penalize isolated deaths, not early entry deaths)
            const tradeScore = survived ? 0.85 : (st.diedWithTradeAlly ? 0.80 : 0.15);
            roleFit = 0.35 * dmgNorm + 0.30 * killScore + 0.20 * tradeScore + 0.15 * (won ? 1 : 0);
        } else if (st.archetype === 'SUPPORT') {
            // Support: utility deployment before death + surviving to refrag + round win
            const utilScore = clamp(st.utilUsed / 2, 0, 1);
            const liveScore = survived ? 1.0 : clamp(aliveTime / 35, 0, 0.8);
            roleFit = 0.32 * utilScore + 0.25 * liveScore + 0.23 * dmgNorm + 0.20 * (won ? 1 : 0);
        } else if (st.archetype === 'ANCHOR') {
            // Anchor: stall time & multi-kill hold value (especially on CT defense or T post-plant)
            const stallScore = survived ? 1.0 : clamp(aliveTime / 42, 0, 1);
            roleFit = 0.40 * stallScore + 0.25 * dmgNorm + 0.15 * killScore + 0.20 * (won ? 1 : 0);
        } else {
            // AWPER: high impact + survival + not dying isolated
            const survScore = survived ? 1.0 : (st.diedIsolated ? 0.10 : 0.45);
            roleFit = 0.35 * killScore + 0.30 * survScore + 0.20 * dmgNorm + 0.15 * (won ? 1 : 0);
        }

        roleFit = clamp(roleFit, 0.05, 0.98);
        const isBotOnlyTeam = st.team !== world.playerTeam;
        const weight = isBotOnlyTeam ? 1.0 : 0.65;
        const g = st.roleGene;
        g.trials = (g.trials || 0) + weight;
        const alpha = (g.trials <= 3 ? 0.34 : 0.18) * weight;
        g.fitness = clamp(g.fitness * (1 - alpha) + roleFit * alpha, 0.05, 0.98);
    });

    for (const rk of ROLE_KEYS) {
        const m = evolvePool(brain.roles[rk], ROLE_CAP, mutateRole(rk), allTags, PROBATION_TRIALS);
        if (m) newestNote = m.note;
    }
    return newestNote;
}

function finalizeRoundReflection() {
    if (!isEvolutionActive()) return;
    loadBrain();
    brain.roundsProcessed++;
    brain.generation++;

    const tAlive = (world.livingT || []).length;
    const ctScored = (matchState.ctScore || 0) > (roundCtx.startCtScore || 0);
    const tScored = (matchState.tScore || 0) > (roundCtx.startTScore || 0);
    const ctWon = ctScored
        ? true
        : (tScored ? false : ((tAlive === 0 && !c4State.isPlanted) || (!c4State.isPlanted && (matchState.roundTimer || 0) <= 0.1)));
    const tWon = !ctWon;
    const timeUsed = clamp((115 - (matchState.roundTimer || 0)) / 90, 0, 1);

    updateEnemyMacroProfileAtRoundEnd();

    // Run System 2 (Reflection) first to attribute blame and check for promoted blueprints
    const sys2 = runRoundSelfReflection(tWon, ctWon);
    if (sys2.promotedRules?.length) {
        sys2.promotedRules.forEach(promoteReflectedRule);
    }

    let newestNote = null;

    for (const side of ['T', 'CT']) {
        const won = side === 'T' ? tWon : ctWon;
        const objScore = side === 'T'
            ? (c4State.isPlanted ? 1.0 : (won ? 0.8 : 0.1))
            : (ctWon && c4State.plantSite ? 1.0 : (!c4State.isPlanted && won ? 0.9 : 0.2));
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

        // Discount macro updates on the human player's team (0.35x) so solo human plays don't corrupt bot team calling
        const humanTeamScale = side === world.playerTeam ? 0.35 : 1.0;
        const blameScale = (!won && sys2.blame[side] === 'MICRO_FAIL') ? 0.35 : 1.0;

        const activeMacro = roundCtx.activeMacro[side];
        if (activeMacro) {
            activeMacro.trials = (activeMacro.trials || 0) + humanTeamScale;
            if (won) activeMacro.wins = (activeMacro.wins || 0) + humanTeamScale;
            const alpha = (activeMacro.trials <= 3 ? 0.36 : 0.20) * blameScale * humanTeamScale;
            activeMacro.fitness = activeMacro.fitness * (1 - alpha) + roundFitness * alpha;
        }

        const tags = roundCtx.failureTags[side] || [];
        const mutated = evolvePool(brain.macro[side], MACRO_CAP, mutateMacro, tags, PROBATION_TRIALS);
        if (mutated) newestNote = mutated.note;
    }

    const allTags = [...roundCtx.failureTags.T, ...roundCtx.failureTags.CT];
    const roleNote = scoreAndEvolveRoles(tWon, ctWon, allTags);
    if (roleNote) newestNote = roleNote;

    if (c4State.isPlanted || c4State.plantSite) {
        const pp = roundCtx.activeSit.POST_PLANT_T;
        if (pp) {
            pp.trials = (pp.trials || 0) + 1;
            pp.fitness = pp.fitness * 0.78 + (tWon ? 0.95 : 0.15) * 0.22;
            const m = evolvePool(brain.situational.POST_PLANT_T, SITUATIONAL_CAP, mutateSituational('POST_PLANT_T'), roundCtx.failureTags.T, PROBATION_TRIALS);
            if (m) newestNote = m.note;
        }
        const rt = roundCtx.activeSit.RETAKE_CT;
        if (rt) {
            rt.trials = (rt.trials || 0) + 1;
            rt.fitness = rt.fitness * 0.78 + (ctWon ? 0.95 : 0.15) * 0.22;
            const m = evolvePool(brain.situational.RETAKE_CT, SITUATIONAL_CAP, mutateSituational('RETAKE_CT'), roundCtx.failureTags.CT, PROBATION_TRIALS);
            if (m) newestNote = m.note;
        }
    }

    if (roundCtx.ctDefuse?.attempted && roundCtx.activeCTDefuse) {
        const ctd = roundCtx.activeCTDefuse;
        const dTags = roundCtx.ctDefuse.failureTags.slice();
        if (!ctWon && roundCtx.ctDefuse.fakeDecisions > 0 && dTags.length === 0) {
            dTags.push('OVERFAKED_TIMEOUT');
        }
        const defuseFit = clamp(
            (ctWon ? 0.92 : 0.14) +
            (roundCtx.ctDefuse.baitKillAfterFake ? 0.12 : 0) -
            (dTags.length > 0 ? 0.12 : 0),
            0.05, 0.98
        );
        ctd.trials = (ctd.trials || 0) + 1;
        const alpha = ctd.trials <= 3 ? 0.34 : 0.20;
        ctd.fitness = ctd.fitness * (1 - alpha) + defuseFit * alpha;
        const m = evolvePool(brain.ctDefuse, CT_DEFUSE_CAP, mutateCTDefuse, dTags, PROBATION_TRIALS);
        if (m) newestNote = m.note;
    }

    const sm = roundCtx.activeSit.SMOKE_SURVIVAL;
    if (sm) {
        const hadSmokeFail = allTags.includes('TAGGED_THEN_SPRAYED') || allTags.includes('ELIMINATION_READ');
        sm.trials = (sm.trials || 0) + 1;
        sm.fitness = sm.fitness * 0.80 + (hadSmokeFail ? 0.15 : 0.80) * 0.20;
        const m = evolvePool(brain.situational.SMOKE_SURVIVAL, SITUATIONAL_CAP, mutateSituational('SMOKE_SURVIVAL'), allTags, PROBATION_TRIALS);
        if (m) newestNote = m.note;
    }

    for (const bucket of ['CLOSE', 'MID', 'LONG']) {
        const m = evolvePool(brain.micro[bucket], MICRO_CAP, mutateMicro(bucket), allTags, MICRO_PROBATION_TRIALS);
        if (m) newestNote = m.note;
    }

    const newRule = evolvePool(brain.emergentRules, EMERGENT_RULE_CAP, mutateEmergentRule, allTags, MICRO_PROBATION_TRIALS);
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

    if (roundCtx.roundKey !== curKey && (matchState.roundPhase === 'COMBAT' || matchState.roundPhase === 'BUY_TIME')) {
        ensureRoundContextStarted();
        getActiveMacroPlaybook('T');
        getActiveMacroPlaybook('CT');
        getActiveSituationalTactic('SMOKE_SURVIVAL');
        getActiveSituationalTactic('POST_PLANT_T');
        getActiveSituationalTactic('RETAKE_CT');
        getActiveCTDefuseTactic();
    }
}

if (typeof window !== 'undefined') {
    window.getBotEvolutionReport = () => {
        const b = loadBrain();
        console.log('=== DOOM BOT EVOLUTION REPORT ===', {
            uiStatus: getEvolutionUIStatus(),
            enemyMacroProfile: b.enemyMacroProfile,
            topTCalls: b.macro.T.slice(0, 5),
            topCTCalls: b.macro.CT.slice(0, 5),
            roles: b.roles,
            topCTDefuse: (b.ctDefuse || []).slice(0, 5),
            reloadDiscipline: b.reloadDiscipline,
            emergentRules: b.emergentRules,
            discoveredSpots: b.discoveredSpots,
            recentReflections: b.recentReflections
        });
        return b;
    };
}
